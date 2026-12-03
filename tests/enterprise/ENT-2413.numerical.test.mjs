import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planningEnvironment,defineOntology,seedMasters,seedRevenue,seedContracts,churnTraining,demandTraining,declare,train,rejects,tag,addMonths,LAST_CLOSED,
 PLANNER,APPROVER,ANALYST} from './planning-harness.mjs';

// ENT-2413 numerical oracle: every reported metric is recomputed here from the
// returned predictions and the independently generated truth.
const SPLIT={trainTo:'2025-06',validationTo:'2025-12',evaluationTo:LAST_CLOSED};
const close=(a,b,tol=1e-6)=>Math.abs(a-b)<=tol*Math.max(1,Math.abs(b));
const mean=a=>a.reduce((s,x)=>s+x,0)/a.length;

test('ENT-2413 numerical oracle',async t=>{
 const env=await planningEnvironment();
 try{
  await defineOntology(env);await seedMasters(env);const revenue=await seedRevenue(env);const contracts=await seedContracts(env);
  const demand=await demandTraining(env),churn=await churnTraining(env);
  await t.test('time-and-customer-heldout-no-future-leak ENT-2413 training uses only past data, windows are time-ordered, held-out customers are unseen and leaking sets are rejected',async()=>{
   for(const row of [...demand.content.rows,...churn.content.rows])for(const v of Object.values(row.featureRecordedAt))if(v)assert.ok(Date.parse(v)<=Date.parse(row.predictionTime));
   const d=await declare(env);const m=await train(env,{declaration:d.id,dataset:demand.id});assert.equal(m.state,'PASSED');
   assert.ok(m.evaluation.predictions.every(p=>p.period>SPLIT.validationTo&&p.period<=SPLIT.evaluationTo));
   const complete=demand.content.rows.filter(r=>r.features.lag12!==null&&r.features.lag2!==null);
   assert.deepEqual([m.split.counts.train,m.split.counts.validation,m.split.counts.evaluation],[complete.filter(r=>r.period<=SPLIT.trainTo).length,complete.filter(r=>r.period>SPLIT.trainTo&&r.period<=SPLIT.validationTo).length,complete.filter(r=>r.period>SPLIT.validationTo).length]);
   // Customer holdout: evaluation customers never appear in the training window of the model.
   const dc=await declare(env,{target:'churn',accuracy:{metric:'brierSkill',min:0.05}});const c=await train(env,{declaration:dc.id,dataset:churn.id,split:{...SPLIT,entityHoldout:0.3}});
   assert.equal(c.state,'PASSED');const held=new Set(c.split.heldOut);assert.ok(held.size>0);
   assert.ok(c.evaluation.predictions.every(p=>held.has(JSON.stringify(p.entity))),'every evaluated customer was held out');
   const churnComplete=churn.content.rows.filter(r=>Object.values(r.features).every(v=>v!==null));
   assert.equal(c.split.counts.train,churnComplete.filter(r=>r.period<=SPLIT.trainTo&&!held.has(JSON.stringify(r.entity))).length,'no held-out customer contributed a training row');
   const share=held.size/new Set(churn.content.rows.map(r=>r.entity.contract)).size;assert.ok(share>0.2&&share<0.4,`held-out share ${share}`);
   // Counterexamples: the naive join, the target as a feature, overlapping windows and customers in both sets.
   const naive=await demandTraining(env,{availability:'latest',features:[{name:'lag12',lag:12},{name:'lag1',lag:1}]});
   const future=naive.content.rows.filter(r=>Object.values(r.featureRecordedAt).some(v=>v&&Date.parse(v)>Date.parse(r.predictionTime))).length;
   const leak=await train(env,{declaration:d.id,dataset:naive.id});assert.equal(leak.state,'REJECTED_LEAKAGE');assert.deepEqual(leak.leakage.map(f=>[f.check,f.rows]),[['FUTURE_INFORMATION',future]]);assert.equal(leak.evaluation,null);
   const self=await demandTraining(env,{availability:'latest',features:[{name:'lag12',lag:12},{name:'same',lag:0}]});
   assert.ok((await train(env,{declaration:d.id,dataset:self.id})).leakage.some(f=>f.check==='TARGET_LEAKAGE'));
   assert.deepEqual((await train(env,{declaration:d.id,dataset:demand.id,split:{trainTo:'2025-12',validationTo:'2025-06',evaluationTo:LAST_CLOSED}})).leakage.map(f=>f.check),['TIME_SPLIT_OVERLAP']);
   assert.deepEqual((await train(env,{declaration:dc.id,dataset:churn.id})).leakage.map(f=>f.check),['CUSTOMER_OVERLAP']);
  });
  await t.test('predeclared-baseline-calibration-and-threshold ENT-2413 targets are declared before evaluation, the model is compared with a seasonal-naive baseline and calibrated, and the declared threshold decides',async()=>{
   const d=await declare(env,{accuracy:{metric:'mape',max:0.06},coverage:{nominal:0.8,min:0.65,max:0.95}});const m=await train(env,{declaration:d.id,dataset:demand.id});
   assert.ok(Date.parse(d.declaredAt)<Date.parse(m.evaluation.at));assert.equal(m.evaluation.declarationDigest,d.digest);
   const history=(await env.call(ANALYST,'planHistory',{id:m.id})).events;assert.equal(history[0].event,'EVALUATED_PASSED');
   // Recompute model and seasonal-naive errors from the predictions and the generator's truth.
   const truth=new Map(revenue.map(x=>[`${x.product}:${x.month}`,x.units]));
   const preds=m.evaluation.predictions;for(const p of preds)assert.equal(p.actual,truth.get(`${p.entity.product}:${p.period}`));
   const mape=mean(preds.map(p=>Math.abs(p.actual-p.predicted)/p.actual)),naive=mean(preds.map(p=>Math.abs(p.actual-truth.get(`${p.entity.product}:${addMonths(p.period,-12)}`))/p.actual));
   assert.ok(close(m.evaluation.metrics.model.mape,mape,1e-6));assert.ok(close(m.evaluation.metrics.baseline.mape,naive,1e-6));assert.ok(m.evaluation.metrics.skill>0);assert.ok(mape<naive);
   const coverage=preds.filter(p=>p.actual>=p.lower&&p.actual<=p.upper).length/preds.length;assert.ok(close(m.evaluation.metrics.coverage.observed,coverage));assert.ok(coverage>=0.65&&coverage<=0.95);
   // Probability calibration for churn against the generator's true probabilities.
   const dc=await declare(env,{target:'churn',accuracy:{metric:'brierSkill',min:0.05}});const c=await train(env,{declaration:dc.id,dataset:churn.id,split:{...SPLIT,entityHoldout:0.3}});
   const probability=new Map(contracts.map(x=>[`${x.contract}:${x.month}`,x.probability]));const cp=c.evaluation.predictions;
   const brier=mean(cp.map(p=>(p.probability-p.actual)**2)),base=mean(cp.map(p=>(p.baseline-p.actual)**2)),oracle=mean(cp.map(p=>(probability.get(`${p.entity.contract}:${p.period}`)-p.actual)**2));
   assert.ok(close(c.evaluation.metrics.model.brier,brier));assert.ok(close(c.evaluation.metrics.baseline.brier,base));assert.ok(brier<base);assert.ok(Math.abs(brier-oracle)<0.01,`model ${brier} vs oracle ${oracle}`);
   const bins=c.evaluation.metrics.calibration.bins,ece=bins.reduce((s,b)=>s+b.n/cp.length*Math.abs(b.predicted-b.observed),0);assert.ok(close(c.evaluation.metrics.calibration.ece,ece));assert.ok(ece<0.05);
   // The same model under a stricter declared target fails: a miss is never a pass.
   const strict=await declare(env,{accuracy:{metric:'mape',max:mape/2}});const s=await train(env,{declaration:strict.id,dataset:demand.id});
   assert.equal(s.state,'FAILED_QUALITY');assert.deepEqual(s.evaluation.failures,['ACCURACY_TARGET_MISSED']);assert.ok(close(s.evaluation.value,mape,1e-6));
   const tightCoverage=await declare(env,{accuracy:{metric:'mape',max:0.5},coverage:{nominal:0.8,min:0.79,max:0.81}});
   const tc=await train(env,{declaration:tightCoverage.id,dataset:demand.id});assert.ok(tc.evaluation.metrics.coverage.observed<0.79||tc.evaluation.metrics.coverage.observed>0.81?tc.evaluation.failures.includes('INTERVAL_NOT_CALIBRATED'):tc.state==='PASSED');
  });
  await t.test('failed-quality-or-private-model-quarantined ENT-2413 failed, leaking and unapproved models are never used and confidential data never reaches an unapproved model',async()=>{
   const d=await declare(env,{accuracy:{metric:'mape',max:0.001}});const failed=await train(env,{declaration:d.id,dataset:demand.id});assert.equal(failed.state,'FAILED_QUALITY');
   await rejects(env.call(APPROVER,'fcApprove',{id:failed.id,revision:failed.revision,expiresAt:new Date(Date.now()+86400000).toISOString(),acknowledge:failed.evaluation.warnings}),'INVALID_STATE');
   await rejects(env.call(ANALYST,'fcPredict',{id:failed.id,dataset:demand.id,purpose:'forecast'}),'PERMISSION_DENIED');
   // Too many inputs for the training window is flagged as overfitting.
   const wide=await demandTraining(env,{periodFrom:'2023-01',features:[{name:'lag12',lag:12},...[2,3,4,5,6,7,8].map(l=>({name:'lag'+l,lag:l}))]});
   const loose=await declare(env,{accuracy:{metric:'mape',max:0.5},coverage:{nominal:0.8,min:0.01,max:0.99}});
   const over=await train(env,{declaration:loose.id,dataset:wide.id,split:{trainTo:'2023-06',validationTo:'2023-12',evaluationTo:LAST_CLOSED}});
   assert.equal(over.state,'FAILED_QUALITY');assert.ok(over.evaluation.failures.includes('OVERFIT'));assert.ok(over.evaluation.checks.overfit.rowsPerParameter<10);
   const ok=await declare(env);
   await rejects(train(env,{declaration:ok.id,dataset:demand.id,endpoint:'external-unapproved'}),'PERMISSION_DENIED');
   await rejects(train(env,{declaration:ok.id,dataset:demand.id,endpoint:'external-public-only'}),'PERMISSION_DENIED');
   const denied=(await env.f.owner.query("SELECT count(*)::int n FROM audit WHERE record->>'operation'='enterprise:fcTrain' AND record->>'code'='PERMISSION_DENIED'")).rows[0].n;assert.equal(denied,2);
   const passed=await train(env,{declaration:ok.id,dataset:demand.id});assert.equal(passed.state,'PASSED');
   await rejects(env.call(ANALYST,'fcPredict',{id:passed.id,dataset:demand.id,purpose:'forecast'}),'PERMISSION_DENIED');
   const leaking=await train(env,{declaration:ok.id,dataset:(await demandTraining(env,{availability:'latest',features:[{name:'lag12',lag:12},{name:'lag1',lag:1}]})).id});
   await rejects(env.call(APPROVER,'fcApprove',{id:leaking.id,revision:leaking.revision,expiresAt:new Date(Date.now()+86400000).toISOString()}),'INVALID_STATE');
  });
 }finally{await env.close();}
});
