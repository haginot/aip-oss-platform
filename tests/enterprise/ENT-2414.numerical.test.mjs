import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {planningEnvironment,defineOntology,seedMasters,seedRevenue,createModel,createJob,runJob,rejects,tag,lineage,LIMITS,PURPOSES,
 PLANNER,APPROVER,ANALYST,WORKER,FIN,SALES} from './planning-harness.mjs';

// ENT-2414 numerical oracle for reproducible jobs. The reproduction rule is fixed
// before any job runs: the same snapshot and seed give a bit-identical result; a
// different seed agrees on every output mean within the job's declared tolerance.
const RULE=Object.freeze({sameSeed:'identical result digest',otherSeedStandardErrors:4});
const NOW=()=>new Date().toISOString();
const SPEC={variables:{demand:{dist:'normal',mean:400,sd:40},price:{dist:'triangular',min:27000,mode:29800,max:31000}},correlation:{variables:['demand','price'],matrix:[[1,-0.3],[-0.3,1]]},
 outputs:{revenue:'demand*price'},targets:{revenue:12000000}};

test('ENT-2414 numerical oracle',async t=>{
 const env=await planningEnvironment();
 try{
  await defineOntology(env);await seedMasters(env);const truth=await seedRevenue(env,{from:'2025-06'});
  await t.test('fixed-snapshot-seed-runtime-reproduction ENT-2414 a snapshot fixes inputs, definitions, model, code, seed and runtime and reproduces bit-identically, whatever the chunk interleaving',async()=>{
   const ds=await env.call(PLANNER,'planDerive',{id:'ds-'+tag(),kind:'dataset',scope:FIN,query:{type:'revenue',asOf:NOW(),purpose:'simulation',where:{product:'prod-basic'}}});
   const m=await createModel(env,{inputs:[ds.id],spec:{...SPEC,parameters:{base:{fromArtifact:ds.id,measure:'units'}},variables:{...SPEC.variables,demand:{dist:'normal',mean:{param:'base'},sd:60}}}});
   const a=await createJob(env,{model:m.model,seed:31337,trials:20000}),b=await createJob(env,{model:m.model,seed:31337,trials:20000});
   const engine=createHash('sha256').update(await readFile(new URL('../../src/enterprise/simulation-engine.mjs',import.meta.url))).digest('hex');
   assert.equal(a.snapshot.codeDigest,engine);assert.deepEqual(a.snapshot.runtime,{node:process.version,platform:process.platform,arch:process.arch,engine:'1.0.0'});
   assert.deepEqual(a.snapshot.inputs,[{artifact:ds.id,contentDigest:ds.contentDigest,asOf:ds.asOf,definitions:{revenue:1}}]);assert.deepEqual(a.snapshot.definitions,{revenue:1});
   assert.deepEqual([a.snapshot.model.specDigest,a.snapshot.seed,a.snapshot.trials,a.snapshot.chunks],[m.specDigest,31337,20000,4]);assert.equal(a.snapshotDigest,b.snapshotDigest);
   // Interleave the two jobs chunk by chunk, as two runners would.
   for(let i=0;i<4;i++){await env.call(WORKER,'simJobStep',{id:b.id,chunk:i});await env.call(WORKER,'simJobStep',{id:a.id,chunk:i});}
   const ra=await env.call(ANALYST,'planRead',{id:a.id}),rb=await env.call(ANALYST,'planRead',{id:b.id});
   assert.equal(ra.state,'SUCCEEDED');assert.equal(ra.resultDigest,rb.resultDigest);
   assert.equal((await env.call(ANALYST,'simJobVerify',{id:a.id})).verification.outcome,'REPRODUCED');
   // The expected mean of revenue is E[demand·price] = E[d]E[p] + ρσdσp, from the estimated base demand.
   const units=truth.filter(x=>x.product==='prod-basic').map(x=>x.units),base=units.reduce((s,x)=>s+x,0)/units.length,sp=Math.sqrt((27000**2+29800**2+31000**2-27000*29800-27000*31000-29800*31000)/18);
   const mean=base*(27000+29800+31000)/3,out=ra.result.outputs.revenue;
   assert.ok(Math.abs(out.mean-mean)<=4*out.standardError+Math.abs(-0.3*60*sp),'mean within tolerance of the analytic value (copula correlation shifts it by at most ρσdσp)');
   // A changed runtime between chunks stops the job instead of mixing environments.
   const c=await createJob(env,{model:m.model,seed:31337,trials:20000});await env.call(WORKER,'simJobStep',{id:c.id});
   env.f.kernel.planningRuntime={...a.snapshot.runtime,node:'v0.0.0-changed'};
   try{const stopped=await env.call(WORKER,'simJobStep',{id:c.id});assert.equal(stopped.state,'ENVIRONMENT_CHANGED');assert.equal(stopped.result,null);
    assert.equal((await env.call(ANALYST,'simJobVerify',{id:a.id})).verification.outcome,'REPRODUCED','same bits still reproduce, but the runtime difference is recorded');
    assert.equal((await env.call(ANALYST,'planRead',{id:a.id})).verifications.at(-1).environment,'DIFFERENT');}
   finally{delete env.f.kernel.planningRuntime;}
  });
  await t.test('predeclared-tolerance-and-job-budget ENT-2414 the declared tolerance decides statistical reproduction and the trial, cost, time and deadline budgets are enforced',async()=>{
   const m=await createModel(env,{spec:SPEC});
   const j=await runJob(env,(await createJob(env,{model:m.model,trials:20000,tolerance:{standardErrors:RULE.otherSeedStandardErrors}})).id);
   assert.deepEqual(j.tolerance,{standardErrors:4});
   const other=(await env.call(ANALYST,'simJobVerify',{id:j.id,seed:2})).verification;assert.equal(other.outcome,'WITHIN_TOLERANCE');assert.ok(other.deviationStandardErrors<=4);
   const strict=await runJob(env,(await createJob(env,{model:m.model,trials:20000,tolerance:{standardErrors:1e-6}})).id);
   assert.equal((await env.call(ANALYST,'simJobVerify',{id:strict.id,seed:2})).verification.outcome,'OUTSIDE_TOLERANCE');
   await rejects(createJob(env,{model:m.model,trials:40000,limits:{...LIMITS,maxTrials:20000}}),'LIMIT_EXCEEDED');
   await rejects(createJob(env,{model:m.model,trials:12345}),'INVALID_ARGUMENT');
   const cost=await runJob(env,(await createJob(env,{model:m.model,trials:20000,limits:{...LIMITS,maxCostUnits:5000*3*2}})).id);
   assert.deepEqual([cost.state,cost.truncation.reason,cost.truncation.trialsCompleted],['TRUNCATED','COST',10000]);assert.equal(cost.progress.costUnits,30000);
   const deadline=await runJob(env,(await createJob(env,{model:m.model,trials:20000,limits:{...LIMITS,deadline:new Date(Date.now()-1000).toISOString()}})).id);
   assert.deepEqual([deadline.state,deadline.truncation.reason,deadline.truncation.trialsCompleted],['TRUNCATED','DEADLINE',0]);
   const time=await runJob(env,(await createJob(env,{model:m.model,trials:40000,limits:{...LIMITS,maxMillis:1}})).id);
   assert.equal(time.truncation.reason,'TIME');assert.ok(time.progress.computeMillis>=1);
   for(const x of [cost,deadline,time]){assert.equal(x.result,null);assert.equal(x.succeeded,false);}
  });
  await t.test('revoked-cancelled-partial-stale-not-accepted ENT-2414 revoked, cancelled, partial, mixed-attempt and stale results are never accepted and an approved result cannot be replaced',async()=>{
   const m=await createModel(env,{spec:SPEC});
   const revoked=await createJob(env,{model:m.model,trials:20000});await env.call(WORKER,'simJobStep',{id:revoked.id});
   await env.f.owner.query('UPDATE enterprise_grants SET revision=revision+1 WHERE principal=$1',[ANALYST]);
   const r=await env.call(WORKER,'simJobStep',{id:revoked.id});assert.deepEqual([r.state,r.failure.reason,r.result],['REVOKED','REQUESTER_AUTHORITY_CHANGED',null]);
   const cancelled=await createJob(env,{model:m.model,trials:20000});await env.call(WORKER,'simJobStep',{id:cancelled.id});
   const cx=await env.call(ANALYST,'simJobCancel',{id:cancelled.id,reason:'前提見直しのため取消'});assert.deepEqual([cx.state,cx.result,cx.progress.chunksDone],['CANCELLED',null,1]);
   await rejects(env.call(WORKER,'simJobStep',{id:cancelled.id}),'INVALID_STATE');await rejects(env.call(ANALYST,'simJobRetry',{id:cancelled.id}),'INVALID_STATE');
   // A stale runner cannot write a chunk it does not own; another writer's chunk fails the attempt.
   const partial=await createJob(env,{model:m.model,seed:5,trials:20000});await env.call(WORKER,'simJobStep',{id:partial.id,attempt:1,chunk:0});
   await rejects(env.call(WORKER,'simJobStep',{id:partial.id,attempt:1,chunk:0}),'CONFLICT');await rejects(env.call(WORKER,'simJobStep',{id:partial.id,attempt:2}),'CONFLICT');
   const row=(await env.f.owner.query('SELECT * FROM enterprise_planning_chunks WHERE job=$1 AND chunk=0',[partial.id])).rows[0];
   await env.f.owner.query('INSERT INTO enterprise_planning_chunks VALUES($1,$2,1,2,$3,$4,$5,$6)',[row.tenant,partial.id,row.digest,JSON.stringify(row.meta),row.payload,row.action_id]);
   await env.call(WORKER,'simJobStep',{id:partial.id});const failed=await env.call(WORKER,'simJobStep',{id:partial.id});
   assert.deepEqual([failed.state,failed.failure.reason,failed.result],['FAILED','CONCURRENT_WRITER',null]);
   const retried=await env.call(ANALYST,'simJobRetry',{id:partial.id});assert.deepEqual([retried.state,retried.attempt,retried.progress.chunksDone],['QUEUED',2,0]);
   const done=await runJob(env,partial.id),clean=await runJob(env,(await createJob(env,{model:m.model,seed:5,trials:20000})).id);
   assert.equal(done.resultDigest,clean.resultDigest,'attempt 2 alone forms the result');assert.deepEqual(done.attempts.map(a=>a.state),['FAILED','SUCCEEDED']);
   // Stale: an input that changes while a job runs stops it; a finished result whose input changed is not usable.
   const ds=await env.call(PLANNER,'planDerive',{id:'ds-'+tag(),kind:'dataset',scope:FIN,query:{type:'revenue',asOf:NOW(),purpose:'simulation',where:{product:'prod-pro'}}});
   const dm=await createModel(env,{inputs:[ds.id],spec:{...SPEC,parameters:{base:{fromArtifact:ds.id,measure:'units'}},variables:{...SPEC.variables,demand:{dist:'normal',mean:{param:'base'},sd:30}}}});
   const finished=await runJob(env,(await createJob(env,{model:dm.model,trials:20000})).id);await env.call(ANALYST,'simJobVerify',{id:finished.id});
   const running=await createJob(env,{model:dm.model,trials:20000});await env.call(WORKER,'simJobStep',{id:running.id});
   const x=truth.find(v=>v.product==='prod-pro'&&v.month==='2026-01');
   await env.call(PLANNER,'planRecord',{type:'revenue',version:1,scope:SALES,rows:[{values:{business:'biz-saas',product:'prod-pro',month:'2026-01',units:x.units+3,amount:(x.units+3)*29800,series:'actual'},units:{units:'count',amount:'JPY'},recordedAt:NOW(),purposes:PURPOSES,lineage:lineage(),correction:{reason:'訂正（合成）'}}]});
   const stale=await env.call(WORKER,'simJobStep',{id:running.id});assert.deepEqual([stale.state,stale.failure.reason,stale.result],['STALE','INPUT_CHANGED',null]);
   const old=await env.call(ANALYST,'planRead',{id:finished.id});assert.deepEqual([old.stale,old.usable],[true,false]);
   await rejects(env.call(APPROVER,'simJobApprove',{id:finished.id,revision:old.revision}),'STALE_INPUT');
   // Approved: immutable through the API and in the database.
   await env.call(ANALYST,'simJobVerify',{id:clean.id});const v=await env.call(ANALYST,'planRead',{id:clean.id});
   await rejects(env.call(ANALYST,'simJobApprove',{id:clean.id,revision:v.revision}),'PERMISSION_DENIED');
   const approved=await env.call(APPROVER,'simJobApprove',{id:clean.id,revision:v.revision});assert.equal(approved.state,'APPROVED');
   await rejects(env.call(ANALYST,'simJobRetry',{id:clean.id}),'INVALID_STATE');await rejects(env.call(WORKER,'simJobStep',{id:clean.id}),'INVALID_STATE');
   await assert.rejects(env.f.owner.query(`UPDATE enterprise_planning_objects SET data=jsonb_set(data,'{resultDigest}','"forged"') WHERE id=$1`,[clean.id]),/immutable/);
   await assert.rejects(env.f.owner.query('DELETE FROM enterprise_planning_objects WHERE id=$1',[clean.id]),/immutable/);
   await assert.rejects(env.f.owner.query('DELETE FROM enterprise_planning_chunks WHERE job=$1',[clean.id]),/append-only/);
   assert.equal((await env.call(ANALYST,'planRead',{id:clean.id})).resultDigest,approved.resultDigest);
  });
 }finally{await env.close();}
});
