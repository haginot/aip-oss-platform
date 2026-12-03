import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {planningEnvironment,defineOntology,seedMasters,seedRevenue,seedContracts,churnTraining,demandTraining,declare,train,rejects,tag,lineage,LAST_CLOSED,PURPOSES,
 PLANNER,APPROVER,ANALYST,HR_ONLY,OUTSIDER,FIN,SALES} from './planning-harness.mjs';

// ENT-2413: forecast model declaration, time-ordered evaluation, leakage and quality checks, registry and approval.
const SPLIT={trainTo:'2025-06',validationTo:'2025-12',evaluationTo:LAST_CLOSED};
const DAY=86400000,expires=(ms=30*DAY)=>new Date(Date.now()+ms).toISOString();

test('ENT-2413 forecast models contract',async t=>{
 const env=await planningEnvironment();
 try{
  await defineOntology(env);await seedMasters(env);const revenue=await seedRevenue(env);await seedContracts(env);
  let demand=await demandTraining(env);const churn=await churnTraining(env);
  await t.test('ENT-2413 AC-01 targets and purposes are explicit; training, validation and independent evaluation follow time; baselines and calibration are shown',async t=>{
   await t.test('positive ENT-2413 a demand model beats the seasonal-naive baseline with calibrated intervals and is approved for its use',async()=>{
    const d=await declare(env,{accuracy:{metric:'mape',max:0.06}});assert.deepEqual([d.target,d.use,d.purpose,d.accuracy],['demand','budget-planning','forecast',{metric:'mape',max:0.06}]);
    const m=await train(env,{declaration:d.id,dataset:demand.id});assert.equal(m.state,'PASSED');
    assert.ok(m.evaluation.metrics.model.mape<m.evaluation.metrics.baseline.mape);assert.equal(m.evaluation.metrics.coverage.nominal,0.8);
    const approved=await env.call(APPROVER,'fcApprove',{id:m.id,revision:m.revision,expiresAt:expires(),acknowledge:m.evaluation.warnings});assert.equal(approved.state,'APPROVED');
    const p=await env.call(ANALYST,'fcPredict',{id:m.id,dataset:demand.id,purpose:'forecast'});assert.ok(p.predictions.length>0&&p.predictions.every(x=>x.lower<=x.predicted&&x.predicted<=x.upper));
   });
   for(const target of ['unitPrice','unitCost'])assert.equal((await declare(env,{target})).target,target);
   await rejects(env.call(PLANNER,'fcDeclare',{id:'decl-'+tag(),scope:FIN,target:'sales',use:'budget-planning',purpose:'forecast',accuracy:{metric:'mape',max:0.1}}),'INVALID_ARGUMENT');
   const dc=await declare(env,{target:'churn',accuracy:{metric:'brierSkill',min:0.05}});const c=await train(env,{declaration:dc.id,dataset:churn.id,split:{...SPLIT,entityHoldout:0.3}});
   assert.equal(c.state,'PASSED');assert.equal(c.evaluation.metrics.baseline.kind,'training base rate');assert.ok(c.evaluation.metrics.calibration.bins.length>=2);
   assert.ok(c.split.counts.train>0&&c.split.counts.validation>0&&c.split.counts.evaluation>0);
  });
  await t.test('ENT-2413 AC-02 future information, cross-time and cross-customer leakage, overfitting, selection bias, extrapolation and imbalance are checked; targets precede evaluation and a miss is not a pass',async()=>{
   const d=await declare(env,{accuracy:{metric:'mape',max:0.06}});
   const leak=await train(env,{declaration:d.id,dataset:(await demandTraining(env,{availability:'latest',features:[{name:'lag12',lag:12},{name:'lag1',lag:1}]})).id});assert.equal(leak.state,'REJECTED_LEAKAGE');
   const dc=await declare(env,{target:'churn',accuracy:{metric:'brierSkill',min:0.05}});assert.equal((await train(env,{declaration:dc.id,dataset:churn.id})).state,'REJECTED_LEAKAGE');
   // Long lags drop many early contract months: the remaining sample is flagged as selected.
   const sparse=await churnTraining(env,{lag:6});const s=await train(env,{declaration:dc.id,dataset:sparse.id,split:{...SPLIT,entityHoldout:0.3}});
   assert.ok(s.evaluation.checks.selectionBias.flagged);assert.ok(s.evaluation.checks.selectionBias.droppedShare>0.2);
   const c=await train(env,{declaration:dc.id,dataset:churn.id,split:{...SPLIT,entityHoldout:0.3}});
   assert.ok(c.evaluation.checks.imbalance.flagged&&c.evaluation.checks.imbalance.minorityShare<0.1);assert.ok(c.evaluation.checks.extrapolation.flagged);assert.deepEqual(c.evaluation.warnings,['extrapolation','imbalance']);
   assert.equal(c.evaluation.checks.overfit.flagged,false);
   await rejects(env.call(APPROVER,'fcApprove',{id:c.id,revision:c.revision,expiresAt:expires()}),'INVALID_STATE');
   const missed=await train(env,{declaration:(await declare(env,{accuracy:{metric:'mape',max:0.0001}})).id,dataset:demand.id});
   assert.equal(missed.state,'FAILED_QUALITY');assert.equal(missed.evaluation.met,false);await rejects(env.call(APPROVER,'fcApprove',{id:missed.id,revision:missed.revision,expiresAt:expires(),acknowledge:missed.evaluation.warnings}),'INVALID_STATE');
   await rejects(train(env,{declaration:'decl-missing',dataset:demand.id}),'NOT_FOUND');
  });
  await t.test('ENT-2413 AC-03 the registry links data, features, model, environment, evaluation, approval and expiry, and confidential data is never sent to an unapproved model',async()=>{
   const d=await declare(env,{accuracy:{metric:'mape',max:0.06}});const m=await train(env,{declaration:d.id,dataset:demand.id});
   assert.deepEqual([m.dataset.id,m.dataset.contentDigest,m.dataset.availability],[demand.id,demand.contentDigest,'point-in-time']);assert.deepEqual(m.features.map(f=>f.name),['lag12','lag2']);
   assert.deepEqual(m.declaration,{id:d.id,digest:d.digest,declaredAt:d.declaredAt,accuracy:d.accuracy,coverage:d.coverage});
   assert.match(m.modelDigest,/^[0-9a-f]{64}$/);assert.match(m.environment.codeDigest,/^[0-9a-f]{64}$/);assert.equal(m.environment.node,process.version);
   const a=await env.call(APPROVER,'fcApprove',{id:m.id,revision:m.revision,expiresAt:expires(4000),acknowledge:m.evaluation.warnings});
   assert.deepEqual([a.approval.by.actor,a.approval.evaluationDigest],[APPROVER,m.evaluationDigest]);
   assert.equal((await env.call(ANALYST,'fcPredict',{id:m.id,dataset:demand.id,purpose:'forecast'})).modelDigest,m.modelDigest);
   await new Promise(r=>setTimeout(r,4100));await rejects(env.call(ANALYST,'fcPredict',{id:m.id,dataset:demand.id,purpose:'forecast'}),'INVALID_STATE');assert.equal((await env.call(ANALYST,'planRead',{id:m.id})).expired,true);
   for(const endpoint of ['external-unapproved','external-public-only'])await rejects(train(env,{declaration:d.id,dataset:demand.id,endpoint}),'PERMISSION_DENIED');
   assert.equal((await env.f.owner.query("SELECT count(*)::int n FROM enterprise_planning_objects WHERE kind='forecast' AND data->>'endpoint'<>'local-statistics'")).rows[0].n,0);
  });
  await t.test('ENT-2413 AC-04 rejection, conflict, expiry and failure recovery are verified against persisted state',async()=>{
   const d=await declare(env);await rejects(declare(env,{id:d.id}),'CONFLICT');
   const m=await train(env,{declaration:d.id,dataset:demand.id});await rejects(train(env,{id:m.id,declaration:d.id,dataset:demand.id}),'CONFLICT');
   await rejects(env.call(APPROVER,'fcApprove',{id:m.id,revision:m.revision,expiresAt:new Date(Date.now()-1000).toISOString(),acknowledge:m.evaluation.warnings}),'INVALID_ARGUMENT');
   const ds=await demandTraining(env);const x=revenue.find(r=>r.product==='prod-basic'&&r.month==='2026-02');
   await env.call(PLANNER,'planRecord',{type:'revenue',version:1,scope:SALES,rows:[{values:{business:'biz-saas',product:'prod-basic',month:'2026-02',units:x.units+1,amount:(x.units+1)*9800,series:'actual'},units:{units:'count',amount:'JPY'},recordedAt:new Date().toISOString(),purposes:PURPOSES,lineage:lineage(),correction:{reason:'訂正（合成）'}}]});
   await rejects(train(env,{declaration:d.id,dataset:ds.id}),'STALE_INPUT');assert.equal((await env.call(ANALYST,'planRead',{id:demand.id})).stale,true);demand=await demandTraining(env);
   const key=randomUUID(),body={id:'fc-'+tag(),scope:FIN,declaration:d.id,dataset:(await demandTraining(env)).id,split:SPLIT,endpoint:'local-statistics'};
   env.inject('enterprise-before-audit');await rejects(env.f.kernel.enterprise(env.f.credentials[PLANNER],{operation:'fcTrain',body,key}),'UNAVAILABLE');
   await rejects(env.call(PLANNER,'planRead',{id:body.id}),'NOT_FOUND');
   const first=await env.f.kernel.enterprise(env.f.credentials[PLANNER],{operation:'fcTrain',body,key});assert.deepEqual(await env.f.kernel.enterprise(env.f.credentials[PLANNER],{operation:'fcTrain',body,key}),first);
  });
  await t.test('negative-authorization ENT-2413 models are invisible outside, trainers cannot approve their own model and readers cannot train',async()=>{
   const d=await declare(env);const m=await train(env,{declaration:d.id,dataset:demand.id});
   for(const who of [OUTSIDER,HR_ONLY])assert.equal(await rejects(env.call(who,'planRead',{id:m.id}),'NOT_FOUND'),await rejects(env.call(who,'planRead',{id:'fc-missing'}),'NOT_FOUND'));
   await rejects(env.call(PLANNER,'fcApprove',{id:m.id,revision:m.revision,expiresAt:expires(),acknowledge:m.evaluation.warnings}),'PERMISSION_DENIED');
   await rejects(train(env,{declaration:d.id,dataset:demand.id,who:'reader'}),'PERMISSION_DENIED');
   await rejects(env.call(HR_ONLY,'fcPredict',{id:m.id,dataset:demand.id,purpose:'forecast'}),'NOT_FOUND');
  });
  await t.test('persistence ENT-2413 the registry entry and its approval survive a restart unchanged',async()=>{
   const d=await declare(env);const m=await train(env,{declaration:d.id,dataset:demand.id});await env.call(APPROVER,'fcApprove',{id:m.id,revision:m.revision,expiresAt:expires(),acknowledge:m.evaluation.warnings});
   env.restart();const x=await env.f.kernel.enterprise(env.f.credentials[ANALYST],{operation:'planRead',body:{id:m.id},key:randomUUID()});
   assert.deepEqual([x.state,x.evaluationDigest,x.modelDigest],['APPROVED',m.evaluationDigest,m.modelDigest]);
   await assert.rejects(env.f.owner.query(`UPDATE enterprise_planning_objects SET data=jsonb_set(data,'{approval}','null') WHERE id=$1`,[m.id]),/immutable/);
  });
  await t.test('failure-recovery ENT-2413 an approval interrupted before commit is retried once and the model stays PASSED until then',async()=>{
   const d=await declare(env);const m=await train(env,{declaration:d.id,dataset:demand.id}),key=randomUUID(),body={id:m.id,revision:m.revision,expiresAt:expires(),acknowledge:m.evaluation.warnings};
   env.inject('enterprise-before-audit');await rejects(env.f.kernel.enterprise(env.f.credentials[APPROVER],{operation:'fcApprove',body,key}),'UNAVAILABLE');
   assert.equal((await env.call(ANALYST,'planRead',{id:m.id})).state,'PASSED');
   assert.equal((await env.f.kernel.enterprise(env.f.credentials[APPROVER],{operation:'fcApprove',body,key})).state,'APPROVED');
   assert.deepEqual((await env.call(ANALYST,'planHistory',{id:m.id})).events.map(e=>e.event),['EVALUATED_PASSED','MODEL_APPROVED']);
  });
 }finally{await env.close();}
});
