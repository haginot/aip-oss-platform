// Post-announcement updates and correction tracking (ENT-2505).
// An approved update plan is the business OBLIGATION (which channels, who, by when,
// which items). Permission to publish is decided separately at publish time from the
// official publication evidence and the current state. Drafting and publishing are
// done by different people; each channel is tracked on its own distribution.
import {exact,fail,digest} from '../contracts.mjs';
import {id} from './contracts.mjs';
import {information} from './information-state.mjs';

export const updatePermissions={infoUpdatePlan:'action',infoUpdateApprove:'approve',infoUpdateDraft:'action',infoUpdatePublish:'action',infoRemediate:'records',infoUpdateStatus:'read'};
export const updateReads=['infoUpdateStatus'];
// Channels whose copies can be taken down by us, and channels whose copies cannot be recalled.
const CHANNELS={website:{retractable:true},faq:{retractable:true},'sales-material':{retractable:true},sns:{retractable:false},'press-wire':{retractable:false}};
const REMEDIATIONS={true:['retracted','corrected'],false:['corrected','notified-unrecoverable']};
const text=(x,max=500)=>{if(typeof x!=='string'||!x.trim()||x.length>max)fail('INVALID_ARGUMENT');return x;};
const time=x=>{if(typeof x!=='string'||!Number.isFinite(Date.parse(x)))fail('INVALID_ARGUMENT');return new Date(x).toISOString();};
async function hasRole(r,c,role){const row=await r.one("SELECT data FROM enterprise_lifecycle_registry WHERE tenant=$1 AND kind='role' AND key=$2",[c.tenant,c.subject]);return !!row?.data.roles?.includes(role);}
const now=k=>new Date(k.clock()).toISOString();

async function loadPlan(k,u,r,c,key){
 id(key);const p=await r.one('SELECT * FROM enterprise_info_update_plans WHERE tenant=$1 AND id=$2 FOR UPDATE',[c.tenant,key]);if(!p)fail('NOT_FOUND');
 // Seeing a plan requires seeing its unit (members, or anyone once the unit is public).
 const unit=await information(k,u,r,c,'infoRead',{id:p.unit});return {p,unit};
}
async function savePlan(k,r,c,p,actionId,event){
 p.revision++;p.data.history.push({at:now(k),actor:c.actor,...event});
 await r.query('UPDATE enterprise_info_update_plans SET revision=$3,state=$4,data=$5,action_id=$6 WHERE tenant=$1 AND id=$2',[c.tenant,p.id,p.revision,p.state,JSON.stringify(p.data),actionId]);
}
async function status(k,r,c,p){
 const targets=[];
 for(const t of p.data.targets){
  const d=t.distribution?await r.one('SELECT state,data FROM enterprise_info_distributions WHERE tenant=$1 AND id=$2',[c.tenant,t.distribution]):null;
  const state=d?.state??t.state;
  targets.push({channel:t.channel,owner:t.owner,due:t.due,items:t.items,state,retractable:CHANNELS[t.channel].retractable,
   overdue:Date.parse(t.due)<=k.clock()&&!['ACCEPTED','CORRECTION_REQUIRED'].includes(state),distribution:t.distribution??null,remediation:t.remediation??[]});
 }
 return {id:p.id,unit:p.unit,state:p.state,revision:p.revision,purpose:p.data.purpose,expectedVersionDigest:p.data.expectedVersionDigest,targets,history:p.data.history};
}

export async function updates(k,u,r,c,op,b,actionId){
 if(op==='infoUpdatePlan'){
  exact(b,['id','unit','purpose','expectedVersionDigest','targets','basis']);id(b.id);id(b.purpose);
  const unit=await information(k,u,r,c,'infoRead',{id:b.unit});if(!unit.member||unit.owner!==c.actor)fail('PERMISSION_DENIED');
  if(!unit.purposes.includes(b.purpose)||!/^[a-f0-9]{64}$/.test(b.expectedVersionDigest))fail('INVALID_ARGUMENT');
  if(!Array.isArray(b.targets)||!b.targets.length||b.targets.length>10)fail('INVALID_ARGUMENT');
  const channels=new Set();
  for(const t of b.targets){exact(t,['channel','owner','due','items']);if(!CHANNELS[t.channel]||channels.has(t.channel))fail('INVALID_ARGUMENT');channels.add(t.channel);id(t.owner);time(t.due);
   if(!Array.isArray(t.items)||!t.items.length||t.items.some(key=>!unit.items[key]))fail('INVALID_ARGUMENT');}
  if(!Array.isArray(b.basis)||!b.basis.length)fail('INVALID_ARGUMENT');
  if(await r.one('SELECT 1 FROM enterprise_info_update_plans WHERE tenant=$1 AND id=$2',[c.tenant,b.id]))fail('CONFLICT');
  const data={purpose:b.purpose,expectedVersionDigest:b.expectedVersionDigest,basis:b.basis,requestedBy:{actor:c.actor,subject:c.subject},
   targets:b.targets.map(t=>({...t,due:time(t.due),state:'PLANNED'})),history:[{at:now(k),actor:c.actor,event:'PROPOSED'}]};
  await r.query("INSERT INTO enterprise_info_update_plans VALUES($1,$2,$3,1,'PROPOSED',$4,$5)",[c.tenant,b.id,b.unit,JSON.stringify(data),actionId]);
  return status(k,r,c,{id:b.id,unit:b.unit,state:'PROPOSED',revision:1,data});
 }
 const {p,unit}=await loadPlan(k,u,r,c,b?.id);
 if(op==='infoUpdateStatus'){exact(b,['id']);return status(k,r,c,p);}
 if(b.revision!==p.revision)fail('CONFLICT');
 if(op==='infoUpdateApprove'){
  exact(b,['id','revision','decision']);if(p.state!=='PROPOSED')fail('INVALID_STATE');if(!['APPROVE','REJECT'].includes(b.decision))fail('INVALID_ARGUMENT');
  if(p.data.requestedBy.subject===c.subject||!unit.member||!await hasRole(r,c,'info-approver'))fail('PERMISSION_DENIED');
  p.state=b.decision==='APPROVE'?'APPROVED':'REJECTED';p.data.approvedBy={actor:c.actor,subject:c.subject};await savePlan(k,r,c,p,actionId,{event:p.state});return status(k,r,c,p);
 }
 if(p.state!=='APPROVED')fail('INVALID_STATE');
 const target=p.data.targets.find(t=>t.channel===b.channel);
 if(op==='infoUpdateDraft'){
  // Preparing a draft is internal work by the assigned owner; it never publishes anything.
  exact(b,['id','revision','channel','artifact']);if(!target)fail('NOT_FOUND');if(target.owner!==c.subject||!unit.member)fail('PERMISSION_DENIED');
  if(!['PLANNED','DRAFT_READY'].includes(target.state))fail('INVALID_STATE');
  const draft=await information(k,u,r,c,'infoDerive',{id:b.artifact,kind:'presentation',scope:(await r.one('SELECT scope FROM enterprise_info_units WHERE tenant=$1 AND id=$2',[c.tenant,p.unit])).scope,sources:[{unit:p.unit,items:target.items}],purpose:p.data.purpose,destination:'internal'},actionId);
  Object.assign(target,{state:'DRAFT_READY',draft:draft.id,draftDigest:digest(draft.content),drafter:{actor:c.actor,subject:c.subject}});
  await savePlan(k,r,c,p,actionId,{event:'DRAFTED',channel:b.channel});return status(k,r,c,p);
 }
 if(op==='infoUpdatePublish'){
  exact(b,['id','revision','channel','artifact','distribution']);if(!target)fail('NOT_FOUND');
  if(target.state!=='DRAFT_READY')fail('INVALID_STATE');
  if(!await hasRole(r,c,'channel-publisher')||target.drafter.subject===c.subject||target.drafter.actor===c.actor)fail('PERMISSION_DENIED');
  // A scheduled time never publishes: the official medium's evidence for the planned version is required.
  if(!unit.publication||unit.publication.versionDigest!==p.data.expectedVersionDigest)fail('INVALID_STATE',{reason:'official publication of the planned version not confirmed'});
  // Re-derive from the current facts; publish only if it is exactly the reviewed draft.
  const fresh=await information(k,u,r,c,'infoDerive',{id:b.artifact,kind:'presentation',scope:(await r.one('SELECT scope FROM enterprise_info_units WHERE tenant=$1 AND id=$2',[c.tenant,p.unit])).scope,sources:[{unit:p.unit,items:target.items}],purpose:p.data.purpose,destination:'public-presentation',claim:'announced'},actionId);
  if(digest(fresh.content)!==target.draftDigest)fail('STALE_APPROVAL',{reason:'content differs from the reviewed draft'});
  const sent=await information(k,u,r,c,'infoDistribute',{id:b.distribution,artifact:fresh.id,destination:'external'},actionId);
  Object.assign(target,{state:'PUBLISH_REQUESTED',artifact:fresh.id,distribution:sent.id,publisher:{actor:c.actor,subject:c.subject}});
  await r.query("UPDATE enterprise_info_distributions SET data=data||jsonb_build_object('channel',$3::text) WHERE tenant=$1 AND id=$2",[c.tenant,sent.id,b.channel]);
  await savePlan(k,r,c,p,actionId,{event:'PUBLISH_REQUESTED',channel:b.channel,distribution:sent.id});return status(k,r,c,p);
 }
 if(op==='infoRemediate'){
  // Corrections and withdrawals never delete what was published; copies that cannot be recalled are recorded as such.
  exact(b,['id','revision','channel','action','note']);if(!target?.distribution)fail('NOT_FOUND');text(b.note);
  const d=await r.one('SELECT state FROM enterprise_info_distributions WHERE tenant=$1 AND id=$2',[c.tenant,target.distribution]);
  if(d.state!=='CORRECTION_REQUIRED')fail('INVALID_STATE');if(!REMEDIATIONS[CHANNELS[b.channel].retractable].includes(b.action))fail('INVALID_ARGUMENT');
  target.remediation=[...(target.remediation??[]),{at:now(k),actor:c.actor,action:b.action,note:b.note}];
  await savePlan(k,r,c,p,actionId,{event:'REMEDIATED',channel:b.channel,action:b.action});return status(k,r,c,p);
 }
 fail('UNSUPPORTED_CAPABILITY');
}
export async function updateReplay(k,r,c,op,b){const p=b?.id&&await r.one('SELECT unit FROM enterprise_info_update_plans WHERE tenant=$1 AND id=$2',[c.tenant,b.id]);if(p){const x=await r.one('SELECT scope FROM enterprise_info_units WHERE tenant=$1 AND id=$2',[c.tenant,p.unit]);if(!x||!c.scopes.some(s=>digest(s)===digest(x.scope)))fail('NOT_FOUND');}}
