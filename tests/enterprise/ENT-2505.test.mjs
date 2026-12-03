import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {informationEnvironment,createUnit,transition,rejects,OWNER,APPROVER,WORKER} from './information-harness.mjs';

// ENT-2505: post-announcement update obligations, gated publication, per-channel tracking and remediation.
const VERSION='b'.repeat(64);
const purposes=['deal-evaluation','board-report','public-disclosure'];
const publication=(versionDigest=VERSION,items=['announcementSummary'])=>({medium:'synthetic-official-site',versionDigest,items,confirmedAt:new Date().toISOString()});
const due=(minutes=60)=>new Date(Date.now()+minutes*60000).toISOString();
async function planFor(env,unit,targets){
 const plan=await env.f.call(OWNER,'infoUpdatePlan',{id:'plan-'+randomUUID().slice(0,8),unit,purpose:'public-disclosure',expectedVersionDigest:VERSION,targets,basis:[{source:'synthetic://policy/disclosure',label:'公表後更新方針'}]});
 return env.f.call(APPROVER,'infoUpdateApprove',{id:plan.id,revision:plan.revision,decision:'APPROVE'});
}
const target=(channel,minutes)=>({channel,owner:OWNER,due:due(minutes),items:['announcementSummary']});
const draft=async(env,plan,channel)=>{const p=await env.f.call(OWNER,'infoUpdateStatus',{id:plan.id});return env.f.call(OWNER,'infoUpdateDraft',{id:plan.id,revision:p.revision,channel,artifact:'draft-'+randomUUID().slice(0,8)});};
const publish=async(env,plan,channel,who=APPROVER)=>{const p=await env.f.call(OWNER,'infoUpdateStatus',{id:plan.id});return env.f.call(who,'infoUpdatePublish',{id:plan.id,revision:p.revision,channel,artifact:'pub-'+randomUUID().slice(0,8),distribution:'dist-'+randomUUID().slice(0,8)});};
const work=(env,id,mode='dispatch')=>env.f.kernel.enterpriseInformationWork(env.f.credentials[WORKER],{id,mode});
const channelState=async(env,plan,channel)=>(await env.f.call(OWNER,'infoUpdateStatus',{id:plan.id})).targets.find(t=>t.channel===channel);

test('ENT-2505 post-announcement updates contract',async t=>{
 const env=await informationEnvironment();
 await env.f.call('publisher','lifecycleRegister',{kind:'role',key:APPROVER,data:{roles:['info-approver','channel-publisher']}});
 try{
  await t.test('ENT-2505 AC-01 approved obligations name channels, owners, deadlines and items, separately from permission to publish',async t=>{
   await t.test('positive ENT-2505 approved plan, prepared drafts and published channels after the official release',async()=>{
    const x=await createUnit(env,{purposes});await transition(env,x.id,'ANNOUNCEMENT_PLANNED');
    const plan=await planFor(env,x.id,[target('website'),target('faq')]);assert.equal(plan.state,'APPROVED');
    for(const ch of ['website','faq'])assert.equal((await draft(env,plan,ch)).targets.find(tt=>tt.channel===ch).state,'DRAFT_READY');
    await transition(env,x.id,'ANNOUNCED',{publication:publication()});
    for(const ch of ['website','faq']){const s=await publish(env,plan,ch);assert.equal((await work(env,s.targets.find(tt=>tt.channel===ch).distribution)).state,'ACCEPTED');}
    assert.deepEqual((await env.f.call(OWNER,'infoUpdateStatus',{id:plan.id})).targets.map(tt=>tt.state),['ACCEPTED','ACCEPTED']);
   });
   const x=await createUnit(env,{purposes});const plan=await env.f.call(OWNER,'infoUpdatePlan',{id:'plan-'+randomUUID().slice(0,8),unit:x.id,purpose:'public-disclosure',expectedVersionDigest:VERSION,targets:[target('sns',-5)],basis:[{source:'s',label:'方針'}]});
   assert.equal(plan.state,'PROPOSED');await rejects(env.f.call(OWNER,'infoUpdateApprove',{id:plan.id,revision:plan.revision,decision:'APPROVE'}),'PERMISSION_DENIED');
   const approved=await env.f.call(APPROVER,'infoUpdateApprove',{id:plan.id,revision:plan.revision,decision:'APPROVE'});
   const sns=approved.targets[0];assert.equal(sns.owner,OWNER);assert.deepEqual(sns.items,['announcementSummary']);assert.equal(sns.overdue,true);assert.equal(sns.retractable,false);
   await rejects(env.f.call(OWNER,'infoUpdatePlan',{id:'plan-'+randomUUID().slice(0,8),unit:x.id,purpose:'public-disclosure',expectedVersionDigest:VERSION,targets:[{...target('blog'),channel:'blog'}],basis:[{source:'s',label:'l'}]}),'INVALID_ARGUMENT');
  });
  await t.test('ENT-2505 AC-02 a scheduled time never publishes; official evidence of the planned version is required; drafting and publishing are separate',async()=>{
   const x=await createUnit(env,{purposes});await transition(env,x.id,'ANNOUNCEMENT_PLANNED');const plan=await planFor(env,x.id,[target('website')]);await draft(env,plan,'website');
   await rejects(publish(env,plan,'website'),'INVALID_STATE');
   await transition(env,x.id,'ANNOUNCED',{publication:publication('c'.repeat(64))});await rejects(publish(env,plan,'website'),'INVALID_STATE');
   const y=await createUnit(env,{purposes});await transition(env,y.id,'ANNOUNCEMENT_PLANNED');const p2=await planFor(env,y.id,[target('website')]);await draft(env,p2,'website');
   await transition(env,y.id,'ANNOUNCED',{publication:publication()});
   await rejects(publish(env,p2,'website',OWNER),'PERMISSION_DENIED');
   await transition(env,y.id,'UNKNOWN');await rejects(publish(env,p2,'website'),['PERMISSION_DENIED','INVALID_STATE']);
   assert.equal((await channelState(env,p2,'website')).state,'DRAFT_READY');
  });
  await t.test('ENT-2505 AC-03 per-channel partial success, unknown results, retries, deduplication, content checks and remediation that keeps history',async()=>{
   const x=await createUnit(env,{purposes});await transition(env,x.id,'ANNOUNCEMENT_PLANNED');const plan=await planFor(env,x.id,[target('website'),target('sns'),target('faq')]);
   for(const ch of ['website','sns','faq'])await draft(env,plan,ch);await transition(env,x.id,'ANNOUNCED',{publication:publication()});
   const web=(await publish(env,plan,'website')).targets.find(tt=>tt.channel==='website').distribution;assert.equal((await work(env,web)).state,'ACCEPTED');
   const sns=(await publish(env,plan,'sns')).targets.find(tt=>tt.channel==='sns').distribution;env.effects.fault('lost-ack');assert.equal((await work(env,sns)).state,'UNKNOWN');
   await rejects(work(env,sns),'INVALID_STATE');
   assert.deepEqual((await env.f.call(OWNER,'infoUpdateStatus',{id:plan.id})).targets.map(tt=>tt.state),['ACCEPTED','UNKNOWN','DRAFT_READY']);
   assert.equal((await work(env,sns,'reconcile')).state,'ACCEPTED');
   const op=(await env.f.owner.query('SELECT operation_id FROM enterprise_info_distributions WHERE id=$1',[sns])).rows[0].operation_id;
   assert.deepEqual((await env.effects.ledger()).filter(r=>r.id===op).map(r=>r.applications),[1],'the lost acknowledgement was reconciled without a second delivery');
   await transition(env,x.id,'CORRECTED',{items:{announcementSummary:{label:'公表概要',value:'訂正後の合成概要',classification:'CONFIDENTIAL',published:true}}});
   await rejects(publish(env,plan,'faq'),'STALE_APPROVAL');
   for(const ch of ['website','sns'])assert.equal((await channelState(env,plan,ch)).state,'CORRECTION_REQUIRED');
   let s=await env.f.call(OWNER,'infoUpdateStatus',{id:plan.id});
   await rejects(env.f.call('publisher','infoRemediate',{id:plan.id,revision:s.revision,channel:'sns',action:'retracted',note:'削除済みと主張'}),'INVALID_ARGUMENT');
   s=await env.f.call('publisher','infoRemediate',{id:plan.id,revision:s.revision,channel:'sns',action:'notified-unrecoverable',note:'拡散済みのため回収不能。訂正投稿で是正'});
   s=await env.f.call('publisher','infoRemediate',{id:plan.id,revision:s.revision,channel:'website',action:'corrected',note:'訂正版に差替え'});
   assert.equal(s.targets.find(tt=>tt.channel==='sns').remediation[0].action,'notified-unrecoverable');
   assert.equal((await env.f.owner.query('SELECT count(*)::int n FROM enterprise_info_distributions WHERE id=ANY($1)',[[web,sns]])).rows[0].n,2);
  });
  await t.test('negative-authorization ENT-2505 plans are invisible to other departments and only assigned owners draft',async()=>{
   const x=await createUnit(env,{purposes});await transition(env,x.id,'ANNOUNCEMENT_PLANNED');const plan=await planFor(env,x.id,[{...target('website'),owner:APPROVER}]);
   for(const who of ['other','reviewer'])await rejects(env.f.call(who,'infoUpdateStatus',{id:plan.id}),'NOT_FOUND');
   await rejects(draft(env,plan,'website'),'PERMISSION_DENIED');
  });
  await t.test('persistence ENT-2505 plans and channel states survive a restart',async()=>{
   const x=await createUnit(env,{purposes});await transition(env,x.id,'ANNOUNCEMENT_PLANNED');const plan=await planFor(env,x.id,[target('website')]);await draft(env,plan,'website');
   env.restart();assert.equal((await channelState(env,plan,'website')).state,'DRAFT_READY');
  });
  await t.test('failure-recovery ENT-2505 an aborted publish request leaves the draft ready and retries once',async()=>{
   const x=await createUnit(env,{purposes});await transition(env,x.id,'ANNOUNCEMENT_PLANNED');const plan=await planFor(env,x.id,[target('website')]);await draft(env,plan,'website');
   await transition(env,x.id,'ANNOUNCED',{publication:publication()});const s=await env.f.call(OWNER,'infoUpdateStatus',{id:plan.id}),key=randomUUID();
   const body={id:plan.id,revision:s.revision,channel:'website',artifact:'pub-'+randomUUID().slice(0,8),distribution:'dist-'+randomUUID().slice(0,8)};
   env.inject('enterprise-before-audit');await rejects(env.f.kernel.enterprise(env.f.credentials[APPROVER],{operation:'infoUpdatePublish',body,key}),'UNAVAILABLE');
   assert.equal((await channelState(env,plan,'website')).state,'DRAFT_READY');
   await env.f.kernel.enterprise(env.f.credentials[APPROVER],{operation:'infoUpdatePublish',body,key});await env.f.kernel.enterprise(env.f.credentials[APPROVER],{operation:'infoUpdatePublish',body,key});
   assert.equal((await channelState(env,plan,'website')).state,'READY');
  });
 }finally{await env.close();}
});
