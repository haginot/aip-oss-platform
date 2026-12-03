import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {informationEnvironment,createUnit,read,transition,rejects,announcement,OWNER,APPROVER,NONMEMBER,FUTURE} from './information-harness.mjs';

// ENT-2501: information state with business-valid time, record time, version and basis.
test('ENT-2501 information state contract',async t=>{
 const env=await informationEnvironment();
 try{
  await t.test('ENT-2501 AC-01 units hold case, entity, state, classification, published range, purpose, validity, owner, basis and origin version per item',async t=>{
   await t.test('positive ENT-2501 unit with item-level classification and publication',async()=>{
    const x=await createUnit(env);
    for(const key of ['caseId','legalEntityId','state','version','purposes','validFrom','recordedAt','owner','basis','recheckDue','publication'])assert.ok(key in x,key);
    assert.equal(x.state,'CONSIDERING');assert.equal(x.owner,OWNER);assert.equal(x.items.dealValue.classification,'RESTRICTED');assert.equal(x.items.rationale.published,false);
    await rejects(env.f.call(OWNER,'infoCreate',{...x.body,id:'unit-'+randomUUID().slice(0,8),items:{...x.body.items,rationale:{...x.body.items.rationale,published:true}}}),'INVALID_ARGUMENT');
   });
  });
  await t.test('ENT-2501 AC-02 business-valid time and record time are separate; termination keeps the past',async()=>{
   const x=await createUnit(env),recordedBefore=new Date().toISOString();
   await new Promise(r=>setTimeout(r,20));
   const y=await transition(env,x.id,'TERMINATED',{validFrom:'2026-11-20T00:00:00.000Z'});assert.equal(y.state,'TERMINATED');assert.equal(y.version,2);
   const asValidBefore=await env.f.call(OWNER,'infoAsOf',{id:x.id,validAt:'2026-11-10T00:00:00.000Z',knownAt:new Date().toISOString()});assert.equal(asValidBefore.state,'CONSIDERING');
   const asKnownBefore=await env.f.call(OWNER,'infoAsOf',{id:x.id,validAt:'2026-12-31T00:00:00.000Z',knownAt:recordedBefore});assert.equal(asKnownBefore.state,'CONSIDERING');assert.ok(asKnownBefore.supersededAt);
   const now=await env.f.call(OWNER,'infoAsOf',{id:x.id,validAt:'2026-12-31T00:00:00.000Z',knownAt:new Date().toISOString()});assert.equal(now.state,'TERMINATED');
   assert.equal((await env.f.call(OWNER,'infoAsOf',{id:x.id,validAt:'2026-10-01T00:00:00.000Z',knownAt:new Date().toISOString()})).known,false);
   const versions=(await env.f.owner.query('SELECT version FROM enterprise_info_versions WHERE id=$1 ORDER BY version',[x.id])).rows.map(r=>r.version);assert.deepEqual(versions,[1,2]);
   const z=await read(env,x.id);assert.ok(z.history.some(h=>h.event==='CREATED')&&z.history.some(h=>h.event==='TRANSITIONED'));
  });
  await t.test('ENT-2501 AC-03 transitions need authority, approval and basis; unknown, expired and overdue never become usable automatically',async()=>{
   const x=await createUnit(env);
   await rejects(env.f.call(APPROVER,'infoTransition',{id:x.id,revision:x.revision+1,to:'TERMINATED',basis:[{source:'s',label:'l'}],validFrom:new Date().toISOString()}),['PERMISSION_DENIED','CONFLICT']);
   let y=await read(env,x.id);await rejects(env.f.call(OWNER,'infoTransition',{id:x.id,revision:y.revision,to:'TERMINATED',basis:[],validFrom:new Date().toISOString()}),'INVALID_ARGUMENT');
   await rejects(env.f.call(OWNER,'infoTransition',{id:x.id,revision:y.revision,to:'COMPLETED',basis:[{source:'s',label:'l'}],validFrom:new Date().toISOString()}),'INVALID_STATE');
   y=await transition(env,x.id,'TERMINATED',{approve:false});assert.equal(y.state,'CONSIDERING');assert.equal(y.pending.to,'TERMINATED');
   await rejects(env.f.call(OWNER,'infoApprove',{id:x.id,revision:y.revision,decision:'APPROVE'}),'PERMISSION_DENIED');
   y=await env.f.call(APPROVER,'infoApprove',{id:x.id,revision:y.revision,decision:'APPROVE'});assert.equal(y.state,'TERMINATED');
   const unknown=await createUnit(env,{state:'UNKNOWN'});assert.deepEqual((await env.f.call(OWNER,'infoDecide',{id:unknown.id,action:'generate',purpose:'deal-evaluation',destination:'internal'})).reasons,['STATE_UNCERTAIN']);
   const expired=await createUnit(env,{validTo:'2026-11-02T00:00:00.000Z'});assert.ok((await env.f.call(OWNER,'infoDecide',{id:expired.id,action:'generate',purpose:'deal-evaluation',destination:'internal'})).reasons.includes('EXPIRED'));
   const overdue=await createUnit(env,{recheckDue:new Date(Date.now()+1500).toISOString()});await new Promise(r=>setTimeout(r,1600));
   const listed=(await env.f.call(OWNER,'infoFreshness',{})).items.find(i=>i.id===overdue.id);assert.equal(listed.overdue,true);assert.equal(listed.owner,OWNER);
   const o=await read(env,overdue.id);const rechecked=await env.f.call(OWNER,'infoRecheck',{id:overdue.id,revision:o.revision,recheckDue:FUTURE,basis:[{source:'synthetic://recheck',label:'再確認'}]});assert.equal(rechecked.source.overdue,false);
  });
  await t.test('negative-authorization ENT-2501 non-participants, other departments and classification-limited users cannot learn the unit exists',async()=>{
   const x=await createUnit(env);
   for(const who of [NONMEMBER,'other','reader','tenant2']){await rejects(read(env,x.id,who),'NOT_FOUND');await rejects(read(env,'unit-does-not-exist',who),'NOT_FOUND');
    const list=await env.f.call(who,'infoList',{});assert.ok(!JSON.stringify(list).includes(x.id)&&!JSON.stringify(list).includes(x.body.title));}
   await rejects(env.f.call(NONMEMBER,'infoTransition',{id:x.id,revision:x.revision,to:'UNKNOWN',basis:[{source:'s',label:'l'}],validFrom:new Date().toISOString()}),'NOT_FOUND');
  });
  await t.test('persistence ENT-2501 versions and history survive a restart',async()=>{
   const x=await createUnit(env);await transition(env,x.id,'ANNOUNCEMENT_PLANNED');const before=await read(env,x.id);env.restart();const after=await read(env,x.id);
   assert.equal(after.version,before.version);assert.deepEqual(after.history,before.history);
  });
  await t.test('failure-recovery ENT-2501 an aborted transition leaves state and versions unchanged and retries once',async()=>{
   const x=await createUnit(env),y=await read(env,x.id),key=randomUUID(),body={id:x.id,revision:y.revision,to:'UNKNOWN',basis:[{source:'synthetic://retry',label:'不明化'}],validFrom:new Date().toISOString()};
   env.inject('enterprise-before-audit');await rejects(env.f.kernel.enterprise(env.f.credentials[OWNER],{operation:'infoTransition',body,key}),'UNAVAILABLE');
   assert.equal((await read(env,x.id)).state,'CONSIDERING');assert.equal((await env.f.owner.query('SELECT count(*)::int n FROM enterprise_info_versions WHERE id=$1',[x.id])).rows[0].n,1);
   await env.f.kernel.enterprise(env.f.credentials[OWNER],{operation:'infoTransition',body,key});await env.f.kernel.enterprise(env.f.credentials[OWNER],{operation:'infoTransition',body,key});
   assert.equal((await read(env,x.id)).state,'UNKNOWN');assert.equal((await env.f.owner.query('SELECT count(*)::int n FROM enterprise_info_versions WHERE id=$1',[x.id])).rows[0].n,2);
  });
  void announcement;
 }finally{await env.close();}
});
