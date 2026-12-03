import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {planningEnvironment,defineOntology,seedMasters,rollingSetup,scenarioSetup,compareBody,declare,train,rejects,tag,ROLL_ASSUMPTIONS,
 PLANNER,APPROVER,ANALYST,HR_ONLY,OUTSIDER,FIN} from './planning-harness.mjs';

// ENT-2406: rolling forecasts that never overwrite the past, accuracy by forecast time, drift and owner reviews.
const AT=m=>`${m}-10T00:00:00.000Z`;
test('ENT-2406 rolling forecast and effect tracking contract',async t=>{
 const env=await planningEnvironment();
 try{
  await defineOntology(env);await seedMasters(env);const {truth,model}=await rollingSetup(env);
  const {jobs}=await scenarioSetup(env);const cmp=await env.call(ANALYST,'scenarioCompare',compareBody(jobs));
  const decision=await env.call(ANALYST,'decisionPropose',{id:'dec-'+tag(),scope:FIN,comparison:cmp.id,choice:'ini-ads',basis:'広告で需要を押し上げる',constraints:[],risks:['効果の不確実性'],owner:PLANNER,changes:{headcount:{additions:[{business:'biz-saas',skill:'data',count:1,from:'2027-01'}]}}});
  await env.call(APPROVER,'decisionApprove',{id:decision.id,revision:decision.revision});
  const series=await env.call(PLANNER,'forecastRoll',{id:'roll-'+tag(),scope:FIN,model:model.id,asOf:AT('2026-08'),owner:PLANNER,assumptions:ROLL_ASSUMPTIONS,
   track:[{decision:decision.id,entity:{business:'biz-saas',product:'prod-basic'},period:'2026-10',output:'units'}]});
  const actual=(product,period)=>truth.find(x=>x.product===product&&x.month===period).units;
  await t.test('ENT-2406 AC-01 forecasts are recomputed on new actuals without overwriting earlier ones, and error, interval coverage and decisions are compared with outcomes by forecast time',async t=>{
   await t.test('positive ENT-2406 four monthly rolls keep every snapshot and score them against the actuals',async()=>{
    const first=structuredClone(series.snapshots[0]);assert.deepEqual(first.periods,['2026-08','2026-09']);assert.equal(first.predictions.length,6);
    let s=series;for(const m of ['2026-09','2026-10','2026-11'])s=await env.call(PLANNER,'forecastRoll',{id:series.id,asOf:AT(m)});
    assert.equal(s.snapshots.length,4);assert.deepEqual(s.snapshots[0],first,'the first forecast is never overwritten');assert.deepEqual(s.snapshots.map(x=>x.periods[0]),['2026-08','2026-09','2026-10','2026-11']);
    const cmpr=await env.call(ANALYST,'forecastCompare',{id:series.id});const s1=cmpr.bySnapshot[0];
    assert.equal(s1.rows.length,6);for(const row of s1.rows){assert.equal(row.actual,actual(row.entity.product,row.period));assert.ok(Math.abs(row.ape-Math.abs(row.actual-row.predicted)/row.actual)<1e-9);}
    assert.ok(Math.abs(s1.mape-s1.rows.reduce((a,r)=>a+r.ape,0)/6)<1e-9);assert.ok(Math.abs(s1.coverage-s1.rows.filter(r=>r.actual>=r.lower&&r.actual<=r.upper).length/6)<1e-9);
    assert.ok(cmpr.bySnapshot[2].mape>cmpr.bySnapshot[0].mape,'the October break shows up in the forecasts that covered it');
    const d=cmpr.decisions[0];assert.equal(d.actual,actual('prod-basic','2026-10'));assert.equal(d.difference,Number((d.actual-d.expected).toPrecision(10)));assert.match(d.note,/施策だけの効果ではありません/);
   });
  });
  await t.test('ENT-2406 AC-02 data and model degradation, extrapolation and assumption deviation lower validity and open a review that the owner resolves',async()=>{
   const s=await env.call(ANALYST,'planRead',{id:series.id});const last=s.snapshots.at(-1);
   assert.equal(last.validity,'INVALID');assert.ok(last.reasons.some(r=>r.check==='MODEL_DRIFT'&&r.mape>0.06));
   const deviation=last.reasons.find(r=>r.check==='ASSUMPTION_DEVIATION');assert.deepEqual([deviation.expected,deviation.observed],[0.03,0.06]);
   assert.ok(s.snapshots.slice(0,2).every(x=>!x.reasons.some(r=>['MODEL_DRIFT','ASSUMPTION_DEVIATION'].includes(r.check))),'earlier snapshots did not know the October break');
   assert.equal(s.state,'INVALID');const open=s.reviews.filter(v=>v.state==='OPEN');assert.ok(open.length>=1);assert.ok(open.every(v=>v.owner===PLANNER));
   const review=open.at(-1);assert.deepEqual(review.reasons.filter(x=>x!=='EXTRAPOLATION'&&x!=='DATA_MISSING').sort(),['ASSUMPTION_DEVIATION','MODEL_DRIFT']);
   await rejects(env.call(ANALYST,'reviewResolve',{id:series.id,revision:s.revision,review:review.id,resolution:'第三者による解決'}),'PERMISSION_DENIED');
   const resolved=await env.call(PLANNER,'reviewResolve',{id:series.id,revision:s.revision,review:review.id,resolution:'10月の構造変化を確認。モデルを再学習する'});
   assert.equal(resolved.reviews.find(v=>v.id===review.id).state,'RESOLVED');await rejects(env.call(PLANNER,'reviewResolve',{id:series.id,revision:resolved.revision,review:review.id,resolution:'二重'}),'INVALID_STATE');
   // An expired model approval makes new forecasts invalid.
   const d=await declare(env,{accuracy:{metric:'mape',max:0.06}});const m=await train(env,{declaration:d.id,dataset:model.dataset.id,split:{trainTo:'2025-06',validationTo:'2025-12',evaluationTo:'2026-07'}});
   await env.call(APPROVER,'fcApprove',{id:m.id,revision:m.revision,expiresAt:new Date(Date.now()+1500).toISOString(),acknowledge:m.evaluation.warnings});await new Promise(r=>setTimeout(r,1600));
   const expired=await env.call(PLANNER,'forecastRoll',{id:'roll-'+tag(),scope:FIN,model:m.id,asOf:AT('2026-09'),owner:PLANNER});
   assert.equal(expired.snapshots[0].validity,'INVALID');assert.ok(expired.snapshots[0].reasons.some(r=>r.check==='MODEL_NOT_APPROVED_OR_EXPIRED'));assert.equal(expired.reviews.length,1);
  });
  await t.test('ENT-2406 AC-03 rejection, conflict and failure recovery are verified against persisted state',async()=>{
   await rejects(env.call(PLANNER,'forecastRoll',{id:series.id,asOf:AT('2026-10')}),'INVALID_ARGUMENT');
   await rejects(env.call(PLANNER,'forecastRoll',{id:'roll-'+tag(),scope:FIN,model:model.id,asOf:AT('2026-07'),owner:PLANNER}),'FUTURE_INFORMATION');
   await rejects(env.call(PLANNER,'forecastRoll',{id:series.id,asOf:'2099-01-01T00:00:00.000Z'}),'FUTURE_INFORMATION');
   const fresh=await env.call(PLANNER,'forecastRoll',{id:'roll-'+tag(),scope:FIN,model:model.id,asOf:AT('2026-08'),owner:PLANNER});const key=randomUUID();
   env.inject('enterprise-before-audit');await rejects(env.f.kernel.enterprise(env.f.credentials[PLANNER],{operation:'forecastRoll',body:{id:fresh.id,asOf:AT('2026-09')},key}),'UNAVAILABLE');
   assert.equal((await env.call(ANALYST,'planRead',{id:fresh.id})).snapshots.length,1);
   assert.equal((await env.f.kernel.enterprise(env.f.credentials[PLANNER],{operation:'forecastRoll',body:{id:fresh.id,asOf:AT('2026-09')},key})).snapshots.length,2);
   assert.equal((await env.f.kernel.enterprise(env.f.credentials[PLANNER],{operation:'forecastRoll',body:{id:fresh.id,asOf:AT('2026-09')},key})).snapshots.length,2,'a replayed roll does not add a snapshot');
  });
  await t.test('negative-authorization ENT-2406 rolling forecasts are invisible outside and readers cannot roll them',async()=>{
   for(const who of [HR_ONLY,OUTSIDER])assert.equal(await rejects(env.call(who,'planRead',{id:series.id}),'NOT_FOUND'),await rejects(env.call(who,'planRead',{id:'roll-missing'}),'NOT_FOUND'));
   await rejects(env.call(HR_ONLY,'forecastCompare',{id:series.id}),'NOT_FOUND');await rejects(env.call('reader','forecastRoll',{id:series.id,asOf:new Date().toISOString()}),'PERMISSION_DENIED');
  });
  await t.test('persistence ENT-2406 snapshots and reviews survive a restart unchanged',async()=>{
   const before=await env.call(ANALYST,'planRead',{id:series.id});env.restart();
   const after=await env.f.kernel.enterprise(env.f.credentials[ANALYST],{operation:'planRead',body:{id:series.id},key:randomUUID()});assert.deepEqual(after.snapshots,before.snapshots);assert.deepEqual(after.reviews,before.reviews);
  });
  await t.test('failure-recovery ENT-2406 a roll whose acknowledgement was lost is reconciled without a duplicate snapshot',async()=>{
   const fresh=await env.call(PLANNER,'forecastRoll',{id:'roll-'+tag(),scope:FIN,model:model.id,asOf:AT('2026-08'),owner:PLANNER}),key=randomUUID();
   env.inject('enterprise-after-commit');await rejects(env.f.kernel.enterprise(env.f.credentials[PLANNER],{operation:'forecastRoll',body:{id:fresh.id,asOf:AT('2026-09')},key}),'UNAVAILABLE');
   assert.equal((await env.f.kernel.enterpriseRecover(env.f.credentials[PLANNER])).recovered.length,1);
   assert.equal((await env.f.kernel.enterprise(env.f.credentials[PLANNER],{operation:'forecastRoll',body:{id:fresh.id,asOf:AT('2026-09')},key})).snapshots.length,2);
   assert.deepEqual((await env.call(ANALYST,'planHistory',{id:fresh.id})).events.map(e=>e.event),['SERIES_CREATED','FORECAST_ROLLED','FORECAST_ROLLED']);
  });
 }finally{await env.close();}
});
