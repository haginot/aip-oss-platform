import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {informationEnvironment,createUnit,read,transition,rejects,announcement,OWNER,APPROVER,NONMEMBER} from './information-harness.mjs';

// ENT-2504: M&A consideration, termination and announcement with correct use of history.
const search=(env,who,text)=>env.f.call(who,'infoSearch',{text});
const decide=(env,who,id,body)=>env.f.call(who,'infoDecide',{id,action:'generate',purpose:'board-report',destination:'internal',...body});
const derive=(env,who,sources,extra={})=>env.f.call(who,'infoDerive',{id:'artifact-'+randomUUID().slice(0,8),kind:'presentation',scope:env.scope,sources,purpose:'public-disclosure',destination:'public-presentation',...extra});

test('ENT-2504 M&A information lifecycle contract',async t=>{
 const env=await informationEnvironment();
 try{
  await t.test('ENT-2504 AC-01 a deal under consideration is usable only by deal members and its existence does not leak by name',async t=>{
   await t.test('positive ENT-2504 members find and use the deal internally',async()=>{
    const x=await createUnit(env),codename=x.body.title.split(' ').at(-1);
    assert.deepEqual((await search(env,OWNER,codename)).items.map(i=>i.id),[x.id]);assert.equal((await decide(env,OWNER,x.id,{})).allowed,true);
   });
   const x=await createUnit(env),codename=x.body.title.split(' ').at(-1);
   for(const who of [NONMEMBER,'other','reader']){const hits=await search(env,who,codename);assert.equal(hits.count,0);assert.ok(!JSON.stringify(hits).includes(x.id));
    await rejects(read(env,x.id,who),'NOT_FOUND');}
   assert.equal((await search(env,NONMEMBER,'合成ターゲット')).count,0);
   await rejects(derive(env,OWNER,[{unit:x.id,items:['announcementSummary']}]),'PERMISSION_DENIED');
   await rejects(env.f.call(NONMEMBER,'infoDerive',{id:'ai-'+randomUUID().slice(0,8),kind:'ai-output',scope:env.scope,sources:[{unit:x.id,items:['rationale']}],purpose:'board-report',destination:'internal'}),'NOT_FOUND');
   assert.ok((await env.f.call(OWNER,'infoDecide',{id:x.id,action:'distribute',purpose:'board-report',destination:'external',items:['rationale']})).reasons.includes('ITEM_NOT_PUBLISHED'));
  });
  await t.test('ENT-2504 AC-02 termination is an authorized, evidenced update; history is kept, never auto-published, plannable or erased early',async()=>{
   const x=await createUnit(env,{retainUntil:'2001-01-01T00:00:00.000Z'});const before=new Date().toISOString();await new Promise(r=>setTimeout(r,20));
   const y=await transition(env,x.id,'TERMINATED',{approve:false});assert.equal(y.state,'CONSIDERING');
   const z=await env.f.call(APPROVER,'infoApprove',{id:x.id,revision:y.revision,decision:'APPROVE'});assert.equal(z.state,'TERMINATED');assert.ok(z.basis.length);
   assert.ok((await decide(env,OWNER,x.id,{purpose:'forecast'})).reasons.includes('TERMINATED_NOT_PLANNABLE'));
   assert.ok((await decide(env,OWNER,x.id,{claim:'planned'})).reasons.includes('FACT_NOT_ESTABLISHED'));
   assert.equal((await env.f.call(OWNER,'infoAsOf',{id:x.id,validAt:new Date().toISOString(),knownAt:before})).state,'CONSIDERING');
   await rejects(read(env,x.id,NONMEMBER),'NOT_FOUND');
   const held=await env.f.call(OWNER,'infoHold',{id:x.id,revision:z.revision,hold:true,basis:[{source:'synthetic://legal/hold',label:'保全指示'}]});
   await rejects(env.f.call(OWNER,'infoErase',{id:x.id,revision:held.revision,basis:[{source:'synthetic://retention',label:'期限満了'}]}),'PERMISSION_DENIED');
   const released=await env.f.call(OWNER,'infoHold',{id:x.id,revision:held.revision,hold:false,basis:[{source:'synthetic://legal/release',label:'保全解除'}]});
   const erased=await env.f.call(OWNER,'infoErase',{id:x.id,revision:released.revision,basis:[{source:'synthetic://retention',label:'期限満了'}]});assert.equal(erased.erased,true);assert.ok(!JSON.stringify(erased.items).includes('12000000000'));
   const kept=await createUnit(env);const t2=await transition(env,kept.id,'TERMINATED');
   await rejects(env.f.call(OWNER,'infoErase',{id:kept.id,revision:t2.revision,basis:[{source:'synthetic://x',label:'破談のため'}]}),'PERMISSION_DENIED');
  });
  await t.test('ENT-2504 AC-03 planned announcement, announcement, signing and completion are separate facts',async()=>{
   const x=await createUnit(env);let y=await transition(env,x.id,'ANNOUNCEMENT_PLANNED');
   assert.ok((await decide(env,OWNER,x.id,{claim:'announced'})).reasons.includes('FACT_NOT_ESTABLISHED'));
   await rejects(env.f.call(OWNER,'infoTransition',{id:x.id,revision:y.revision,to:'ANNOUNCED',basis:[{source:'s',label:'予定時刻到達'}],validFrom:new Date().toISOString()}),'INVALID_ARGUMENT');
   y=await transition(env,x.id,'ANNOUNCED',{publication:announcement(['announcementSummary'])});
   assert.equal((await decide(env,OWNER,x.id,{claim:'announced'})).allowed,true);assert.ok((await decide(env,OWNER,x.id,{claim:'completed'})).reasons.includes('FACT_NOT_ESTABLISHED'));
   assert.ok((await decide(env,OWNER,x.id,{claim:'signed'})).reasons.includes('FACT_NOT_ESTABLISHED'));
   await transition(env,x.id,'SIGNED');assert.equal((await decide(env,OWNER,x.id,{claim:'signed'})).allowed,true);assert.ok((await decide(env,OWNER,x.id,{claim:'completed'})).reasons.includes('FACT_NOT_ESTABLISHED'));
   await transition(env,x.id,'COMPLETED');assert.equal((await decide(env,OWNER,x.id,{claim:'completed'})).allowed,true);
  });
  await t.test('ENT-2504 AC-04 public material is built item by item and later state changes reach existing material and forecasts',async()=>{
   const x=await createUnit(env);await transition(env,x.id,'ANNOUNCEMENT_PLANNED');await transition(env,x.id,'ANNOUNCED',{publication:announcement(['announcementSummary'])});
   await rejects(derive(env,OWNER,[{unit:x.id,items:['announcementSummary','dealValue']}]),'PERMISSION_DENIED');
   const deck=await derive(env,OWNER,[{unit:x.id,items:['announcementSummary']}],{claim:'announced'});assert.deepEqual(Object.keys(deck.content),[`${x.id}.announcementSummary`]);
   await env.f.call('publisher','infoDependentRegister',{id:'forecast-'+x.id,unit:x.id,kind:'simulation',ref:'synthetic://forecast/fy2027'});
   const sent=await env.f.call(OWNER,'infoDistribute',{id:'dist-'+randomUUID().slice(0,8),artifact:deck.id,destination:'external'});
   assert.equal((await env.f.kernel.enterpriseInformationWork(env.f.credentials.publisher,{id:sent.id,mode:'dispatch'})).state,'ACCEPTED');
   await transition(env,x.id,'CORRECTED',{items:{announcementSummary:{label:'公表概要',value:'訂正後の合成概要',classification:'CONFIDENTIAL',published:true}}});
   const stale=await env.f.call(OWNER,'infoArtifactRead',{id:deck.id});assert.equal(stale.usable,false);assert.ok(stale.checks[0].reasons.includes('SOURCE_VERSION_CHANGED'));
   assert.equal((await env.f.owner.query('SELECT state FROM enterprise_info_distributions WHERE id=$1',[sent.id])).rows[0].state,'CORRECTION_REQUIRED');
   assert.equal((await env.f.owner.query('SELECT state FROM enterprise_info_dependents WHERE id=$1',['forecast-'+x.id])).rows[0].state,'STALE');
  });
  await t.test('negative-authorization ENT-2504 holds and erasure need the deal owner',async()=>{
   const x=await createUnit(env);
   await rejects(env.f.call(NONMEMBER,'infoHold',{id:x.id,revision:x.revision,hold:true,basis:[{source:'s',label:'l'}]}),'NOT_FOUND');
   const y=await read(env,x.id);await rejects(env.f.call(APPROVER,'infoHold',{id:x.id,revision:y.revision,hold:true,basis:[{source:'s',label:'l'}]}),'PERMISSION_DENIED');
  });
  await t.test('persistence ENT-2504 legal hold and termination survive a restart',async()=>{
   const x=await createUnit(env);const y=await transition(env,x.id,'TERMINATED');await env.f.call(OWNER,'infoHold',{id:x.id,revision:y.revision,hold:true,basis:[{source:'s',label:'保全'}]});
   env.restart();const z=await read(env,x.id);assert.equal(z.legalHold,true);assert.equal(z.state,'TERMINATED');
  });
  await t.test('failure-recovery ENT-2504 an aborted erase changes nothing and the retry is idempotent',async()=>{
   const x=await createUnit(env,{retainUntil:'2001-01-01T00:00:00.000Z'}),y=await read(env,x.id),key=randomUUID(),body={id:x.id,revision:y.revision,basis:[{source:'synthetic://retention',label:'期限満了'}]};
   env.inject('enterprise-before-audit');await rejects(env.f.kernel.enterprise(env.f.credentials[OWNER],{operation:'infoErase',body,key}),'UNAVAILABLE');assert.equal((await read(env,x.id)).erased,false);
   await env.f.kernel.enterprise(env.f.credentials[OWNER],{operation:'infoErase',body,key});await env.f.kernel.enterprise(env.f.credentials[OWNER],{operation:'infoErase',body,key});
   assert.equal((await read(env,x.id)).erased,true);
  });
 }finally{await env.close();}
});
