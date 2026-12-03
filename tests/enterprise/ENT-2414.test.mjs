import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {planningEnvironment,createModel,createJob,runJob,rejects,tag,LIMITS,PLANNER,APPROVER,ANALYST,WORKER,HR_ONLY,OUTSIDER,FIN} from './planning-harness.mjs';

// ENT-2414: reproducible, isolated, limited and re-authorized simulation jobs.
const SPEC={variables:{volume:{dist:'poisson',lambda:30},margin:{dist:'beta',alpha:3,beta:7}},outputs:{profit:'volume*margin*100000-600000'},targets:{profit:0}};

test('ENT-2414 reproducible simulation jobs contract',async t=>{
 const env=await planningEnvironment();
 try{
  const m=await createModel(env,{id:'jobs-model',spec:SPEC});
  await t.test('ENT-2414 AC-01 input snapshot, definitions, model, code, parameters, seed and runtime are fixed and jobs and outputs are tracked',async t=>{
   await t.test('positive ENT-2414 a job runs chunk by chunk to a tracked result',async()=>{
    const j=await createJob(env,{model:'jobs-model',seed:9,trials:20000});
    assert.equal(j.state,'QUEUED');assert.deepEqual(Object.keys(j.snapshot).sort(),['asOf','chunkOuter','chunks','codeDigest','definitions','inner','inputs','model','outer','purpose','runtime','seed','trials']);
    const done=await runJob(env,j.id);assert.equal(done.state,'SUCCEEDED');assert.equal(done.progress.trialsDone,20000);
    const events=(await env.call(ANALYST,'planHistory',{id:j.id})).events;assert.deepEqual(events.map(e=>e.event),['JOB_CREATED','CHUNK_COMPLETED','CHUNK_COMPLETED','CHUNK_COMPLETED','JOB_SUCCEEDED']);
    assert.equal(events.at(-1).resultDigest,done.resultDigest);
    const chunks=(await env.f.owner.query('SELECT attempt,chunk,digest FROM enterprise_planning_chunks WHERE job=$1 ORDER BY chunk',[j.id])).rows;
    assert.deepEqual(chunks.map(c=>[c.attempt,c.chunk]),[[1,0],[1,1],[1,2],[1,3]]);assert.ok(chunks.every(c=>/^[0-9a-f]{64}$/.test(c.digest)));
    const journal=env.f.journal.records().filter(x=>x.operationKind==='planning-version'&&x.id===j.id);assert.deepEqual(journal.map(x=>x.state),['QUEUED','RUNNING','RUNNING','RUNNING','SUCCEEDED']);
   });
   // A new model version created while a job runs does not change that job: it runs its frozen spec.
   const j=await createJob(env,{model:'jobs-model',seed:9,trials:20000});await env.call(WORKER,'simJobStep',{id:j.id});
   await createModel(env,{id:'jobs-model',version:2,spec:{...SPEC,outputs:{profit:'volume*margin*100000-900000'}}});
   const done=await runJob(env,j.id);const reference=await runJob(env,(await createJob(env,{model:'jobs-model',seed:9,trials:20000})).id);
   assert.equal(done.resultDigest,reference.resultDigest);assert.equal(done.snapshot.model.version,1);
  });
  await t.test('ENT-2414 AC-02 time, cost and trial limits, cancellation, isolation, revoked authority and retry; incomplete, failed and stale results are not successes',async()=>{
   const a=await createJob(env,{model:'jobs-model',seed:1,trials:20000}),b=await createJob(env,{model:'jobs-model',seed:2,trials:20000,limits:{...LIMITS,maxCostUnits:5000*3}});
   // Isolation: one job truncating does not affect another running at the same time.
   for(let i=0;i<4;i++){for(const x of [a,b]){try{await env.call(WORKER,'simJobStep',{id:x.id});}catch(error){if(error.code!=='INVALID_STATE')throw error;}}}
   const ra=await env.call(ANALYST,'planRead',{id:a.id}),rb=await env.call(ANALYST,'planRead',{id:b.id});
   assert.equal(ra.state,'SUCCEEDED');assert.equal(rb.state,'TRUNCATED');assert.equal(rb.result,null);
   assert.equal(ra.resultDigest,(await runJob(env,(await createJob(env,{model:'jobs-model',seed:1,trials:20000})).id)).resultDigest);
   // Cancel race: whichever commits first, the job ends cancelled and without a result.
   const c=await createJob(env,{model:'jobs-model',trials:20000});await env.call(WORKER,'simJobStep',{id:c.id});
   const race=await Promise.allSettled([env.call(ANALYST,'simJobCancel',{id:c.id,reason:'取消競合の検証'}),env.call(WORKER,'simJobStep',{id:c.id})]);
   assert.equal(race[0].status,'fulfilled');const rc=await env.call(ANALYST,'planRead',{id:c.id});assert.equal(rc.state,'CANCELLED');assert.equal(rc.result,null);
   if(race[1].status==='rejected')assert.equal(race[1].reason.code,'INVALID_STATE');
   await rejects(env.call(APPROVER,'simJobCancel',{id:(await createJob(env,{model:'jobs-model'})).id,reason:'他人の取消'}),'PERMISSION_DENIED');
   // Revoked access: the analyst loses the corporate scope during the run.
   const d=await createJob(env,{model:'jobs-model',trials:20000});await env.call(WORKER,'simJobStep',{id:d.id});
   const original=(await env.f.owner.query('SELECT scopes FROM enterprise_grants WHERE principal=$1',[ANALYST])).rows[0].scopes;
   await env.f.owner.query('UPDATE enterprise_grants SET scopes=$2,revision=revision+1 WHERE principal=$1',[ANALYST,JSON.stringify(original.filter(s=>s.departmentId!=='synthetic-corporate'))]);
   try{const rd=await env.call(WORKER,'simJobStep',{id:d.id});assert.equal(rd.state,'REVOKED');assert.equal(rd.result,null);}
   finally{await env.f.owner.query('UPDATE enterprise_grants SET scopes=$2,revision=revision+1 WHERE principal=$1',[ANALYST,JSON.stringify(original)]);}
   // Retry: a failed attempt is retried as a new attempt; failed runs never report success.
   const fragile=await createModel(env,{spec:{variables:{x:{dist:'normal',mean:0,sd:{param:'s'}}},parameters:{s:{estimate:1,standardError:3}},outputs:{y:'x'}}});
   const f=await runJob(env,(await createJob(env,{model:fragile.model,trials:20000})).id);assert.equal(f.state,'FAILED');
   const again=await runJob(env,(await env.call(ANALYST,'simJobRetry',{id:f.id})).id);assert.equal(again.state,'FAILED');assert.equal(again.attempt,2);assert.equal(again.result,null);
   await rejects(env.call(ANALYST,'simJobRetry',{id:ra.id}),'INVALID_STATE');
  });
  await t.test('ENT-2414 AC-03 recomputation is checked against a predeclared tolerance; partial, retried and parallel results are not confused and an approved result is not replaced',async()=>{
   const j=await runJob(env,(await createJob(env,{model:'jobs-model',seed:3,trials:20000,tolerance:{standardErrors:3}})).id);
   await rejects(env.call(APPROVER,'simJobApprove',{id:j.id,revision:j.revision}),'INVALID_STATE');
   const s=await env.call(ANALYST,'simJobVerify',{id:j.id,seed:4});assert.equal(s.verification.kind,'STATISTICAL');
   await rejects(env.call(APPROVER,'simJobApprove',{id:j.id,revision:s.revision}),'INVALID_STATE');
   const e=await env.call(ANALYST,'simJobVerify',{id:j.id});assert.equal(e.verification.outcome,'REPRODUCED');
   await rejects(env.call(APPROVER,'simJobApprove',{id:j.id,revision:s.revision}),'CONFLICT');
   const approved=await env.call(APPROVER,'simJobApprove',{id:j.id,revision:e.revision});assert.equal(approved.approval.resultDigest,j.resultDigest);
   await rejects(env.call(APPROVER,'simJobApprove',{id:j.id,revision:approved.revision}),'INVALID_STATE');
   await rejects(env.call(WORKER,'simJobStep',{id:j.id}),'INVALID_STATE');await rejects(env.call(ANALYST,'simJobRetry',{id:j.id}),'INVALID_STATE');
   const later=await env.call(ANALYST,'simJobVerify',{id:j.id});assert.equal(later.state,'APPROVED');assert.equal(later.approval.resultDigest,j.resultDigest);
   // Two runners racing for the same chunk: exactly one writes it.
   const p=await createJob(env,{model:'jobs-model',trials:20000});
   const both=await Promise.allSettled([env.call(WORKER,'simJobStep',{id:p.id,attempt:1,chunk:0}),env.call(WORKER,'simJobStep',{id:p.id,attempt:1,chunk:0})]);
   assert.deepEqual(both.map(x=>x.status).sort(),['fulfilled','rejected']);assert.equal(both.find(x=>x.status==='rejected').reason.code,'CONFLICT');
   assert.equal((await env.f.owner.query('SELECT count(*)::int n FROM enterprise_planning_chunks WHERE job=$1',[p.id])).rows[0].n,1);
   const partial=await env.call(ANALYST,'planRead',{id:p.id});assert.deepEqual([partial.state,partial.result,partial.succeeded,partial.progress.chunksDone],['RUNNING',null,false,1]);
  });
  await t.test('ENT-2414 AC-04 rejection, conflict, expiry and failure recovery are verified against the audit trail, journal and database',async()=>{
   const j=await createJob(env,{model:'jobs-model',trials:20000});await rejects(createJob(env,{id:j.id,model:'jobs-model'}),'CONFLICT');
   await rejects(createJob(env,{model:'jobs-model',limits:{...LIMITS,deadline:'not-a-date'}}),'INVALID_ARGUMENT');
   const expired=await runJob(env,(await createJob(env,{model:'jobs-model',trials:20000,limits:{...LIMITS,deadline:new Date(Date.now()+400).toISOString()}})).id).catch(error=>error);
   assert.ok(['TRUNCATED','SUCCEEDED'].includes(expired.state));
   const late=await createJob(env,{model:'jobs-model',trials:20000,limits:{...LIMITS,deadline:new Date(Date.now()+50).toISOString()}});await new Promise(r=>setTimeout(r,80));
   assert.equal((await runJob(env,late.id)).truncation.reason,'DEADLINE');
   const denied=(await env.f.owner.query("SELECT count(*)::int n FROM audit WHERE record->>'kind'='Denied' AND record->>'operation' LIKE 'enterprise:simJob%'")).rows[0].n;assert.ok(denied>=5);
   const commands=(await env.f.owner.query("SELECT count(*)::int n FROM audit WHERE record->>'kind'='EnterpriseCommand' AND record->>'operation'='simJobStep'")).rows[0].n;assert.ok(commands>=10);
  });
  await t.test('negative-authorization ENT-2414 other departments and tenants cannot see jobs; analysts cannot run workers and requesters cannot approve',async()=>{
   const j=await runJob(env,(await createJob(env,{model:'jobs-model',trials:20000})).id);
   for(const who of [OUTSIDER,HR_ONLY])assert.equal(await rejects(env.call(who,'planRead',{id:j.id}),'NOT_FOUND'),await rejects(env.call(who,'planRead',{id:'job-missing'}),'NOT_FOUND'));
   await rejects(env.call(ANALYST,'simJobStep',{id:(await createJob(env,{model:'jobs-model'})).id}),'PERMISSION_DENIED');
   await rejects(env.call(HR_ONLY,'simJobStep',{id:(await createJob(env,{model:'jobs-model'})).id}),'NOT_FOUND');
   await rejects(env.call('reader','simJobCreate',{id:'job-'+tag(),scope:FIN,model:'jobs-model',version:1,purpose:'simulation',seed:1,trials:20000,limits:LIMITS}),'PERMISSION_DENIED');
   await env.call(ANALYST,'simJobVerify',{id:j.id});await rejects(env.call(ANALYST,'simJobApprove',{id:j.id,revision:(await env.call(ANALYST,'planRead',{id:j.id})).revision}),'PERMISSION_DENIED');
  });
  await t.test('persistence ENT-2414 a half-finished job resumes after a restart and finishes with the same result',async()=>{
   const reference=await runJob(env,(await createJob(env,{model:'jobs-model',seed:21,trials:20000})).id);
   const j=await createJob(env,{model:'jobs-model',seed:21,trials:20000});await env.call(WORKER,'simJobStep',{id:j.id});await env.call(WORKER,'simJobStep',{id:j.id});
   env.restart();const call=(who,op,body)=>env.f.kernel.enterprise(env.f.credentials[who],{operation:op,body,key:randomUUID()});
   assert.equal((await call(ANALYST,'planRead',{id:j.id})).progress.chunksDone,2);
   let x;do{x=await call(WORKER,'simJobStep',{id:j.id});}while(x.state==='RUNNING');assert.equal(x.resultDigest,reference.resultDigest);
  });
  await t.test('failure-recovery ENT-2414 a step whose acknowledgement was lost is reconciled and replayed by key without computing a chunk twice',async()=>{
   const j=await createJob(env,{model:'jobs-model',trials:20000}),key=randomUUID();
   env.inject('enterprise-after-commit');await rejects(env.f.kernel.enterprise(env.f.credentials[WORKER],{operation:'simJobStep',body:{id:j.id},key}),'UNAVAILABLE');
   await rejects(env.f.kernel.enterprise(env.f.credentials[WORKER],{operation:'simJobStep',body:{id:j.id},key}),'INCONSISTENT_STATE');
   assert.equal((await env.f.kernel.enterpriseRecover(env.f.credentials[PLANNER])).recovered.length,1);
   const replay=await env.f.kernel.enterprise(env.f.credentials[WORKER],{operation:'simJobStep',body:{id:j.id},key});
   assert.equal(replay.progress.chunksDone,1);assert.equal((await env.f.owner.query('SELECT count(*)::int n FROM enterprise_planning_chunks WHERE job=$1',[j.id])).rows[0].n,1);
   assert.equal((await runJob(env,j.id)).state,'SUCCEEDED');
  });
 }finally{await env.close();}
});
