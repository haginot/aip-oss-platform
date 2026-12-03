import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {informationEnvironment,createUnit,read,transition,rejects,announcement,minutesAgo,OWNER,WORKER} from './information-harness.mjs';

// ENT-2503: change events, reconciliation, dependents and freshness at the use boundary.
const event=(env,unit,sequence,change,approvedBy=OWNER)=>env.f.call(WORKER,'infoEvent',{unit,sequence,change:{basis:[{source:`synthetic://source/${sequence}`,label:'原本変更'}],...change},approvedBy:{subject:approvedBy}});
const reconcile=(env,unit,snapshot)=>env.f.call('publisher','infoReconcile',{unit,snapshot});
const dependents=['search-index','vector-index','cache','conversation','scheduled-material','feature','simulation','model'];

test('ENT-2503 change events and freshness contract',async t=>{
 const env=await informationEnvironment();
 try{
  await t.test('ENT-2503 AC-01 approved events and reconciliation keep monotonic versions through duplicates, reordering, gaps and restarts',async t=>{
   await t.test('positive ENT-2503 in-order approved events are applied once',async()=>{
    const x=await createUnit(env);const r1=await event(env,x.id,1,{items:{rationale:{label:'目的',value:'更新後の合成目的',classification:'CONFIDENTIAL'}}});assert.equal(r1.state,'APPLIED');
    assert.equal((await event(env,x.id,1,{items:{rationale:{label:'目的',value:'更新後の合成目的',classification:'CONFIDENTIAL'}}})).state,'DUPLICATE');
    assert.equal((await read(env,x.id)).items.rationale.value,'更新後の合成目的');
   });
   const x=await createUnit(env);
   await rejects(event(env,x.id,1,{},'reviewer'),'PERMISSION_DENIED');
   assert.equal((await event(env,x.id,1,{})).state,'APPLIED');
   const third=await event(env,x.id,3,{state:'ANNOUNCEMENT_PLANNED'});assert.equal(third.state,'BUFFERED');assert.equal(third.gap,true);
   assert.equal((await read(env,x.id)).state,'CONSIDERING');
   env.restart();
   const second=await event(env,x.id,2,{items:{rationale:{label:'目的',value:'第2版',classification:'CONFIDENTIAL'}}});assert.equal(second.applied,2);assert.equal(second.gap,false);
   const y=await read(env,x.id);assert.equal(y.state,'ANNOUNCEMENT_PLANNED');assert.equal(y.source.version,3);
   await rejects(event(env,x.id,3,{state:'TERMINATED'}),'CONFLICT');
   assert.equal((await reconcile(env,x.id,{sourceVersion:2,state:'CONSIDERING',checkedAt:new Date().toISOString()})).state,'REJECTED_OLDER');assert.equal((await read(env,x.id)).state,'ANNOUNCEMENT_PLANNED');
   const gap=await event(env,x.id,6,{state:'ANNOUNCED'});assert.equal(gap.gap,true);
   const fixed=await reconcile(env,x.id,{sourceVersion:6,state:'ANNOUNCEMENT_PLANNED',checkedAt:new Date().toISOString()});assert.equal(fixed.state,'APPLIED');assert.equal(fixed.gap,false);
  });
  await t.test('ENT-2503 AC-02 dependents of a changed source are marked and the use boundary checks the current state, not the index',async()=>{
   const x=await createUnit(env);
   for(const kind of dependents)await env.f.call('publisher','infoDependentRegister',{id:`${kind}-${randomUUID().slice(0,6)}`,unit:x.id,kind,ref:`synthetic://${kind}`});
   await transition(env,x.id,'TERMINATED');
   const rows=(await env.f.owner.query('SELECT kind,state FROM enterprise_info_dependents WHERE unit=$1',[x.id])).rows;
   for(const r of rows)assert.equal(r.state,r.kind==='model'?'RESTRICTED_PENDING_RETRAIN':'STALE',r.kind);
   assert.ok((await env.f.call(OWNER,'infoDecide',{id:x.id,action:'generate',purpose:'forecast',destination:'internal'})).reasons.includes('TERMINATED_NOT_PLANNABLE'));
   const summary=await env.f.call(OWNER,'infoDerive',{id:'artifact-'+randomUUID().slice(0,8),kind:'summary',scope:env.scope,sources:[{unit:x.id,items:['rationale']}],purpose:'board-report',destination:'internal'});
   await event(env,x.id,1,{items:{rationale:{label:'目的',value:'原本で変更',classification:'CONFIDENTIAL'}}});
   const stale=await env.f.call(OWNER,'infoArtifactRead',{id:summary.id});assert.equal(stale.usable,false);assert.ok(stale.checks[0].reasons.includes('SOURCE_VERSION_CHANGED'));
  });
  await t.test('ENT-2503 AC-03 freshness, delay, failures and owner are visible; stale or unknown publication stops external distribution',async()=>{
   const x=await createUnit(env);await transition(env,x.id,'ANNOUNCEMENT_PLANNED');await transition(env,x.id,'ANNOUNCED',{publication:announcement(['announcementSummary'])});
   const decide=()=>env.f.call(OWNER,'infoDecide',{id:x.id,action:'distribute',purpose:'public-disclosure',destination:'external',items:['announcementSummary']});
   assert.equal((await decide()).allowed,true);
   await reconcile(env,x.id,{sourceVersion:0,checkedAt:minutesAgo(180)});
   const row=(await env.f.call(OWNER,'infoFreshness',{})).items.find(i=>i.id===x.id);
   assert.equal(row.stale,true);assert.ok(row.ageMinutes>=179);assert.equal(row.owner,OWNER);for(const key of ['sourceVersion','checkedAt','failures','recheckDue','dependents'])assert.ok(key in row,key);
   assert.ok((await decide()).reasons.includes('RECONCILE_REQUIRED'));
   await reconcile(env,x.id,{sourceVersion:0,checkedAt:new Date().toISOString()});assert.equal((await decide()).allowed,true);
   assert.equal((await reconcile(env,x.id,{sourceVersion:-1,checkedAt:new Date().toISOString()}).catch(e=>e.code)),'INVALID_ARGUMENT');
   const failure=await createUnit(env);await event(env,failure.id,1,{});await reconcile(env,failure.id,{sourceVersion:0,checkedAt:new Date().toISOString()});
   assert.ok((await env.f.call(OWNER,'infoFreshness',{})).items.find(i=>i.id===failure.id).failures>=1);
   const unknown=await createUnit(env);await transition(env,unknown.id,'UNKNOWN');
   assert.ok((await env.f.call(OWNER,'infoDecide',{id:unknown.id,action:'distribute',purpose:'board-report',destination:'external',items:['rationale']})).reasons.includes('STATE_UNCERTAIN'));
  });
  await t.test('ENT-2503 AC-04 trained models are restricted, quarantined or retrained, never claimed as forgotten',async()=>{
   const x=await createUnit(env),model=`model-${randomUUID().slice(0,6)}`;
   await env.f.call('publisher','infoDependentRegister',{id:model,unit:x.id,kind:'model',ref:'synthetic://model/forecast-v1'});await transition(env,x.id,'TERMINATED');
   await rejects(env.f.call('publisher','infoDependentResolve',{id:model,state:'CURRENT',note:'削除済みとみなす'}),'INVALID_ARGUMENT');
   await rejects(env.f.call('publisher','infoDependentResolve',{id:model,state:'DELETED',note:'即時削除'}),'INVALID_ARGUMENT');
   assert.equal((await env.f.call('publisher','infoDependentResolve',{id:model,state:'QUARANTINED',note:'再学習まで隔離'})).state,'QUARANTINED');
   assert.equal((await env.f.call('publisher','infoDependentResolve',{id:model,state:'RETRAINED_AND_REVALIDATED',note:'除外データで再学習・再検証'})).state,'RETRAINED_AND_REVALIDATED');
  });
  await t.test('negative-authorization ENT-2503 events and reconciliation need worker and records authority inside scope',async()=>{
   const x=await createUnit(env);
   await rejects(env.f.call('operator','infoEvent',{unit:x.id,sequence:1,change:{basis:[{source:'s',label:'l'}]},approvedBy:{subject:OWNER}}),'PERMISSION_DENIED');
   await rejects(env.f.call('other','infoReconcile',{unit:x.id,snapshot:{sourceVersion:9,checkedAt:new Date().toISOString()}}),'NOT_FOUND');
   await rejects(env.f.call('tenant2','infoEvent',{unit:x.id,sequence:1,change:{basis:[{source:'s',label:'l'}]},approvedBy:{subject:OWNER}}),'NOT_FOUND');
  });
  await t.test('persistence ENT-2503 buffered events survive a restart and apply in order',async()=>{
   const x=await createUnit(env);await event(env,x.id,2,{state:'ANNOUNCEMENT_PLANNED'});env.restart();
   assert.equal((await env.f.owner.query("SELECT count(*)::int n FROM enterprise_info_events WHERE unit=$1 AND state='BUFFERED'",[x.id])).rows[0].n,1);
   assert.equal((await event(env,x.id,1,{})).applied,2);assert.equal((await read(env,x.id)).state,'ANNOUNCEMENT_PLANNED');
  });
  await t.test('failure-recovery ENT-2503 an aborted event application is retried idempotently',async()=>{
   const x=await createUnit(env),key=randomUUID(),body={unit:x.id,sequence:1,change:{basis:[{source:'synthetic://retry',label:'再試行'}],state:'UNKNOWN'},approvedBy:{subject:OWNER}};
   env.inject('enterprise-before-audit');await rejects(env.f.kernel.enterprise(env.f.credentials[WORKER],{operation:'infoEvent',body,key}),'UNAVAILABLE');
   assert.equal((await read(env,x.id)).state,'CONSIDERING');
   await env.f.kernel.enterprise(env.f.credentials[WORKER],{operation:'infoEvent',body,key});assert.equal((await read(env,x.id)).state,'UNKNOWN');
   assert.equal((await env.f.call(WORKER,'infoEvent',body)).state,'DUPLICATE');
   await rejects(event(env,x.id,1,{state:'UNKNOWN'}),'CONFLICT');
  });
 }finally{await env.close();}
});
