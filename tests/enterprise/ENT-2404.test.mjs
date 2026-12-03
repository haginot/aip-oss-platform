import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {planningEnvironment,defineOntology,seedMasters,seedRevenue,seedContracts,scenarioSetup,scenarioSpec,compareBody,createModel,createJob,runJob,rejects,tag,lineage,LIMITS,PURPOSES,
 PLANNER,ANALYST,HR_ONLY,OUTSIDER,FIN,SALES} from './planning-harness.mjs';

// ENT-2404: probabilistic comparison of initiatives on the same data, distinct from deterministic scenarios, never causal.
test('ENT-2404 scenario comparison contract',async t=>{
 const env=await planningEnvironment();
 try{
  await defineOntology(env);await seedMasters(env);const truth=await seedRevenue(env);await seedContracts(env,{contracts:30});
  const {dataset,jobs}=await scenarioSetup(env);
  await t.test('ENT-2404 AC-01 initiatives are compared on the same as-of data and definitions with distributions of revenue, profit, cash and resources, target probability and sensitivity',async t=>{
   await t.test('positive ENT-2404 three initiatives are compared and each distribution agrees with its simulation result',async()=>{
    const c=await env.call(ANALYST,'scenarioCompare',compareBody(jobs));assert.deepEqual(c.results.map(x=>x.initiative),['ini-status-quo','ini-hire-early','ini-ads']);
    assert.deepEqual(c.asOf,[dataset.asOf]);assert.deepEqual(c.definitions,{revenue:1});
    for(const x of c.results){const job=jobs[x.initiative].result.outputs.profit;
     assert.equal(x.probabilistic.profit.targetProbability,job.target.probability,'probability from the stored draws equals the job summary');assert.ok(Math.abs(x.probabilistic.profit.mean-job.mean)<1e-3*Math.abs(job.mean));
     for(const o of ['revenue','profit','cash','fte'])assert.equal(x.probabilistic[o].histogram.length,10);assert.ok(Math.abs(x.probabilistic.profit.histogram.reduce((s,b)=>s+b.share,0)-1)<1e-9);
     assert.equal(x.sensitivity.kind,'rank-association');assert.ok(x.sensitivity.values.demand>0);}
    const hire=c.results.find(x=>x.initiative==='ini-hire-early');assert.equal(hire.probabilistic.fte.p50,14);assert.ok(hire.probabilistic.cash.mean<hire.probabilistic.profit.mean);
    assert.ok(hire.probabilistic.profit.targetProbability<c.results[0].probabilistic.profit.targetProbability,'two early hires lower the chance of the profit target');
   });
   const other=await env.call(PLANNER,'planDerive',{id:'ds-'+tag(),kind:'dataset',scope:FIN,query:{type:'revenue',asOf:new Date(Date.now()-1000).toISOString(),purpose:'simulation',where:{product:'prod-basic'},periodFrom:'2026-01'}});
   const m=await createModel(env,{inputs:[other.id],spec:scenarioSpec(other.id)});const j=await runJob(env,(await createJob(env,{model:m.model,seed:777})).id);
   await rejects(env.call(ANALYST,'scenarioCompare',compareBody({...jobs,'ini-status-quo':j})),'ASOF_MISMATCH');
   const asOf=new Date().toISOString();
   const d1=await env.call(PLANNER,'planDerive',{id:'ds-'+tag(),kind:'dataset',scope:FIN,query:{type:'revenue',asOf,purpose:'simulation',where:{product:'prod-basic'},periodFrom:'2026-01'}});
   const d2=await env.call(PLANNER,'planDerive',{id:'ds-'+tag(),kind:'dataset',scope:FIN,query:{type:'contract',asOf,purpose:'simulation',where:{month:'2026-10'}}});
   const s2={variables:{x:{dist:'normal',mean:0,sd:1}},outputs:{revenue:'x',profit:'x',cash:'x',fte:'x',units:'x'}};
   const j1=await runJob(env,(await createJob(env,{model:(await createModel(env,{inputs:[d1.id],spec:s2})).model})).id),j2=await runJob(env,(await createJob(env,{model:(await createModel(env,{inputs:[d2.id],spec:s2})).model})).id);
   await rejects(env.call(ANALYST,'scenarioCompare',compareBody({'ini-status-quo':j1,'ini-ads':j2})),'DEFINITION_MISMATCH');
   const truncated=await runJob(env,(await createJob(env,{model:(await createModel(env,{inputs:[dataset.id],spec:scenarioSpec(dataset.id)})).model,limits:{...LIMITS,maxCostUnits:100000}})).id);assert.equal(truncated.state,'TRUNCATED');
   await rejects(env.call(ANALYST,'scenarioCompare',compareBody({...jobs,'ini-ads':truncated})),'INVALID_STATE');
   await rejects(env.call(ANALYST,'scenarioCompare',{...compareBody(jobs),initiatives:[{initiative:'ini-unknown',job:jobs['ini-ads'].id},{initiative:'ini-ads',job:jobs['ini-ads'].id}]}),'INVALID_REFERENCE');
  });
  await t.test('ENT-2404 AC-02 pessimistic, base and optimistic scenarios stay distinct from probabilistic results; correlation, shocks, tail losses and assumption changes are shown; association is never presented as a causal effect',async()=>{
   const alt=await runJob(env,(await createJob(env,{model:(await createModel(env,{inputs:[dataset.id],spec:scenarioSpec(dataset.id,{lift:true,extraSpend:1500000,liftMode:0.1})})).model,seed:777})).id);
   const c=await env.call(ANALYST,'scenarioCompare',compareBody(jobs,{assumptionChanges:[{initiative:'ini-ads',job:alt.id,description:'広告効果の最頻値を5%から10%に変更'}]}));
   const quo=c.results[0];assert.equal(quo.scenarios.kind,'deterministic-scenario');
   const {pessimistic,base,optimistic}=quo.scenarios;assert.ok(pessimistic.outputs.profit<base.outputs.profit&&base.outputs.profit<optimistic.outputs.profit);
   assert.notEqual(pessimistic.outputs.profit,quo.probabilistic.profit.p05,'a pessimistic scenario is not the 5% quantile');assert.ok(quo.probabilistic.profit.tailLoss5<quo.probabilistic.profit.p05);
   assert.ok(Math.abs(quo.shocks.recession.realized-0.08)<0.01);assert.ok(quo.correlation.realizedPearson[0][1]<0);
   assert.ok(c.assumptionChanges[0].mean.change>0);assert.equal(c.assumptionChanges[0].job,alt.id);
   assert.equal(c.interpretation.causal,false);assert.match(c.interpretation.note,/因果効果ではありません/);assert.ok(c.results.every(x=>x.differenceFromFirst.causal===false&&x.differenceFromFirst.kind==='model-difference'));
   await rejects(env.call(ANALYST,'scenarioCompare',compareBody(jobs,{claim:'causal'})),'CAUSAL_CLAIM_UNSUPPORTED');
  });
  await t.test('ENT-2404 AC-03 rejection, conflict, staleness and failure recovery are verified against persisted state',async()=>{
   const body=compareBody(jobs);const c=await env.call(ANALYST,'scenarioCompare',body);await rejects(env.call(ANALYST,'scenarioCompare',body),'CONFLICT');
   const key=randomUUID(),b2=compareBody(jobs);env.inject('enterprise-before-audit');await rejects(env.f.kernel.enterprise(env.f.credentials[ANALYST],{operation:'scenarioCompare',body:b2,key}),'UNAVAILABLE');
   await rejects(env.call(ANALYST,'planRead',{id:b2.id}),'NOT_FOUND');assert.equal((await env.f.kernel.enterprise(env.f.credentials[ANALYST],{operation:'scenarioCompare',body:b2,key})).id,b2.id);
   // A correction to the data behind the simulations makes the comparison stale.
   const x=truth.find(r=>r.product==='prod-basic'&&r.month==='2026-05');
   await env.call(PLANNER,'planRecord',{type:'revenue',version:1,scope:SALES,rows:[{values:{business:'biz-saas',product:'prod-basic',month:'2026-05',units:x.units+1,amount:(x.units+1)*9800,series:'actual'},units:{units:'count',amount:'JPY'},recordedAt:new Date().toISOString(),purposes:PURPOSES,lineage:lineage(),correction:{reason:'訂正'}}]});
   assert.equal((await env.call(ANALYST,'planRead',{id:c.id})).stale,true);await rejects(env.call(ANALYST,'scenarioCompare',compareBody(jobs)),'INVALID_STATE');
  });
  await t.test('negative-authorization ENT-2404 comparisons are invisible outside the departments whose data they use',async()=>{
   const c=(await env.f.owner.query("SELECT id FROM enterprise_planning_objects WHERE kind='comparison' LIMIT 1")).rows[0];
   for(const who of [HR_ONLY,OUTSIDER])assert.equal(await rejects(env.call(who,'planRead',{id:c.id}),'NOT_FOUND'),await rejects(env.call(who,'planRead',{id:'cmp-missing'}),'NOT_FOUND'));
   await rejects(env.call(HR_ONLY,'scenarioCompare',{...compareBody(jobs),scope:{...FIN,departmentId:'synthetic-hr'}}),'NOT_FOUND');
   await rejects(env.call('reader','scenarioCompare',compareBody(jobs)),'PERMISSION_DENIED');
  });
  await t.test('persistence ENT-2404 a comparison survives a restart with the same figures',async()=>{
   const c=(await env.f.owner.query("SELECT id,data FROM enterprise_planning_objects WHERE kind='comparison' LIMIT 1")).rows[0];env.restart();
   const again=await env.f.kernel.enterprise(env.f.credentials[ANALYST],{operation:'planRead',body:{id:c.id},key:randomUUID()});assert.deepEqual(again.results,c.data.results);
  });
  await t.test('failure-recovery ENT-2404 a comparison whose acknowledgement was lost is reconciled and returned once',async()=>{
   const asOf=new Date().toISOString();const ds=await env.call(PLANNER,'planDerive',{id:'ds-'+tag(),kind:'dataset',scope:FIN,query:{type:'revenue',asOf,purpose:'simulation',where:{product:'prod-basic'},periodFrom:'2026-01'}});
   const fresh={};for(const i of ['ini-status-quo','ini-ads'])fresh[i]=await runJob(env,(await createJob(env,{model:(await createModel(env,{inputs:[ds.id],spec:scenarioSpec(ds.id,i==='ini-ads'?{lift:true}:{})})).model,trials:5000})).id);
   const key=randomUUID(),body=compareBody(fresh);env.inject('enterprise-after-commit');await rejects(env.f.kernel.enterprise(env.f.credentials[ANALYST],{operation:'scenarioCompare',body,key}),'UNAVAILABLE');
   assert.equal((await env.f.kernel.enterpriseRecover(env.f.credentials[PLANNER])).recovered.length,1);
   assert.equal((await env.f.kernel.enterprise(env.f.credentials[ANALYST],{operation:'scenarioCompare',body,key})).id,body.id);
   assert.equal((await env.f.owner.query('SELECT count(*)::int n FROM enterprise_planning_objects WHERE id=$1',[body.id])).rows[0].n,1);
  });
 }finally{await env.close();}
});
