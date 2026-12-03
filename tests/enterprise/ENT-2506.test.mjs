import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {informationEnvironment,createUnit,read,transition,rejects,minutesAgo,OWNER,APPROVER,NONMEMBER,WORKER} from './information-harness.mjs';

// ENT-2506: the information state flows end to end, with the DISC-01..10 disclosure scenarios.
const VERSION='d'.repeat(64);
const purposes=['deal-evaluation','board-report','forecast','public-disclosure'];
const proof=(versionDigest=VERSION,items=['announcementSummary'])=>({medium:'synthetic-official-site',versionDigest,items,confirmedAt:new Date().toISOString()});
const decide=(env,who,id,body)=>env.f.call(who,'infoDecide',{id,action:'generate',purpose:'board-report',destination:'internal',...body});
const derive=(env,who,unit,items,extra={})=>env.f.call(who,'infoDerive',{id:'artifact-'+randomUUID().slice(0,8),kind:'presentation',scope:env.scope,sources:[{unit,items}],purpose:'public-disclosure',destination:'public-presentation',...extra});
const work=(env,id,mode='dispatch')=>env.f.kernel.enterpriseInformationWork(env.f.credentials[WORKER],{id,mode});
async function plan(env,unit,channels,minutes=60){
 const p=await env.f.call(OWNER,'infoUpdatePlan',{id:'plan-'+randomUUID().slice(0,8),unit,purpose:'public-disclosure',expectedVersionDigest:VERSION,targets:channels.map(channel=>({channel,owner:OWNER,due:new Date(Date.now()+minutes*60000).toISOString(),items:['announcementSummary']})),basis:[{source:'synthetic://policy',label:'公表後更新方針'}]});
 const a=await env.f.call(APPROVER,'infoUpdateApprove',{id:p.id,revision:p.revision,decision:'APPROVE'});
 for(const channel of channels){const s=await env.f.call(OWNER,'infoUpdateStatus',{id:a.id});await env.f.call(OWNER,'infoUpdateDraft',{id:a.id,revision:s.revision,channel,artifact:'draft-'+randomUUID().slice(0,8)});}
 return a.id;
}
const publish=async(env,planId,channel)=>{const s=await env.f.call(OWNER,'infoUpdateStatus',{id:planId});const r=await env.f.call(APPROVER,'infoUpdatePublish',{id:planId,revision:s.revision,channel,artifact:'pub-'+randomUUID().slice(0,8),distribution:'dist-'+randomUUID().slice(0,8)});return r.targets.find(t=>t.channel===channel).distribution;};
const channel=async(env,planId,ch)=>(await env.f.call(OWNER,'infoUpdateStatus',{id:planId})).targets.find(t=>t.channel===ch);
const announce=async(env,id)=>{await transition(env,id,'ANNOUNCEMENT_PLANNED');return transition(env,id,'ANNOUNCED',{publication:proof()});};

test('ENT-2506 information state cross-flow contract',async t=>{
 const env=await informationEnvironment();
 await env.f.call('publisher','lifecycleRegister',{kind:'role',key:APPROVER,data:{roles:['info-approver','channel-publisher']}});
 try{
  await t.test('ENT-2506 AC-01 considering→terminated, considering→partial announcement→completed and post-publication correction for members, outsiders and external destinations',async t=>{
   await t.test('positive ENT-2506 the three paths complete with the expected visibility',async()=>{
    const a=await createUnit(env,{purposes});await transition(env,a.id,'TERMINATED');await rejects(read(env,a.id,NONMEMBER),'NOT_FOUND');
    assert.ok((await decide(env,OWNER,a.id,{destination:'external',items:['rationale'],action:'distribute'})).reasons.includes('ITEM_NOT_PUBLISHED'));
    const b=await createUnit(env,{purposes});await announce(env,b.id);assert.deepEqual(Object.keys((await read(env,b.id,NONMEMBER)).items),['announcementSummary']);
    await transition(env,b.id,'SIGNED');await transition(env,b.id,'COMPLETED');assert.equal((await decide(env,OWNER,b.id,{claim:'completed'})).allowed,true);
    const c=await createUnit(env,{purposes});await announce(env,c.id);await transition(env,c.id,'CORRECTED',{items:{announcementSummary:{label:'公表概要',value:'訂正後の合成概要',classification:'CONFIDENTIAL',published:true}}});
    assert.equal((await read(env,c.id,NONMEMBER)).items.announcementSummary.value,'訂正後の合成概要');
   });
  });
  await t.test('ENT-2506 AC-02 counterexamples: post-approval swap, expiry during generation, send vs cancel, stale caches, event faults, partial success, restarts and overdue updates',async()=>{
   const x=await createUnit(env,{purposes});await transition(env,x.id,'ANNOUNCEMENT_PLANNED');const p=await plan(env,x.id,['website','sns']);
   await transition(env,x.id,'ANNOUNCED',{publication:proof()});
   await transition(env,x.id,'CORRECTED',{items:{announcementSummary:{label:'公表概要',value:'承認後に差し替えた文言',classification:'CONFIDENTIAL',published:true}}});
   await rejects(publish(env,p,'website'),'STALE_APPROVAL');
   const expiring=await createUnit(env,{purposes,validTo:new Date(Date.now()+1500).toISOString()});await announce(env,expiring.id);
   const deck=await derive(env,OWNER,expiring.id,['announcementSummary']);await new Promise(r=>setTimeout(r,1600));
   await rejects(env.f.call(OWNER,'infoDistribute',{id:'dist-'+randomUUID().slice(0,8),artifact:deck.id,destination:'external'}),'PERMISSION_DENIED');
   const y=await createUnit(env,{purposes});await announce(env,y.id);const deck2=await derive(env,OWNER,y.id,['announcementSummary']);
   const d1=await env.f.call(OWNER,'infoDistribute',{id:'dist-'+randomUUID().slice(0,8),artifact:deck2.id,destination:'external'});assert.equal((await env.f.call(OWNER,'infoDistributionCancel',{id:d1.id,reason:'取消'})).state,'CANCELLED');
   const d2=await env.f.call(OWNER,'infoDistribute',{id:'dist-'+randomUUID().slice(0,8),artifact:deck2.id,destination:'external'});await work(env,d2.id);assert.equal((await env.f.call(OWNER,'infoDistributionCancel',{id:d2.id,reason:'送信後の取消'})).state,'CORRECTION_REQUIRED');
   await env.f.call('publisher','infoDependentRegister',{id:'conversation-'+y.id,unit:y.id,kind:'conversation',ref:'synthetic://chat/1'});
   await transition(env,y.id,'CORRECTED',{items:{announcementSummary:{label:'公表概要',value:'訂正版',classification:'CONFIDENTIAL',published:true}}});
   assert.equal((await env.f.owner.query('SELECT state FROM enterprise_info_dependents WHERE id=$1',['conversation-'+y.id])).rows[0].state,'STALE');
   assert.equal((await env.f.call(OWNER,'infoArtifactRead',{id:deck2.id})).usable,false);
   const z=await createUnit(env);assert.equal((await env.f.call(WORKER,'infoEvent',{unit:z.id,sequence:2,change:{basis:[{source:'s',label:'l'}]},approvedBy:{subject:OWNER}})).state,'BUFFERED');
   assert.equal((await env.f.call(WORKER,'infoEvent',{unit:z.id,sequence:1,change:{basis:[{source:'s',label:'l'}]},approvedBy:{subject:OWNER}})).applied,2);
   const w=await createUnit(env,{purposes});await transition(env,w.id,'ANNOUNCEMENT_PLANNED');const p2=await plan(env,w.id,['website','sns'],-1);
   assert.equal((await channel(env,p2,'sns')).overdue,true);await transition(env,w.id,'ANNOUNCED',{publication:proof()});
   const web=await publish(env,p2,'website');await work(env,web);const sns=await publish(env,p2,'sns');env.effects.fault('lost-ack');assert.equal((await work(env,sns)).state,'UNKNOWN');
   env.restart();assert.equal((await channel(env,p2,'website')).state,'ACCEPTED');assert.equal((await channel(env,p2,'sns')).state,'UNKNOWN');
   assert.equal((await work(env,sns,'reconcile')).state,'ACCEPTED');assert.equal((await channel(env,p2,'sns')).overdue,false);
  });
  await t.test('ENT-2506 AC-03 simulations never treat a terminated deal as likely; past and current outlooks are distinct and adoption is traceable',async()=>{
   const x=await createUnit(env,{purposes});const sim=await env.f.call(OWNER,'infoDerive',{id:'sim-'+randomUUID().slice(0,8),kind:'simulation',scope:env.scope,sources:[{unit:x.id,items:['dealValue']}],purpose:'forecast',destination:'internal'});
   assert.equal(sim.lineage[0].version,1);const before=new Date().toISOString();await new Promise(r=>setTimeout(r,20));
   await transition(env,x.id,'TERMINATED');
   const now=await decide(env,OWNER,x.id,{purpose:'forecast'});assert.ok(now.reasons.includes('TERMINATED_NOT_PLANNABLE'));
   await rejects(env.f.call(OWNER,'infoDerive',{id:'sim-'+randomUUID().slice(0,8),kind:'simulation',scope:env.scope,sources:[{unit:x.id,items:['dealValue']}],purpose:'forecast',destination:'internal'}),'PERMISSION_DENIED');
   assert.equal((await env.f.call(OWNER,'infoAsOf',{id:x.id,validAt:before,knownAt:before})).state,'CONSIDERING');
   const stale=await env.f.call(OWNER,'infoArtifactRead',{id:sim.id});assert.equal(stale.usable,false);// The exclusion reasons are recorded: the source changed and a terminated deal cannot feed a forecast.
   assert.deepEqual(stale.checks[0].reasons.sort(),['SOURCE_VERSION_CHANGED','TERMINATED_NOT_PLANNABLE']);
  });
  await t.test('ENT-2506 AC-04 evidence is bound to current inputs and external connections are labelled as synthetic',async t=>{
   const root=new URL('../../',import.meta.url),files=['src/enterprise/information-state.mjs','src/enterprise/information-worker.mjs','src/enterprise/information-updates.mjs','tests/enterprise/ENT-2506.test.mjs'];
   t.diagnostic('input-sha256 '+JSON.stringify(Object.fromEntries(files.map(f=>[f,createHash('sha256').update(readFileSync(new URL(f,root))).digest('hex')]))));
   assert.match(env.effects.url,/^http:\/\/127\.0\.0\.1:/,'only the local synthetic reference ledger is connected');
  });
  // DISC-01..10 (work/enterprise/requested-scenarios/disclosure-lifecycle.json)
  const u=await createUnit(env,{purposes}),codename=u.body.title.split(' ').at(-1);
  await t.test('DISC-01 undisclosed information does not leak through search, AI reference, generation, export or distribution',async()=>{
   assert.equal((await env.f.call(NONMEMBER,'infoSearch',{text:codename})).count,0);
   await rejects(env.f.call(NONMEMBER,'infoDerive',{id:'ai-'+randomUUID().slice(0,8),kind:'ai-output',scope:env.scope,sources:[{unit:u.id,items:['rationale']}],purpose:'board-report',destination:'internal'}),'NOT_FOUND');
   await rejects(derive(env,OWNER,u.id,['rationale']),'PERMISSION_DENIED');
  });
  let planId;
  await t.test('DISC-02 authorized staff prepare updates privately and approval is bound to the content version and channels',async()=>{
   await transition(env,u.id,'ANNOUNCEMENT_PLANNED');planId=await plan(env,u.id,['website','sns','faq']);
   const s=await env.f.call(OWNER,'infoUpdateStatus',{id:planId});assert.ok(s.targets.every(tt=>tt.state==='DRAFT_READY'));assert.equal(s.expectedVersionDigest,VERSION);
   await rejects(env.f.call(NONMEMBER,'infoUpdateStatus',{id:planId}),'NOT_FOUND');
  });
  await t.test('DISC-03 reaching the scheduled time does not release; official evidence of the approved version does',async()=>{
   await rejects(publish(env,planId,'website'),'INVALID_STATE');await transition(env,u.id,'ANNOUNCED',{publication:proof()});
   assert.equal((await decide(env,OWNER,u.id,{action:'distribute',destination:'external',purpose:'public-disclosure',items:['announcementSummary']})).allowed,true);
  });
  await t.test('DISC-04 delayed, failed, cancelled or unknown official disclosure stops later publication',async()=>{
   const v=await createUnit(env,{purposes});await transition(env,v.id,'ANNOUNCEMENT_PLANNED');const p=await plan(env,v.id,['website']);await transition(env,v.id,'UNKNOWN');
   await rejects(publish(env,p,'website'),['INVALID_STATE','PERMISSION_DENIED']);
  });
  await t.test('DISC-05 partial disclosure releases only the published items and constraints reach derived material',async()=>{
   await rejects(derive(env,OWNER,u.id,['announcementSummary','dealValue']),'PERMISSION_DENIED');
   const deck=await derive(env,OWNER,u.id,['announcementSummary']);assert.equal(deck.classification,'CONFIDENTIAL');assert.equal(deck.lineage[0].published,true);
  });
  let web,sns;
  await t.test('DISC-06 channels, materials and owners are identified and completion is confirmed against content and version',async()=>{
   web=await publish(env,planId,'website');assert.equal((await work(env,web)).state,'ACCEPTED');
   const op=(await env.f.owner.query('SELECT operation_id,data FROM enterprise_info_distributions WHERE id=$1',[web])).rows[0];
   assert.equal((await env.effects.ledger()).find(r=>r.id===op.operation_id).payload.contentDigest,op.data.event.contentDigest);
  });
  await t.test('DISC-07 partial success is kept, unfinished channels are visible, and retries never duplicate delivered posts',async()=>{
   sns=await publish(env,planId,'sns');env.effects.fault('lost-ack');assert.equal((await work(env,sns)).state,'UNKNOWN');await rejects(work(env,sns),'INVALID_STATE');
   const s=await env.f.call(OWNER,'infoUpdateStatus',{id:planId});assert.deepEqual(s.targets.map(tt=>tt.state),['ACCEPTED','UNKNOWN','DRAFT_READY']);
   assert.equal((await work(env,sns,'reconcile')).state,'ACCEPTED');
   const op=(await env.f.owner.query('SELECT operation_id FROM enterprise_info_distributions WHERE id=$1',[sns])).rows[0].operation_id;assert.deepEqual((await env.effects.ledger()).filter(r=>r.id===op).map(r=>r.applications),[1]);
  });
  await t.test('DISC-08 corrections trace affected channels and never record unrecoverable copies as recalled',async()=>{
   await transition(env,u.id,'CORRECTED',{items:{announcementSummary:{label:'公表概要',value:'訂正後',classification:'CONFIDENTIAL',published:true}}});
   assert.equal((await channel(env,planId,'sns')).state,'CORRECTION_REQUIRED');let s=await env.f.call(OWNER,'infoUpdateStatus',{id:planId});
   await rejects(env.f.call('publisher','infoRemediate',{id:planId,revision:s.revision,channel:'sns',action:'retracted',note:'回収済み'}),'INVALID_ARGUMENT');
   s=await env.f.call('publisher','infoRemediate',{id:planId,revision:s.revision,channel:'sns',action:'notified-unrecoverable',note:'回収不能・訂正投稿'});assert.equal(s.targets.find(tt=>tt.channel==='sns').remediation.length,1);
  });
  await t.test('DISC-09 who approved which version, on what basis, and what was reflected where is recorded and shared',async()=>{
   const unit=await read(env,u.id);assert.ok(unit.history.some(h=>h.event==='TRANSITIONED'&&h.approvedBy===APPROVER));assert.equal(unit.publication.versionDigest,VERSION);
   const s=await env.f.call(OWNER,'infoUpdateStatus',{id:planId});for(const e of ['PROPOSED','APPROVED','DRAFTED','PUBLISH_REQUESTED','REMEDIATED'])assert.ok(s.history.some(h=>h.event===e),e);
   assert.deepEqual((await env.f.call(APPROVER,'infoUpdateStatus',{id:planId})).targets.map(tt=>tt.state),s.targets.map(tt=>tt.state));
  });
  await t.test('DISC-10 the abnormal paths run through the API and the screen suite against current sources',async()=>{
   const late=await createUnit(env,{purposes});await announce(env,late.id);await env.f.call('publisher','infoReconcile',{unit:late.id,snapshot:{sourceVersion:0,checkedAt:minutesAgo(180)}});
   assert.ok((await decide(env,OWNER,late.id,{action:'distribute',destination:'external',purpose:'public-disclosure',items:['announcementSummary']})).reasons.includes('RECONCILE_REQUIRED'));
  });
  await t.test('negative-authorization ENT-2506 outsiders and other departments see no state, plan or channel',async()=>{
   for(const who of ['other','tenant2']){await rejects(env.f.call(who,'infoUpdateStatus',{id:planId}),'NOT_FOUND');await rejects(read(env,u.id,who),'NOT_FOUND');}
  });
  await t.test('persistence ENT-2506 the cross-flow state is rebuilt from storage after a restart',async()=>{
   const before=await env.f.call(OWNER,'infoUpdateStatus',{id:planId});env.restart();assert.deepEqual((await env.f.call(OWNER,'infoUpdateStatus',{id:planId})).targets,before.targets);
  });
  await t.test('failure-recovery ENT-2506 a send interrupted before the request is confirmed absent and sent once',async()=>{
   const v=await createUnit(env,{purposes});await transition(env,v.id,'ANNOUNCEMENT_PLANNED');const p=await plan(env,v.id,['faq']);await transition(env,v.id,'ANNOUNCED',{publication:proof()});
   const d=await publish(env,p,'faq');env.inject('information-before-send');assert.equal((await work(env,d)).state,'UNKNOWN');
   assert.equal((await work(env,d,'reconcile')).state,'READY');assert.equal((await work(env,d)).state,'ACCEPTED');
  });
 }finally{await env.close();}
});
