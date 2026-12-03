// Information state model (ENT-2501), dynamic use decisions (ENT-2502) and
// change events / freshness (ENT-2503).
//
// A unit records a business fact (e.g. an M&A consideration) with its fact state,
// item-level classification and publication, purposes, business-valid time,
// system-recorded time, owner, basis, recheck deadline and source version.
// Every use (read, generate, approve, distribute) is decided at the boundary from
// the CURRENT state and the CURRENT caller; indexes, caches and past permissions
// never grant use. Units a caller may not know about are indistinguishable from
// missing ones (NOT_FOUND), including in lists and counts.
import {exact,fail,digest} from '../contracts.mjs';
import {id,scope,classifications} from './contracts.mjs';
import {authorize} from './security.mjs';

export const infoPermissions={infoCreate:'action',infoMember:'records',infoTransition:'action',infoApprove:'approve',infoRecheck:'action',
 infoRead:'read',infoAsOf:'read',infoDecide:'read',infoList:'search',infoFreshness:'search',infoDerive:'action',infoArtifactRead:'read',
 infoDistribute:'action',infoDistributionCancel:'action',infoEvent:'worker',infoReconcile:'records',infoDependentRegister:'records',infoDependentResolve:'records',infoSearch:'search',infoHold:'records',infoErase:'records'};
export const infoReads=['infoRead','infoAsOf','infoDecide','infoList','infoFreshness','infoArtifactRead','infoSearch'];
// Facts that a use may claim. Announcement, signing and completion are separate events.
const CLAIMS={planned:s=>!['TERMINATED','WITHDRAWN'].includes(s),announced:(s,x)=>PUBLIC_STATES.has(s)&&!!x.data.publication,signed:s=>['SIGNED','COMPLETED'].includes(s),completed:s=>s==='COMPLETED',terminated:s=>s==='TERMINATED'};

export const STATES=['CONSIDERING','ANNOUNCEMENT_PLANNED','ANNOUNCED','SIGNED','COMPLETED','TERMINATED','CORRECTED','WITHDRAWN','UNKNOWN'];
const TRANSITIONS={CONSIDERING:['ANNOUNCEMENT_PLANNED','SIGNED','TERMINATED','UNKNOWN'],ANNOUNCEMENT_PLANNED:['ANNOUNCED','TERMINATED','UNKNOWN'],
 ANNOUNCED:['SIGNED','COMPLETED','CORRECTED','WITHDRAWN','UNKNOWN'],SIGNED:['ANNOUNCED','COMPLETED','TERMINATED','UNKNOWN'],CORRECTED:['CORRECTED','COMPLETED','WITHDRAWN','UNKNOWN'],
 COMPLETED:['CORRECTED','UNKNOWN'],TERMINATED:['CORRECTED'],WITHDRAWN:[],UNKNOWN:['CONSIDERING','ANNOUNCEMENT_PLANNED','ANNOUNCED','SIGNED','COMPLETED','TERMINATED']};
// Transitions that change what may be used or disclosed need a second person.
const NEEDS_APPROVAL=new Set(['ANNOUNCED','TERMINATED','WITHDRAWN','CORRECTED','COMPLETED']);
const PUBLIC_STATES=new Set(['ANNOUNCED','SIGNED','COMPLETED','CORRECTED']);
const DESTINATIONS=['internal','public-presentation','external'];
const ACTIONS=['read','generate','approve','distribute'];
const DEPENDENT_KINDS=['search-index','vector-index','cache','conversation','scheduled-material','feature','simulation','model'];
const levels=['PUBLIC','INTERNAL','CONFIDENTIAL','STRICT','RESTRICTED'];

const text=(x,max=500)=>{if(typeof x!=='string'||!x.trim()||x.length>max)fail('INVALID_ARGUMENT');return x;};
const time=x=>{if(typeof x!=='string'||!Number.isFinite(Date.parse(x)))fail('INVALID_ARGUMENT');return new Date(x).toISOString();};
const who=c=>({actor:c.actor,subject:c.subject});
const same=(a,b)=>!!a&&!!b&&(a.subject===b.subject||a.actor===b.actor);
const visibleLabel=(c,label)=>label==='PUBLIC'||c.fields.includes(label)||label==='STRICT'&&c.fields.includes('RESTRICTED');
function basis(value){if(!Array.isArray(value)||!value.length||value.length>20)fail('INVALID_ARGUMENT');for(const b of value){exact(b,['source','label']);text(b.source,300);text(b.label,120);}return value;}
function items(value){
 if(!value||typeof value!=='object'||Array.isArray(value)||!Object.keys(value).length||Object.keys(value).length>40)fail('INVALID_ARGUMENT');
 for(const [key,v] of Object.entries(value)){id(key);exact(v,['label','value','classification','published'],['label','value','classification']);text(v.label,80);text(String(v.value),2000);if(!classifications.includes(v.classification))fail('INVALID_ARGUMENT');if(v.published!==undefined&&typeof v.published!=='boolean')fail('INVALID_ARGUMENT');v.published=v.published??false;}
 return value;
}
async function hasRole(r,c,role){const row=await r.one("SELECT data FROM enterprise_lifecycle_registry WHERE tenant=$1 AND kind='role' AND key=$2",[c.tenant,c.subject]);return !!row?.data.roles?.includes(role);}
async function member(r,c,x){return same(x.data.owner,c)||!!await r.one('SELECT 1 FROM enterprise_info_members WHERE tenant=$1 AND unit=$2 AND principal=$3',[c.tenant,x.id,c.subject]);}
const publicItems=x=>Object.entries(x.data.items).filter(([,v])=>v.published).map(([k])=>k);
function freshness(k,x){
 const s=x.data.source,ageMinutes=(k.clock()-Date.parse(s.checkedAt))/60000;
 return {stale:s.gap||ageMinutes>s.maxAgeMinutes,overdue:Date.parse(x.data.recheckDue)<=k.clock(),ageMinutes:Math.max(0,Math.round(ageMinutes)),gap:s.gap};
}

// Returns {x, isMember} or fails NOT_FOUND without revealing whether the unit exists.
async function load(r,c,key,{lock=false}={}){
 id(key);const x=await r.one(`SELECT * FROM enterprise_info_units WHERE tenant=$1 AND id=$2${lock?' FOR UPDATE':''}`,[c.tenant,key]);
 if(!x||!c.scopes.some(s=>digest(s)===digest(x.scope))||!visibleLabel(c,x.scope.classification))fail('NOT_FOUND');
 const isMember=await member(r,c,x);
 if(!isMember&&!(PUBLIC_STATES.has(x.data.state)&&publicItems(x).length&&x.data.publication))fail('NOT_FOUND');
 return {x,isMember};
}
function view(k,x,isMember,c){
 const shown=Object.fromEntries(Object.entries(x.data.items).filter(([,v])=>(isMember||v.published)&&visibleLabel(c,v.classification)));
 return {id:x.id,revision:x.revision,member:isMember,title:isMember?x.data.title:null,caseId:isMember?x.data.caseId:null,legalEntityId:x.data.legalEntityId,
  state:x.data.state,version:x.data.version,items:shown,purposes:isMember?x.data.purposes:['public-disclosure'],validFrom:x.data.validFrom,validTo:x.data.validTo??null,recordedAt:x.data.recordedAt,
  owner:isMember?x.data.owner.actor:null,basis:isMember?x.data.basis:[],recheckDue:isMember?x.data.recheckDue:null,publication:x.data.publication,
  retainUntil:isMember?x.data.retainUntil:null,legalHold:isMember?x.data.legalHold:null,erased:!!x.data.erased,
  pending:isMember?x.data.pending:null,source:isMember?{...x.data.source,...freshness(k,x)}:null,history:isMember?x.data.history:[]};
}

// ENT-2502: one decision function used by reads, generation, approval and every send attempt.
export function decide(k,c,x,isMember,{action,purpose,destination,itemKeys,claim}){
 const reasons=[],keys=itemKeys??Object.keys(x.data.items),f=freshness(k,x),state=x.data.state;
 if(!ACTIONS.includes(action)||!DESTINATIONS.includes(destination))fail('INVALID_ARGUMENT');
 const external=destination!=='internal';
 for(const key of keys){
  const item=x.data.items[key];if(!item){reasons.push('UNKNOWN_ITEM');continue;}
  if(!visibleLabel(c,item.classification))reasons.push('ITEM_CLASSIFICATION');
  if(external&&!item.published)reasons.push('ITEM_NOT_PUBLISHED');
  if(!isMember&&!item.published)reasons.push('NOT_A_PARTICIPANT');
 }
 if(external){
  if(!PUBLIC_STATES.has(state)||!x.data.publication)reasons.push('NOT_OFFICIALLY_PUBLISHED');
  if(purpose!=='public-disclosure'&&!x.data.purposes.includes(purpose))reasons.push('PURPOSE');
 }else{
  if(!isMember)reasons.push('NOT_A_PARTICIPANT');
  if(isMember&&!x.data.purposes.includes(purpose))reasons.push('PURPOSE');
 }
 if(state==='TERMINATED'&&['forecast','plan'].includes(purpose))reasons.push('TERMINATED_NOT_PLANNABLE');
 if(action!=='read'){
  if(state==='UNKNOWN'||x.data.conflict)reasons.push('STATE_UNCERTAIN');
  if(x.data.validTo&&Date.parse(x.data.validTo)<=k.clock())reasons.push('EXPIRED');
  if(['WITHDRAWN'].includes(state)&&external)reasons.push('WITHDRAWN');
 }
 if(action==='distribute'&&external&&(f.stale||f.overdue))reasons.push('RECONCILE_REQUIRED');
 if(x.data.pending&&action==='distribute')reasons.push('PENDING_STATE_CHANGE');
 if(claim!==undefined){if(!CLAIMS[claim])fail('INVALID_ARGUMENT');if(!CLAIMS[claim](state,x))reasons.push('FACT_NOT_ESTABLISHED');}
 if(x.data.erased&&action!=='read')reasons.push('ERASED');
 return {allowed:!reasons.length,reasons:[...new Set(reasons)]};
}

async function saveUnit(k,r,u,c,x,actionId,event,{newVersion=false,validFrom}={}){
 const now=new Date(k.clock()).toISOString();
 if(newVersion){
  await r.query('UPDATE enterprise_info_versions SET superseded_at=$3 WHERE tenant=$1 AND id=$2 AND superseded_at IS NULL',[c.tenant,x.id,now]);
  x.data.version++;x.data.recordedAt=now;if(validFrom)x.data.validFrom=validFrom;
  await r.query('INSERT INTO enterprise_info_versions(tenant,id,version,valid_from,recorded_at,data,action_id) VALUES($1,$2,$3,$4,$5,$6,$7)',[c.tenant,x.id,x.data.version,x.data.validFrom,now,JSON.stringify(snapshot(x)),actionId]);
  // Every dependent that copied or learned from the old version must be refreshed or restricted.
  await r.query("UPDATE enterprise_info_dependents SET state=CASE WHEN kind='model' THEN 'RESTRICTED_PENDING_RETRAIN' ELSE 'STALE' END,data=data||jsonb_build_object('staleSinceVersion',$3::int) WHERE tenant=$1 AND unit=$2",[c.tenant,x.id,x.data.version]);
  // Sent distributions whose source fact was corrected or withdrawn need a recorded correction.
  if(['CORRECTED','WITHDRAWN','TERMINATED'].includes(x.data.state))await r.query("UPDATE enterprise_info_distributions SET state='CORRECTION_REQUIRED' WHERE tenant=$1 AND state='ACCEPTED' AND data->'units' ? $2",[c.tenant,x.id]);
 }
 x.revision++;x.data.history.push({at:now,actor:c.actor,version:x.data.version,...event});
 k.journal.append({operationKind:'info-version',tenant:c.tenant,id:x.id,revision:x.revision,version:x.data.version,actionId});
 await r.query('UPDATE enterprise_info_units SET revision=$3,data=$4,action_id=$5 WHERE tenant=$1 AND id=$2',[c.tenant,x.id,x.revision,JSON.stringify(x.data),actionId]);
}
const snapshot=x=>({state:x.data.state,items:x.data.items,purposes:x.data.purposes,validFrom:x.data.validFrom,validTo:x.data.validTo??null,basis:x.data.basis,publication:x.data.publication,title:x.data.title,version:x.data.version});
async function canManage(r,c,x){return same(x.data.owner,c)||await hasRole(r,c,'info-owner')&&await member(r,c,x);}

export async function information(k,u,r,c,op,b,actionId){
 if(op==='infoCreate'){
  exact(b,['id','scope','title','caseId','legalEntityId','state','items','purposes','validFrom','validTo','basis','recheckDue','maxAgeMinutes','originVersion','retainUntil'],['id','scope','title','caseId','legalEntityId','state','items','purposes','validFrom','basis','recheckDue']);
  id(b.id);scope(b.scope);authorize(c,{tenant:c.tenant,store:null,enterprise_scope:b.scope});if(!visibleLabel(c,b.scope.classification))fail('PERMISSION_DENIED');
  text(b.title,200);id(b.caseId);id(b.legalEntityId);if(!['CONSIDERING','UNKNOWN'].includes(b.state))fail('INVALID_ARGUMENT');items(b.items);
  if(Object.values(b.items).some(v=>v.published))fail('INVALID_ARGUMENT',{reason:'publication requires an approved announcement'});
  if(!Array.isArray(b.purposes)||!b.purposes.length||b.purposes.length>10)fail('INVALID_ARGUMENT');b.purposes.forEach(id);basis(b.basis);
  const maxAge=b.maxAgeMinutes??1440;if(!Number.isSafeInteger(maxAge)||maxAge<1)fail('INVALID_ARGUMENT');
  if(await r.one('SELECT 1 FROM enterprise_info_units WHERE tenant=$1 AND id=$2',[c.tenant,b.id]))fail('CONFLICT');
  const now=new Date(k.clock()).toISOString();
  const data={title:b.title,caseId:b.caseId,legalEntityId:b.legalEntityId,owner:who(c),state:b.state,version:1,items:b.items,purposes:b.purposes,validFrom:time(b.validFrom),...(b.validTo?{validTo:time(b.validTo)}:{}),
   recordedAt:now,basis:b.basis,recheckDue:time(b.recheckDue),originVersion:b.originVersion??'1',publication:null,pending:null,conflict:false,
   retainUntil:time(b.retainUntil??'2036-12-31T00:00:00.000Z'),legalHold:false,erased:false,
   source:{version:0,checkedAt:now,maxAgeMinutes:maxAge,gap:false,failures:0},history:[{at:now,actor:c.actor,version:1,event:'CREATED'}]};
  await r.query('INSERT INTO enterprise_info_units VALUES($1,$2,1,$3,$4,$5)',[c.tenant,b.id,JSON.stringify(b.scope),JSON.stringify(data),actionId]);
  await r.query('INSERT INTO enterprise_info_versions(tenant,id,version,valid_from,recorded_at,data,action_id) VALUES($1,$2,1,$3,$4,$5,$6)',[c.tenant,b.id,data.validFrom,now,JSON.stringify(snapshot({data})),actionId]);
  await r.query('INSERT INTO enterprise_info_members VALUES($1,$2,$3)',[c.tenant,b.id,c.subject]);
  k.journal.append({operationKind:'info-version',tenant:c.tenant,id:b.id,revision:1,version:1,actionId});
  return view(k,{id:b.id,revision:1,data},true,c);
 }
 if(op==='infoList'||op==='infoFreshness'){
  exact(b,[]);const rows=await r.query('SELECT * FROM enterprise_info_units WHERE tenant=$1 ORDER BY id',[c.tenant]),out=[];
  for(const x of rows){
   if(!c.scopes.some(s=>digest(s)===digest(x.scope))||!visibleLabel(c,x.scope.classification))continue;
   const isMember=await member(r,c,x);if(!isMember&&!(PUBLIC_STATES.has(x.data.state)&&publicItems(x).length&&x.data.publication))continue;
   if(op==='infoList'){out.push({id:x.id,title:isMember?x.data.title:null,state:x.data.state,version:x.data.version,member:isMember});continue;}
   if(!isMember)continue;
   const dependents=await r.query('SELECT kind,state FROM enterprise_info_dependents WHERE tenant=$1 AND unit=$2',[c.tenant,x.id]);
   out.push({id:x.id,title:x.data.title,state:x.data.state,version:x.data.version,sourceVersion:x.data.source.version,checkedAt:x.data.source.checkedAt,owner:x.data.owner.actor,recheckDue:x.data.recheckDue,failures:x.data.source.failures,lastError:x.data.source.lastError??null,...freshness(k,x),
    buffered:Number((await r.one("SELECT count(*)::int AS n FROM enterprise_info_events WHERE tenant=$1 AND unit=$2 AND state='BUFFERED'",[c.tenant,x.id])).n),
    dependents:dependents.reduce((m,d)=>({...m,[d.state]:(m[d.state]??0)+1}),{})});
  }
  return {items:out};
 }
 if(op==='infoSearch'){
  exact(b,['text']);text(b.text,200);const needle=b.text.toLowerCase(),out=[];
  for(const x of await r.query('SELECT * FROM enterprise_info_units WHERE tenant=$1 ORDER BY id',[c.tenant])){
   if(!c.scopes.some(s=>digest(s)===digest(x.scope))||!visibleLabel(c,x.scope.classification))continue;
   const isMember=await member(r,c,x);if(!isMember&&!(PUBLIC_STATES.has(x.data.state)&&publicItems(x).length&&x.data.publication))continue;
   const fields=Object.entries(x.data.items).filter(([,v])=>(isMember||v.published)&&visibleLabel(c,v.classification)).map(([key,v])=>[key,String(v.value)]);
   if(isMember)fields.push(['title',x.data.title],['caseId',x.data.caseId]);
   const matched=fields.filter(([,v])=>v.toLowerCase().includes(needle)).map(([key])=>key);
   if(matched.length)out.push({id:x.id,title:isMember?x.data.title:null,state:x.data.state,matched});
  }
  return {items:out,count:out.length};
 }
 if(op==='infoDerive'){
  exact(b,['id','kind','scope','sources','purpose','destination','claim'],['id','kind','scope','sources','purpose','destination']);id(b.id);scope(b.scope);authorize(c,{tenant:c.tenant,store:null,enterprise_scope:b.scope});
  if(!['summary','aggregate','quote','ai-output','presentation','feature','simulation'].includes(b.kind)||!Array.isArray(b.sources)||!b.sources.length||b.sources.length>20)fail('INVALID_ARGUMENT');id(b.purpose);if(!DESTINATIONS.includes(b.destination))fail('INVALID_ARGUMENT');
  if(await r.one('SELECT 1 FROM enterprise_info_artifacts WHERE tenant=$1 AND id=$2',[c.tenant,b.id]))fail('CONFLICT');
  const lineage=[],content={};let label=0;
  for(const s of b.sources){
   exact(s,['unit','items']);const {x,isMember}=await load(r,c,s.unit);if(!Array.isArray(s.items)||!s.items.length)fail('INVALID_ARGUMENT');
   const decision=decide(k,c,x,isMember,{action:'generate',purpose:b.purpose,destination:b.destination,itemKeys:s.items,claim:b.claim});if(!decision.allowed)fail('PERMISSION_DENIED',{reasons:decision.reasons});
   for(const key of s.items){content[`${x.id}.${key}`]=x.data.items[key].value;label=Math.max(label,levels.indexOf(x.data.items[key].classification));}
   lineage.push({unit:x.id,version:x.data.version,items:s.items,published:s.items.every(key=>x.data.items[key].published)});
  }
  // Derived outputs inherit the strictest source label, the purpose and the lineage.
  const data={purpose:b.purpose,destination:b.destination,claim:b.claim??null,classification:levels[label],lineage,content,author:who(c),createdAt:new Date(k.clock()).toISOString()};
  await r.query('INSERT INTO enterprise_info_artifacts VALUES($1,$2,$3,$4,$5,$6)',[c.tenant,b.id,b.kind,JSON.stringify(b.scope),JSON.stringify(data),actionId]);
  return {id:b.id,kind:b.kind,classification:data.classification,lineage,content};
 }
 if(op==='infoArtifactRead'||op==='infoDistribute'){
  exact(b,op==='infoArtifactRead'?['id']:['id','artifact','destination']);
  const artifactId=op==='infoArtifactRead'?b.id:b.artifact;id(artifactId);
  const a=await r.one('SELECT * FROM enterprise_info_artifacts WHERE tenant=$1 AND id=$2',[c.tenant,artifactId]);if(!a)fail('NOT_FOUND');authorize(c,{tenant:c.tenant,store:null,enterprise_scope:a.scope});
  const destination=op==='infoArtifactRead'?a.data.destination:b.destination;if(!DESTINATIONS.includes(destination))fail('INVALID_ARGUMENT');
  // Use is re-decided against the current sources and the current caller, never the author's past access.
  const checks=[];
  for(const s of a.data.lineage){
   let loaded;try{loaded=await load(r,c,s.unit);}catch(error){if(error.code==='NOT_FOUND'){checks.push({unit:null,allowed:false,reasons:['NOT_AVAILABLE']});continue;}throw error;}
   const decision=decide(k,c,loaded.x,loaded.isMember,{action:op==='infoDistribute'?'distribute':'read',purpose:a.data.purpose,destination,itemKeys:s.items,claim:a.data.claim??undefined});
   checks.push({unit:s.unit,allowed:decision.allowed&&loaded.x.data.version===s.version,reasons:[...decision.reasons,...(loaded.x.data.version!==s.version?['SOURCE_VERSION_CHANGED']:[])]});
  }
  const usable=checks.every(x=>x.allowed);
  if(op==='infoArtifactRead')return {id:a.id,kind:a.kind,classification:a.data.classification,usable,checks,content:usable?a.data.content:null};
  if(!usable)fail('PERMISSION_DENIED',{reasons:checks.flatMap(x=>x.reasons)});
  id(b.id);if(await r.one('SELECT 1 FROM enterprise_info_distributions WHERE tenant=$1 AND id=$2',[c.tenant,b.id]))fail('CONFLICT');
  const action=await u.action(actionId);
  const event={contractVersion:'2.0.0',operationKind:'information-distribution',destination,artifact:a.id,operationId:action.operation_id,actionId,aggregateId:null,units:a.data.lineage.map(s=>({unit:s.unit,version:s.version})),contentDigest:digest(a.data.content),content:a.data.content};
  await r.query("INSERT INTO enterprise_info_distributions VALUES($1,$2,$3,$4,$5,'READY',$6,$7)",[c.tenant,b.id,a.id,destination,action.operation_id,JSON.stringify({units:a.data.lineage.map(s=>s.unit),versions:Object.fromEntries(a.data.lineage.map(s=>[s.unit,s.version])),event,eventDigest:digest(event),requester:{actor:c.actor,subject:c.subject,tenant:c.tenant,delegationId:c.delegationId,revision:c.revision},history:[{at:new Date(k.clock()).toISOString(),actor:c.actor,event:'REQUESTED'}]}),actionId]);
  return {id:b.id,state:'READY',operationId:action.operation_id};
 }
 if(op==='infoDistributionCancel'){
  exact(b,['id','reason']);id(b.id);text(b.reason);const dist=await r.one('SELECT * FROM enterprise_info_distributions WHERE tenant=$1 AND id=$2 FOR UPDATE',[c.tenant,b.id]);if(!dist)fail('NOT_FOUND');
  const a=await r.one('SELECT * FROM enterprise_info_artifacts WHERE tenant=$1 AND id=$2',[c.tenant,dist.artifact]);authorize(c,{tenant:c.tenant,store:null,enterprise_scope:a.scope});
  // Defined order: a cancel before the send intent wins; after the intent it cannot un-send, so the result is recorded for correction.
  const next=dist.state==='READY'?'CANCELLED':['UNKNOWN','ACCEPTED'].includes(dist.state)?'CORRECTION_REQUIRED':null;if(!next)fail('INVALID_STATE');
  dist.data.history.push({at:new Date(k.clock()).toISOString(),actor:c.actor,event:'CANCEL_REQUESTED',reason:b.reason,stateAtCancel:dist.state});
  await r.query('UPDATE enterprise_info_distributions SET state=$3,data=$4 WHERE tenant=$1 AND id=$2',[c.tenant,b.id,next,JSON.stringify(dist.data)]);return {id:b.id,state:next};
 }
 if(op==='infoEvent'||op==='infoReconcile'){
  const isEvent=op==='infoEvent';
  exact(b,isEvent?['unit','sequence','change','approvedBy']:['unit','snapshot']);
  const x=await r.one('SELECT * FROM enterprise_info_units WHERE tenant=$1 AND id=$2 FOR UPDATE',[c.tenant,id(b.unit)]);
  if(!x||!c.scopes.some(s=>digest(s)===digest(x.scope))||!visibleLabel(c,x.scope.classification))fail('NOT_FOUND');
  const now=new Date(k.clock()).toISOString();
  if(!isEvent){
   exact(b.snapshot,['sourceVersion','state','items','checkedAt'],['sourceVersion','checkedAt']);if(!Number.isSafeInteger(b.snapshot.sourceVersion)||b.snapshot.sourceVersion<0)fail('INVALID_ARGUMENT');time(b.snapshot.checkedAt);
   if(b.snapshot.sourceVersion<x.data.source.version){x.data.source.failures++;x.data.source.lastError='SOURCE_OLDER_THAN_LOCAL';await saveUnit(k,r,u,c,x,actionId,{event:'RECONCILE_REJECTED_OLDER'});return {unit:x.id,state:'REJECTED_OLDER',version:x.data.version};}
   if(b.snapshot.sourceVersion>x.data.source.version){
    if(b.snapshot.state!==undefined&&!STATES.includes(b.snapshot.state))fail('INVALID_ARGUMENT');if(b.snapshot.items)items(b.snapshot.items);
    if(b.snapshot.state)x.data.state=b.snapshot.state;if(b.snapshot.items)x.data.items=b.snapshot.items;x.data.source.version=b.snapshot.sourceVersion;
    await r.query("DELETE FROM enterprise_info_events WHERE tenant=$1 AND unit=$2 AND state='BUFFERED' AND source_sequence<=$3",[c.tenant,x.id,b.snapshot.sourceVersion]);
    x.data.source.gap=!!await r.one("SELECT 1 FROM enterprise_info_events WHERE tenant=$1 AND unit=$2 AND state='BUFFERED'",[c.tenant,x.id]);
    x.data.source.checkedAt=b.snapshot.checkedAt;x.data.source.lastError=null;await saveUnit(k,r,u,c,x,actionId,{event:'RECONCILED_FROM_SOURCE',sourceVersion:b.snapshot.sourceVersion},{newVersion:true});
    return {unit:x.id,state:'APPLIED',version:x.data.version,gap:x.data.source.gap};
   }
   x.data.source.checkedAt=b.snapshot.checkedAt;x.data.source.lastError=null;await saveUnit(k,r,u,c,x,actionId,{event:'RECONCILED_UNCHANGED'});return {unit:x.id,state:'UNCHANGED',version:x.data.version,gap:x.data.source.gap};
  }
  // Events: monotonic per-unit source sequence. Duplicates are idempotent, gaps are buffered and flagged.
  if(!Number.isSafeInteger(b.sequence)||b.sequence<1)fail('INVALID_ARGUMENT');exact(b.approvedBy,['subject']);
  if(b.approvedBy.subject!==x.data.owner.subject&&!await r.one("SELECT 1 FROM enterprise_lifecycle_registry WHERE tenant=$1 AND kind='role' AND key=$2 AND data->'roles' ? 'info-owner'",[c.tenant,b.approvedBy.subject]))fail('PERMISSION_DENIED',{reason:'change not approved by the responsible owner'});
  exact(b.change,['state','items','validFrom','basis'],['basis']);basis(b.change.basis);if(b.change.state!==undefined&&!STATES.includes(b.change.state))fail('INVALID_ARGUMENT');if(b.change.items)items(b.change.items);if(b.change.validFrom)time(b.change.validFrom);
  const eventDigest=digest({sequence:b.sequence,change:b.change,approvedBy:b.approvedBy}),existing=await r.one('SELECT * FROM enterprise_info_events WHERE tenant=$1 AND unit=$2 AND source_sequence=$3',[c.tenant,x.id,b.sequence]);
  if(existing||b.sequence<=x.data.source.version){if(existing&&existing.digest!==eventDigest)fail('CONFLICT',{reason:'different event with the same sequence'});return {unit:x.id,state:'DUPLICATE',version:x.data.version};}
  await r.query('INSERT INTO enterprise_info_events VALUES($1,$2,$3,$4,$5,$6,$7)',[c.tenant,x.id,b.sequence,eventDigest,'BUFFERED',JSON.stringify({change:b.change,approvedBy:b.approvedBy}),now]);
  let applied=0;
  for(;;){
   const next=await r.one("SELECT * FROM enterprise_info_events WHERE tenant=$1 AND unit=$2 AND source_sequence=$3 AND state='BUFFERED'",[c.tenant,x.id,x.data.source.version+1]);if(!next)break;
   const ch=next.event.change;if(ch.state){if(!(TRANSITIONS[x.data.state]??[]).includes(ch.state)&&ch.state!==x.data.state){x.data.conflict=true;}else x.data.state=ch.state;}
   if(ch.items)x.data.items={...x.data.items,...ch.items};x.data.basis=ch.basis;x.data.source.version=next.source_sequence;
   await r.query("UPDATE enterprise_info_events SET state='APPLIED' WHERE tenant=$1 AND unit=$2 AND source_sequence=$3",[c.tenant,x.id,next.source_sequence]);
   await saveUnit(k,r,u,c,x,actionId,{event:'EVENT_APPLIED',sourceSequence:next.source_sequence},{newVersion:true,validFrom:ch.validFrom});applied++;
  }
  x.data.source.gap=!!await r.one("SELECT 1 FROM enterprise_info_events WHERE tenant=$1 AND unit=$2 AND state='BUFFERED'",[c.tenant,x.id]);
  if(!applied){await saveUnit(k,r,u,c,x,actionId,{event:'EVENT_BUFFERED',sourceSequence:b.sequence});return {unit:x.id,state:'BUFFERED',version:x.data.version,gap:true};}
  await r.query('UPDATE enterprise_info_units SET data=$3 WHERE tenant=$1 AND id=$2',[c.tenant,x.id,JSON.stringify(x.data)]);
  return {unit:x.id,state:'APPLIED',applied,version:x.data.version,gap:x.data.source.gap,conflict:x.data.conflict};
 }
 if(op==='infoDependentRegister'||op==='infoDependentResolve'){
  if(op==='infoDependentRegister'){exact(b,['id','unit','kind','ref']);id(b.id);await load(r,c,b.unit);if(!DEPENDENT_KINDS.includes(b.kind))fail('INVALID_ARGUMENT');text(b.ref,300);
   const x=(await load(r,c,b.unit)).x;await r.query("INSERT INTO enterprise_info_dependents VALUES($1,$2,$3,$4,'CURRENT',$5) ON CONFLICT(tenant,id) DO NOTHING",[c.tenant,b.id,b.unit,b.kind,JSON.stringify({ref:b.ref,version:x.data.version})]);return {id:b.id,state:'CURRENT'};}
  exact(b,['id','state','note']);id(b.id);text(b.note);const d=await r.one('SELECT * FROM enterprise_info_dependents WHERE tenant=$1 AND id=$2 FOR UPDATE',[c.tenant,b.id]);if(!d)fail('NOT_FOUND');const {x}=await load(r,c,d.unit);
  // A trained model cannot simply forget: allowed outcomes are quarantine or verified retraining, never deletion.
  const allowed=d.kind==='model'?['QUARANTINED','RETRAINED_AND_REVALIDATED']:['CURRENT'];if(!allowed.includes(b.state))fail('INVALID_ARGUMENT');
  await r.query('UPDATE enterprise_info_dependents SET state=$3,data=$4 WHERE tenant=$1 AND id=$2',[c.tenant,b.id,b.state,JSON.stringify({...d.data,version:x.data.version,note:b.note,resolvedBy:c.actor})]);return {id:b.id,state:b.state};
 }
 // Unit-addressed operations.
 const {x,isMember}=await load(r,c,b?.id,{lock:!['infoRead','infoAsOf','infoDecide'].includes(op)});
 if(op==='infoRead'){exact(b,['id']);return view(k,x,isMember,c);}
 if(op==='infoDecide'){exact(b,['id','action','purpose','destination','items','claim'],['id','action','purpose','destination']);if(b.items!==undefined&&!Array.isArray(b.items))fail('INVALID_ARGUMENT');id(b.purpose);return decide(k,c,x,isMember,{action:b.action,purpose:b.purpose,destination:b.destination,itemKeys:b.items,claim:b.claim});}
 if(op==='infoAsOf'){
  // Reconstruct what was valid at validAt as known at knownAt. Access is the caller's CURRENT access.
  exact(b,['id','validAt','knownAt']);const validAt=time(b.validAt),knownAt=time(b.knownAt);if(!isMember)fail('NOT_FOUND');
  const row=await r.one('SELECT * FROM enterprise_info_versions WHERE tenant=$1 AND id=$2 AND recorded_at<=$3 AND valid_from<=$4 ORDER BY version DESC LIMIT 1',[c.tenant,x.id,knownAt,validAt]);
  if(!row)return {id:x.id,validAt,knownAt,known:false};
  const items=Object.fromEntries(Object.entries(row.data.items).filter(([,v])=>visibleLabel(c,v.classification)));
  return {id:x.id,validAt,knownAt,known:true,version:row.version,state:row.data.state,items,recordedAt:row.recorded_at.toISOString(),validFrom:row.valid_from.toISOString(),supersededAt:row.superseded_at?.toISOString()??null};
 }
 if(op==='infoMember'){exact(b,['id','principal','present']);id(b.principal);if(typeof b.present!=='boolean'||!await canManage(r,c,x))fail('PERMISSION_DENIED');
  if(b.present)await r.query('INSERT INTO enterprise_info_members VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[c.tenant,x.id,b.principal]);else await r.query('DELETE FROM enterprise_info_members WHERE tenant=$1 AND unit=$2 AND principal=$3',[c.tenant,x.id,b.principal]);
  await saveUnit(k,r,u,c,x,actionId,{event:b.present?'MEMBER_ADDED':'MEMBER_REMOVED',principal:b.principal});return {id:x.id,principal:b.principal,present:b.present};}
 if(b.revision!==x.revision)fail('CONFLICT');
 if(op==='infoHold'){exact(b,['id','revision','hold','basis']);if(typeof b.hold!=='boolean'||!await canManage(r,c,x))fail('PERMISSION_DENIED');basis(b.basis);
  x.data.legalHold=b.hold;await saveUnit(k,r,u,c,x,actionId,{event:b.hold?'LEGAL_HOLD_SET':'LEGAL_HOLD_RELEASED'});return view(k,x,isMember,c);}
 if(op==='infoErase'){
  // Termination is never a reason to erase: only an expired retention period without a legal hold is.
  exact(b,['id','revision','basis']);if(!await canManage(r,c,x))fail('PERMISSION_DENIED');basis(b.basis);
  if(x.data.legalHold||Date.parse(x.data.retainUntil)>k.clock())fail('PERMISSION_DENIED',{reason:'retention or legal hold'});
  for(const v of Object.values(x.data.items)){v.value='（保存期限満了により消去）';v.published=false;}x.data.erased=true;
  await r.query("UPDATE enterprise_info_versions SET data=jsonb_set(data,'{items}','{}'::jsonb) WHERE tenant=$1 AND id=$2",[c.tenant,x.id]);
  await saveUnit(k,r,u,c,x,actionId,{event:'ERASED'},{newVersion:true});return view(k,x,isMember,c);
 }
 if(op==='infoRecheck'){exact(b,['id','revision','recheckDue','basis']);if(!await canManage(r,c,x))fail('PERMISSION_DENIED');basis(b.basis);const due=time(b.recheckDue);if(Date.parse(due)<=k.clock())fail('INVALID_ARGUMENT');
  x.data.recheckDue=due;x.data.basis=b.basis;await saveUnit(k,r,u,c,x,actionId,{event:'RECHECKED',recheckDue:due});return view(k,x,isMember,c);}
 if(op==='infoTransition'){
  exact(b,['id','revision','to','basis','validFrom','publication','items'],['id','revision','to','basis','validFrom']);if(!await canManage(r,c,x))fail('PERMISSION_DENIED');
  if(!STATES.includes(b.to)||!(TRANSITIONS[x.data.state]??[]).includes(b.to))fail('INVALID_STATE');basis(b.basis);const validFrom=time(b.validFrom);if(x.data.pending)fail('CONFLICT');
  if(b.items!==undefined){if(!['CORRECTED'].includes(b.to))fail('INVALID_ARGUMENT');items(b.items);}
  let publication=null;
  if(b.to==='ANNOUNCED'){
   // Scheduled time alone never publishes: the official medium, its version digest and the released items are required.
   exact(b.publication,['medium','versionDigest','items','confirmedAt']);text(b.publication.medium,120);if(!/^[a-f0-9]{64}$/.test(b.publication.versionDigest))fail('INVALID_ARGUMENT');time(b.publication.confirmedAt);
   if(!Array.isArray(b.publication.items)||!b.publication.items.length||b.publication.items.some(key=>!x.data.items[key]))fail('INVALID_ARGUMENT');publication=b.publication;
  }else if(b.publication!==undefined)fail('INVALID_ARGUMENT');
  const change={to:b.to,basis:b.basis,validFrom,publication,items:b.items??null,requestedBy:who(c),at:new Date(k.clock()).toISOString()};
  if(NEEDS_APPROVAL.has(b.to)){x.data.pending=change;await saveUnit(k,r,u,c,x,actionId,{event:'TRANSITION_REQUESTED',to:b.to});return view(k,x,isMember,c);}
  await apply(k,r,u,c,x,change,actionId);return view(k,x,isMember,c);
 }
 if(op==='infoApprove'){
  exact(b,['id','revision','decision']);if(!x.data.pending)fail('INVALID_STATE');if(!['APPROVE','REJECT'].includes(b.decision))fail('INVALID_ARGUMENT');
  if(same(x.data.pending.requestedBy,c)||!isMember||!await hasRole(r,c,'info-approver'))fail('PERMISSION_DENIED');
  if(b.decision==='REJECT'){const to=x.data.pending.to;x.data.pending=null;await saveUnit(k,r,u,c,x,actionId,{event:'TRANSITION_REJECTED',to});return view(k,x,isMember,c);}
  if(!(TRANSITIONS[x.data.state]??[]).includes(x.data.pending.to))fail('INVALID_STATE');
  const change=x.data.pending;x.data.pending=null;await apply(k,r,u,c,x,{...change,approvedBy:who(c)},actionId);return view(k,x,isMember,c);
 }
 fail('UNSUPPORTED_CAPABILITY');
}
async function apply(k,r,u,c,x,change,actionId){
 x.data.state=change.to;x.data.basis=change.basis;x.data.conflict=false;
 if(change.items)x.data.items={...x.data.items,...change.items};
 if(change.publication){
  // Publication releases only the listed items; other terms and evaluations stay restricted.
  for(const key of change.publication.items)x.data.items[key].published=true;x.data.publication=change.publication;
 }
 if(change.to==='WITHDRAWN')for(const v of Object.values(x.data.items))v.published=false;
 await saveUnit(k,r,u,c,x,actionId,{event:'TRANSITIONED',to:change.to,approvedBy:change.approvedBy?.actor??null},{newVersion:true,validFrom:change.validFrom});
}
export async function infoReplay(k,r,c,op,b){if(b?.id&&['infoTransition','infoApprove','infoRecheck','infoMember','infoHold','infoErase'].includes(op))await load(r,c,b.id);}
