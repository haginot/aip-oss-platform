import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {planningEnvironment,defineOntology,seedMasters,seedRevenue,createModel,createJob,runJob,rejects,tag,closeOf,lineage,LIMITS,PURPOSES,
 PLANNER,APPROVER,ANALYST,WORKER,HR_ONLY,OUTSIDER,FIN,SALES} from './planning-harness.mjs';

// ENT-2412: versioned probabilistic models, separated uncertainty and recorded computation.
const NOW=()=>new Date().toISOString();
const proSpec=(dataset,extra={})=>({parameters:{units:{fromArtifact:dataset,measure:'units'}},
 variables:{demand:{dist:'normal',mean:{param:'units'},sd:40},price:{dist:'triangular',min:27000,mode:29800,max:31000},unitCost:{dist:'uniform',min:15000,max:17000}},
 correlation:{variables:['demand','price'],matrix:[[1,-0.4],[-0.4,1]]},shocks:[{id:'outage',probability:0.05,effects:[{variable:'demand',multiply:0.6}]}],
 constraints:[{target:'demand',max:520,mode:'cap'},{target:'profit',min:0,mode:'flag'}],
 assumptions:[{id:'base',weight:0.7,set:{}},{id:'slowdown',weight:0.3,set:{units:380}}],
 outputs:{revenue:'demand*price',profit:'demand*(price-unitCost)-1500000'},applicability:{demand:{min:250,max:560}},targets:{profit:3500000},...extra});

test('ENT-2412 probabilistic models contract',async t=>{
 const env=await planningEnvironment();
 try{
  await defineOntology(env);await seedMasters(env);const truth=await seedRevenue(env,{from:'2024-01'});
  const dataset=async(where={product:'prod-pro'})=>env.call(PLANNER,'planDerive',{id:'ds-'+tag(),kind:'dataset',scope:FIN,query:{type:'revenue',asOf:NOW(),purpose:'simulation',where,periodFrom:'2025-01'}});
  const units=truth.filter(x=>x.product==='prod-pro'&&x.month>='2025-01').map(x=>x.units);
  const mean=units.reduce((s,x)=>s+x,0)/units.length,se=Math.sqrt(units.reduce((s,x)=>s+(x-mean)**2,0)/(units.length-1)/units.length);
  await t.test('ENT-2412 AC-01 distributions, dependencies, correlations, estimated parameters, constraints and shocks are versioned and computed reproducibly',async t=>{
   await t.test('positive ENT-2412 a model estimated from sales data runs as a seeded Monte Carlo job and reproduces exactly',async()=>{
    const ds=await dataset();const m=await createModel(env,{id:'pro-profit',inputs:[ds.id],spec:proSpec(ds.id)});
    assert.ok(Math.abs(m.spec.parameters.units.estimate-mean)<1e-9);assert.ok(Math.abs(m.spec.parameters.units.standardError-se)<1e-9);
    assert.equal(m.spec.parameters.units.source.n,units.length);assert.deepEqual(m.inputs.map(i=>i.artifact),[ds.id]);
    const j=await runJob(env,(await createJob(env,{model:'pro-profit',trials:20000})).id);assert.equal(j.state,'SUCCEEDED');
    assert.deepEqual(Object.keys(j.result.outputs).sort(),['profit','revenue']);assert.ok(j.result.correlation.realizedPearson[0][1]<0);
    assert.equal((await env.call(ANALYST,'simJobVerify',{id:j.id})).verification.outcome,'REPRODUCED');
   });
   const ds=await dataset();const v1=await createModel(env,{id:'versioned',inputs:[ds.id],spec:proSpec(ds.id)});
   const v2=await createModel(env,{id:'versioned',version:2,inputs:[ds.id],spec:proSpec(ds.id,{correlation:{variables:['demand','price'],matrix:[[1,-0.7],[-0.7,1]]}})});
   assert.deepEqual(v2.previous,{version:1,specDigest:v1.specDigest});assert.notEqual(v2.specDigest,v1.specDigest);
   await rejects(createModel(env,{id:'versioned',version:1,inputs:[ds.id],spec:proSpec(ds.id)}),'CONFLICT');
   await rejects(createModel(env,{id:'versioned',version:4,inputs:[ds.id],spec:proSpec(ds.id)}),'CONFLICT');
   assert.equal((await env.call(ANALYST,'planRead',{id:'versioned:v1'})).specDigest,v1.specDigest);
   assert.deepEqual((await env.call(ANALYST,'planRead',{id:'versioned:v2'})).spec.correlation.matrix,[[1,-0.7],[-0.7,1]]);
  });
  await t.test('ENT-2412 AC-02 observation noise, parameter estimation and model assumptions are separated; quantiles, intervals, target probability, sensitivity and applicability are output',async()=>{
   const ds=await dataset();const m=await createModel(env,{inputs:[ds.id],spec:proSpec(ds.id)});const j=await runJob(env,(await createJob(env,{model:m.model,trials:40000})).id);
   const p=j.result.outputs.profit;
   for(const k of ['observation','parameter','model'])assert.ok(p.uncertainty[k]>0,`${k} uncertainty is reported`);
   const q=Object.values(p.quantiles);assert.deepEqual(q,[...q].sort((a,b)=>a-b));assert.deepEqual(p.interval90,[p.quantiles.p05,p.quantiles.p95]);
   assert.ok(p.target.probability>0&&p.target.probability<1&&p.target.standardError>0);assert.ok(p.tailLoss5<p.quantiles.p05);
   // Demand varies by about 10%, price by about 3%: demand dominates the rank sensitivity of profit.
   assert.ok(Math.abs(p.sensitivity.demand)>Math.abs(p.sensitivity.price));assert.ok(p.sensitivity.unitCost<0);assert.ok('shock_outage' in p.sensitivity);
   assert.ok(j.result.applicability.outsideShare>0&&j.result.applicability.outsideShare<0.05);assert.equal(j.result.applicability.applicable,true);
   const narrow=await createModel(env,{inputs:[ds.id],spec:proSpec(ds.id,{applicability:{demand:{min:mean-20,max:mean+20}}})});
   const nj=await runJob(env,(await createJob(env,{model:narrow.model,trials:20000})).id);assert.equal(nj.result.applicability.applicable,false);assert.ok(nj.result.applicability.byVariable.demand>0.3);
   assert.ok(j.result.constraints.find(c=>c.target==='demand').probability>0,'the capacity cap binds in some trials');
   assert.deepEqual(j.result.assumptions.map(a=>[a.id,a.draws]),[['base',280],['slowdown',120]]);
  });
  await t.test('ENT-2412 AC-03 a known-solution model is verified and seed, trial count, invalid distribution and truncation are recorded',async()=>{
   const m=await createModel(env,{spec:{variables:{x:{dist:'normal',mean:1000,sd:100}},outputs:{y:'x'},targets:{y:1100}}});
   const j=await runJob(env,(await createJob(env,{model:m.model,seed:4242,trials:40000})).id);
   const p=0.15865525393145707;assert.ok(Math.abs(j.result.outputs.y.target.probability-p)<=4*Math.sqrt(p*(1-p)/40000));assert.ok(Math.abs(j.result.outputs.y.mean-1000)<=4*100/Math.sqrt(40000));
   assert.deepEqual([j.snapshot.seed,j.snapshot.trials,j.result.seed,j.result.trials],[4242,40000,4242,40000]);
   const truncated=await runJob(env,(await createJob(env,{model:m.model,trials:40000,limits:{...LIMITS,maxCostUnits:15000}})).id);
   assert.equal(truncated.state,'TRUNCATED');assert.equal(truncated.truncation.trialsCompleted,5000);
   const events=(await env.call(ANALYST,'planHistory',{id:truncated.id})).events.map(e=>e.event);assert.deepEqual(events,['JOB_CREATED','CHUNK_COMPLETED','JOB_TRUNCATED']);
   await rejects(createModel(env,{spec:{variables:{x:{dist:'beta',alpha:0,beta:1}},outputs:{y:'x'}}}),'INVALID_DISTRIBUTION');
   const audit=(await env.f.owner.query("SELECT record FROM audit WHERE record->>'operation'='enterprise:simModelCreate' AND record->>'code'='INVALID_DISTRIBUTION'")).rows;assert.equal(audit.length,1,'the rejected distribution is audited');
  });
  await t.test('ENT-2412 AC-04 rejection, conflict, stale inputs and failure recovery are verified against persisted state',async()=>{
   const ds=await dataset();const m=await createModel(env,{inputs:[ds.id],spec:proSpec(ds.id)});
   const x=truth.find(r=>r.product==='prod-pro'&&r.month==='2026-03');
   await env.call(PLANNER,'planRecord',{type:'revenue',version:1,scope:SALES,rows:[{values:{business:'biz-saas',product:'prod-pro',month:'2026-03',units:x.units+5,amount:(x.units+5)*29800,series:'actual'},units:{units:'count',amount:'JPY'},recordedAt:NOW(),purposes:PURPOSES,lineage:lineage('synthetic://erp/sales-ledger','JE-0315'),correction:{reason:'計上漏れ（合成）'}}]});
   await rejects(createModel(env,{inputs:[ds.id],spec:proSpec(ds.id)}),'STALE_INPUT');await rejects(createJob(env,{model:m.model}),'STALE_INPUT');
   const key=randomUUID(),body={id:'recover-'+tag(),version:1,scope:FIN,purpose:'simulation',description:'障害復旧',spec:{variables:{x:{dist:'normal',mean:0,sd:1}},outputs:{y:'x'}}};
   env.inject('enterprise-before-audit');await rejects(env.f.kernel.enterprise(env.f.credentials[PLANNER],{operation:'simModelCreate',body,key}),'UNAVAILABLE');
   await rejects(env.call(PLANNER,'planRead',{id:body.id+':v1'}),'NOT_FOUND');
   const created=await env.f.kernel.enterprise(env.f.credentials[PLANNER],{operation:'simModelCreate',body,key});assert.deepEqual(await env.f.kernel.enterprise(env.f.credentials[PLANNER],{operation:'simModelCreate',body,key}),created);
   assert.equal((await env.f.owner.query('SELECT count(*)::int n FROM enterprise_planning_objects WHERE id=$1',[body.id+':v1'])).rows[0].n,1);
  });
  await t.test('negative-authorization ENT-2412 models built from sales data are invisible outside; only authors create models and purposes are enforced',async()=>{
   const ds=await dataset();const m=await createModel(env,{inputs:[ds.id],spec:proSpec(ds.id)});
   for(const who of [OUTSIDER,HR_ONLY])assert.equal(await rejects(env.call(who,'planRead',{id:m.id}),'NOT_FOUND'),await rejects(env.call(who,'planRead',{id:'missing:v1'}),'NOT_FOUND'));
   await rejects(createModel(env,{who:ANALYST,spec:{variables:{x:{dist:'normal',mean:0,sd:1}},outputs:{y:'x'}}}),'PERMISSION_DENIED');
   await rejects(createModel(env,{purpose:'marketing',inputs:[ds.id],spec:proSpec(ds.id)}),'PERMISSION_DENIED');
   await rejects(createJob(env,{model:m.model,purpose:'workforce-planning'}),'PERMISSION_DENIED');
   await rejects(createModel(env,{who:HR_ONLY,scope:{...FIN,departmentId:'synthetic-hr'},inputs:[ds.id],spec:proSpec(ds.id)}),'NOT_FOUND');
  });
  await t.test('persistence ENT-2412 model versions and job results survive a restart unchanged',async()=>{
   const m=await createModel(env,{spec:{variables:{x:{dist:'poisson',lambda:7}},outputs:{y:'x*2'}}});const j=await runJob(env,(await createJob(env,{model:m.model,trials:10000})).id);
   env.restart();const call=(who,op,body)=>env.f.kernel.enterprise(env.f.credentials[who],{operation:op,body,key:randomUUID()});
   assert.equal((await call(ANALYST,'planRead',{id:m.id})).specDigest,m.specDigest);assert.equal((await call(ANALYST,'planRead',{id:j.id})).resultDigest,j.resultDigest);
  });
  await t.test('failure-recovery ENT-2412 a crash inside a chunk is rolled back and the resumed job equals an uninterrupted run exactly',async()=>{
   const m=await createModel(env,{spec:{variables:{x:{dist:'lognormal',mu:0,sigma:0.3}},outputs:{y:'x'}}});
   const clean=await runJob(env,(await createJob(env,{model:m.model,seed:77,trials:20000})).id);
   const j=await createJob(env,{model:m.model,seed:77,trials:20000});await env.call(WORKER,'simJobStep',{id:j.id});
   env.inject('planning-after-chunk');await rejects(env.call(WORKER,'simJobStep',{id:j.id}),'UNAVAILABLE');
   const after=await env.call(ANALYST,'planRead',{id:j.id});assert.equal(after.state,'RUNNING');assert.equal(after.progress.chunksDone,1);
   assert.equal((await env.f.owner.query('SELECT count(*)::int n FROM enterprise_planning_chunks WHERE job=$1',[j.id])).rows[0].n,1);
   const done=await runJob(env,j.id);assert.equal(done.state,'SUCCEEDED');
   const strip=r=>({...r,snapshotDigest:undefined});assert.deepEqual(strip(done.result),strip(clean.result));
  });
 }finally{await env.close();}
});
