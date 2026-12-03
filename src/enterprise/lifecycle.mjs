// Declarative business lifecycles (ENT-8xx..ENT-23xx use cases).
// Each definition in config/enterprise/lifecycles describes ordered stages, roles,
// governance metadata and controls. Controls are enforced here, server side, on
// every command; the browser and the definitions never grant authority.
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import {exact,fail,digest} from '../contracts.mjs';
import {id,scope,classifications} from './contracts.mjs';
import {authorize} from './security.mjs';
import {journeyCancelled} from './controls.mjs';

export const lifecyclePermissions={lifecycleDefinitions:'read',lifecycleRead:'read',lifecycleList:'search',lifecycleReport:'search',lifecycleAccess:'read',lifecycleInbox:'search',lifecycleAudit:'audit',
 lifecycleCreate:'action',lifecycleAdvance:'action',lifecycleApprove:'approve',lifecycleCancel:'action',lifecycleRegister:'records'};
export const lifecycleReads=['lifecycleDefinitions','lifecycleRead','lifecycleList','lifecycleReport','lifecycleAccess','lifecycleInbox','lifecycleAudit'];
export const lifecycleCaseOps=new Set(['lifecycleRead','lifecycleAccess','lifecycleAudit','lifecycleCreate','lifecycleAdvance','lifecycleApprove','lifecycleCancel']);

const STAGE_KINDS=['start','task','approval','effect'];
const ATTRIBUTE_TYPES=['string','integer','boolean','strings','date'];
const CONTROLS={
 approvedVersion:['approval','effect'],
 embargo:['until'],
 immutableAfter:['stage'],
 evidenceRequired:['stage'],
 segregation:['stages'],
 limit:['attribute','stages'],
 unique:['attributes'],
 consent:['subjectAttribute','purpose','stages'],
 boundary:['attribute','ownerAttribute'],
 audience:['attribute','allowed'],
 deadline:['attribute','stages'],
 qualification:['stage','qualification'],
 identityVerified:['verify','stages'],
 conflict:['stages','attribute'],
 splitThreshold:['attribute','threshold','approval','role'],
 jurisdiction:['attribute','allowed'],
 verifiedChange:['attribute','verify'],
 downgrade:['attribute','order','stage'],
 redaction:['patterns'],
 purpose:['allowed'],
 minimumGroup:['k'],
 grantWhileActive:['attribute','from'],
 match:['left','right'],
 sum:['total','parts'],
 prohibited:['attribute','values'],
 validity:['attribute','stages'],
 notBefore:['attribute','stages'],
 systemSample:['population','sample','size','stage'],
 subset:['attribute','of'],
 // Declarative: the engine always rejects stale revisions and cancellation while an effect is pending.
 concurrency:[],
 terminal:[]
};
const OPTIONAL={minimumGroup:['attribute'],redaction:['example'],limit:['max','limitAttribute'],immutableAfter:['attributes'],segregation:['includeCreator'],jurisdiction:['allowedAttribute'],
 qualification:['attribute'],embargo:['participantsAttribute','permanent'],unique:['includeCompleted'],grantWhileActive:['until'],conflict:['hideFromRelated']};
const FLAGS=['includeCreator','permanent','includeCompleted','hideFromRelated'];

const text=(x,max=500)=>{if(typeof x!=='string'||!x.trim()||x.length>max)fail('INVALID_ARGUMENT');return x;};
const list=(x,max=50)=>{if(!Array.isArray(x)||x.length>max)fail('INVALID_ARGUMENT');return x;};

export function validateLifecycle(d){
 exact(d,['schemaVersion','issueId','id','version','title','department','governance','attributes','stages','controls','fixture']);
 if(d.schemaVersion!==1||!/^ENT-\d{3,4}$/.test(d.issueId))fail('INVALID_ARGUMENT');id(d.id);text(d.title,80);text(d.department,80);
 if(!/^\d+\.\d+\.\d+$/.test(d.version))fail('INVALID_ARGUMENT');
 const g=d.governance;exact(g,['owner','assignee','approvers','classification','purpose','retention','jurisdiction','externalEffect','cancellation','recovery']);
 for(const k of ['owner','assignee','externalEffect','cancellation','recovery'])text(g[k]);
 list(g.approvers,10).forEach(x=>text(x,80));if(!classifications.includes(g.classification))fail('INVALID_ARGUMENT');id(g.purpose);
 if(!/^P(\d+Y)?(\d+M)?(\d+D)?$/.test(g.retention)||g.retention==='P')fail('INVALID_ARGUMENT');
 if(!list(g.jurisdiction,10).length||g.jurisdiction.some(x=>!/^[A-Z]{2}$/.test(x)))fail('INVALID_ARGUMENT');
 if(!d.attributes||typeof d.attributes!=='object'||Array.isArray(d.attributes)||Object.keys(d.attributes).length>24)fail('INVALID_ARGUMENT');
 for(const [name,a] of Object.entries(d.attributes)){id(name);exact(a,['type','label','required'],['type','label']);if(!ATTRIBUTE_TYPES.includes(a.type))fail('INVALID_ARGUMENT');text(a.label,80);if(a.required!==undefined&&typeof a.required!=='boolean')fail('INVALID_ARGUMENT');}
 if(!Array.isArray(d.stages)||d.stages.length<3||d.stages.length>10)fail('INVALID_ARGUMENT');
 const ids=new Set();
 d.stages.forEach((s,i)=>{
  exact(s,['id','label','kind','roles','quorum','destination','edit','distinctRoles','payload'],['id','label','kind']);id(s.id);text(s.label,40);
  if(ids.has(s.id)||!STAGE_KINDS.includes(s.kind)||(i===0)!==(s.kind==='start'))fail('INVALID_ARGUMENT');ids.add(s.id);
  if(s.roles!==undefined)list(s.roles,10).forEach(id);
  if(s.kind==='approval'&&(!s.roles?.length||!Number.isInteger(s.quorum)||s.quorum<1||s.quorum>4))fail('INVALID_ARGUMENT');
  if(s.kind!=='approval'&&s.quorum!==undefined)fail('INVALID_ARGUMENT');
  if((s.kind==='effect')!==(s.destination!==undefined))fail('INVALID_ARGUMENT');if(s.destination!==undefined)id(s.destination);
  if(s.edit!==undefined&&(typeof s.edit!=='boolean'||s.kind!=='task'))fail('INVALID_ARGUMENT');
  // distinctRoles: every listed role must be represented among the approving votes.
  if(s.distinctRoles!==undefined&&(s.distinctRoles!==true||s.kind!=='approval'||s.quorum<s.roles.length))fail('INVALID_ARGUMENT');
  // payload: the attributes an effect may send; the default sends all of them.
  if(s.payload!==undefined&&(s.kind!=='effect'||list(s.payload,24).some(a=>!d.attributes[a])))fail('INVALID_ARGUMENT');
 });
 const stage=x=>{if(!ids.has(x))fail('INVALID_ARGUMENT');return x;},attr=x=>{if(!d.attributes[x])fail('INVALID_ARGUMENT');return x;};
 if(!list(d.controls,12).length)fail('INVALID_ARGUMENT');
 for(const c of d.controls){
  const required=CONTROLS[c?.type];if(!required)fail('INVALID_ARGUMENT');
  exact(c,['type','counterexample',...required,...(OPTIONAL[c.type]??[])],['type','counterexample',...required]);text(c.counterexample,120);
  for(const k of ['approval','effect','until','stage','verify','from'])if(c[k]!==undefined)stage(c[k]);
  for(const k of FLAGS)if(c[k]!==undefined&&typeof c[k]!=='boolean')fail('INVALID_ARGUMENT');
  for(const k of ['stages'])if(c[k]!==undefined)list(c[k],10).forEach(stage);
  for(const k of ['attribute','subjectAttribute','ownerAttribute','limitAttribute','left','right','total','population','sample','allowedAttribute','of','participantsAttribute'])if(c[k]!==undefined)attr(c[k]);
  for(const k of ['attributes','parts'])if(c[k]!==undefined)list(c[k],10).forEach(attr);
  for(const k of ['allowed','values','order'])if(c[k]!==undefined)list(c[k],30).forEach(x=>text(x,80));
  if(c.patterns!==undefined)list(c.patterns,10).forEach(x=>{text(x,120);new RegExp(x,'u');});
  for(const k of ['max','threshold','k','size'])if(c[k]!==undefined&&(!Number.isSafeInteger(c[k])||c[k]<0))fail('INVALID_ARGUMENT');
  if(c.type==='approvedVersion'&&(kindOf(d,c.approval)!=='approval'||kindOf(d,c.effect)==='approval'))fail('INVALID_ARGUMENT');
  if(['splitThreshold'].includes(c.type)&&kindOf(d,c.approval)!=='approval')fail('INVALID_ARGUMENT');
  if(c.role!==undefined)id(c.role);if(c.purpose!==undefined)id(c.purpose);if(c.qualification!==undefined)id(c.qualification);
 }
 // Synthetic, valid sample data for demonstrations and tests; never real records.
 exact(d.fixture,['attributes']);attributes(d,d.fixture.attributes);
 for(const c of control(d,'redaction'))if(c.example!==undefined&&!c.patterns.some(x=>new RegExp(x,'u').test(text(c.example,200))))fail('INVALID_ARGUMENT');
 for(const c of control(d,'purpose'))if(!c.allowed.includes(d.governance.purpose))fail('INVALID_ARGUMENT');
 return d;
}
const kindOf=(d,stageId)=>d.stages.find(s=>s.id===stageId)?.kind;

// Definitions are versioned (ENT-704). The files in lifecycles/ are the current versions
// used for new cases; lifecycles/archive/<issueId>@<version>.json keeps earlier versions so
// that a case continues under the version it was created with, after an upgrade and after a
// rollback. ENTERPRISE_LIFECYCLE_DIR selects a company-specific directory at startup.
function definitionDirectory(){const dir=process.env.ENTERPRISE_LIFECYCLE_DIR;return dir?pathToFileURL(dir.endsWith('/')?dir:dir+'/'):new URL('../../config/enterprise/lifecycles/',import.meta.url);}
function loadDefinitions(directory=definitionDirectory()){
 const current=new Map(),versions=new Map();
 if(!fs.existsSync(directory))return {current,versions};
 const read=(dir,name)=>{try{return validateLifecycle(JSON.parse(fs.readFileSync(new URL(name,dir),'utf8')));}catch(error){throw new Error(`invalid lifecycle definition ${name}: ${error.code??error.message}`,{cause:error});}};
 const files=dir=>fs.readdirSync(dir).filter(n=>n.endsWith('.json')).sort();
 for(const name of files(directory)){
  const d=read(directory,name);if(current.has(d.id)||name!==d.issueId+'.json')throw new Error(`invalid lifecycle definition ${name}: INVALID_ARGUMENT`);
  const frozen=Object.freeze({...d,digest:digest(d)});current.set(d.id,frozen);versions.set(d.id+'@'+d.version,frozen);
 }
 const archive=new URL('archive/',directory);
 if(fs.existsSync(archive))for(const name of files(archive)){
  const d=read(archive,name),key=d.id+'@'+d.version,frozen=Object.freeze({...d,digest:digest(d)});
  if(name!==`${d.issueId}@${d.version}.json`)throw new Error(`invalid lifecycle definition archive/${name}: INVALID_ARGUMENT`);
  if(versions.has(key)&&versions.get(key).digest!==frozen.digest)throw new Error(`invalid lifecycle definition archive/${name}: version ${d.version} differs from the current file`);
  if(!versions.has(key))versions.set(key,frozen);
 }
 return {current,versions};
}
// Replaces the loaded definitions only when the whole directory validates, so a broken
// upgrade leaves the previous definitions active (deployment upgrade or rollback).
export function reloadLifecycleDefinitions(directory=definitionDirectory()){
 const next=loadDefinitions(directory);
 lifecycleDefinitions.clear();for(const [k,v] of next.current)lifecycleDefinitions.set(k,v);
 lifecycleVersions.clear();for(const [k,v] of next.versions)lifecycleVersions.set(k,v);
 return {current:next.current.size,versions:next.versions.size};
}
export function lifecycleDefinitionVersion(definitionId,version){const d=lifecycleVersions.get(definitionId+'@'+version);if(!d)fail('UNSUPPORTED_VERSION');return d;}
export function lifecycleDefinition(definitionId){const d=lifecycleDefinitions.get(definitionId);if(!d)fail('NOT_FOUND');return d;}

const visible=(c,label)=>label==='PUBLIC'||c.fields.includes(label)||label==='STRICT'&&c.fields.includes('RESTRICTED');
const same=(a,b)=>!!a&&!!b&&(a.subject===b.subject||a.actor===b.actor||a.subject===b.actor||a.actor===b.subject);
const who=c=>({actor:c.actor,subject:c.subject});
export const binding=data=>digest({title:data.title,content:data.content,attributes:data.attributes});
const control=(d,type)=>d.controls.filter(c=>c.type===type);
const stageIndex=(d,stageId)=>d.stages.findIndex(s=>s.id===stageId);
const completedBy=(data,stageId)=>data.completed.filter(x=>x.stage===stageId).at(-1);

async function roles(r,c){const row=await r.one("SELECT data FROM enterprise_lifecycle_registry WHERE tenant=$1 AND kind='role' AND key=$2",[c.tenant,c.subject]);return row?.data.roles??[];}
export async function requireRole(r,c,required){if(!required?.length)return;const own=await roles(r,c);if(!required.some(x=>own.includes(x)))fail('PERMISSION_DENIED');}
async function registry(r,c,kind,key){return (await r.one('SELECT data FROM enterprise_lifecycle_registry WHERE tenant=$1 AND kind=$2 AND key=$3',[c.tenant,kind,key]))?.data;}

export function attributes(d,value,partial=false){
 if(!value||typeof value!=='object'||Array.isArray(value))fail('INVALID_ARGUMENT');
 for(const [name,v] of Object.entries(value)){
  const a=d.attributes[name];if(!a)fail('INVALID_ARGUMENT');
  const ok=a.type==='string'?typeof v==='string'&&v.length<=500:a.type==='integer'?Number.isSafeInteger(v):a.type==='boolean'?typeof v==='boolean':a.type==='date'?typeof v==='string'&&/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{3})?)?Z)?$/.test(v)&&Number.isFinite(Date.parse(v)):Array.isArray(v)&&v.length<=50&&v.every(x=>typeof x==='string'&&x.length<=200);
  if(!ok)fail('INVALID_ARGUMENT');
 }
 if(!partial)for(const [name,a] of Object.entries(d.attributes))if(a.required&&!(name in value))fail('INVALID_ARGUMENT');
 return value;
}
function evidence(value){
 if(value===undefined)return [];
 list(value,20);for(const e of value){exact(e,['source','digest','label'],['source','label']);text(e.source,300);text(e.label,120);if(e.digest!==undefined&&!/^[a-f0-9]{64}$/.test(e.digest))fail('INVALID_ARGUMENT');}
 return value;
}

// Control hooks. Each returns nothing or throws a PlatformError. `phase` is one of
// create | edit | advance | approve | effect. `stage` is the stage being completed.
export async function enforce(k,r,c,d,x,phase,{stage,next,b}={}){
 const now=k.clock();
 for(const ctl of d.controls){
  switch(ctl.type){
   case 'redaction':{
    const values=[next?.title,next?.content,b?.note,b?.reason,...Object.values(next?.attributes??{}).flat()].filter(v=>typeof v==='string');
    if(values.some(v=>ctl.patterns.some(p=>new RegExp(p,'u').test(v))))fail('INVALID_ARGUMENT',{control:'redaction'});break;}
   case 'limit':{
    // Approval stages pass no new values: the stored ones are checked.
    const data=next??x?.data;if(!data||!(ctl.stages.includes(stage?.id)||phase==='create'||phase==='edit'))break;
    const value=data.attributes[ctl.attribute];if(value===undefined)break;
    const max=ctl.limitAttribute?data.attributes[ctl.limitAttribute]:ctl.max;
    if(max===undefined||value>max)fail('INVALID_STATE',{control:'limit'});break;}
   case 'match':{
    if(!next)break;const left=next.attributes[ctl.left],right=next.attributes[ctl.right];
    // Lists are compared as sets: the order of lots or items is not meaningful.
    const norm=v=>Array.isArray(v)?[...v].sort():v;
    if(left!==undefined&&right!==undefined&&digest(norm(left))!==digest(norm(right)))fail('INVALID_ARGUMENT',{control:'match'});break;}
   case 'subset':{
    if(!next)break;const values=next.attributes[ctl.attribute]??[],of=next.attributes[ctl.of]??[];
    if([values].flat().some(v=>![of].flat().includes(v)))fail('INVALID_ARGUMENT',{control:'subset'});break;}
   case 'sum':{
    if(!next)break;const total=next.attributes[ctl.total];if(total===undefined)break;
    const parts=ctl.parts.map(p=>next.attributes[p]).filter(v=>v!==undefined);
    if(parts.length&&parts.reduce((a,v)=>a+v,0)!==total)fail('INVALID_ARGUMENT',{control:'sum'});break;}
   case 'prohibited':{
    if(!next)break;const v=next.attributes[ctl.attribute];const values=Array.isArray(v)?v:v===undefined?[]:[v];
    if(values.some(y=>ctl.values.includes(y)))fail('PERMISSION_DENIED',{control:'prohibited'});break;}
   case 'jurisdiction':{
    if(!next)break;const v=next.attributes[ctl.attribute];if(v===undefined)break;
    const allowed=ctl.allowedAttribute?next.attributes[ctl.allowedAttribute]??[]:ctl.allowed;
    if(!ctl.allowed.includes(v)||!allowed.includes(v))fail('PERMISSION_DENIED',{control:'jurisdiction'});break;}
   case 'audience':{
    if(!next)break;const v=next.attributes[ctl.attribute];if(v===undefined)break;
    if(v.some(y=>!ctl.allowed.includes(y)))fail('PERMISSION_DENIED',{control:'audience'});break;}
   case 'boundary':{
    if(!next)break;const owner=next.attributes[ctl.ownerAttribute],refs=next.attributes[ctl.attribute];if(!refs)break;
    if(refs.some(ref=>ref.split(':')[0]!==owner))fail('PERMISSION_DENIED',{control:'boundary'});break;}
   case 'immutableAfter':{
    if(phase!=='edit'||!x)break;if(!completedBy(x.data,ctl.stage))break;
    const keys=ctl.attributes;const changed=keys?keys.some(a=>digest(x.data.attributes[a])!==digest(next.attributes[a])):binding(x.data)!==binding(next);
    if(changed)fail('INVALID_STATE',{control:'immutableAfter'});break;}
   case 'downgrade':{
    if(!next||!x)break;const before=ctl.order.indexOf(x.data.attributes[ctl.attribute]),after=ctl.order.indexOf(next.attributes[ctl.attribute]);
    if(after<before&&stage?.id!==ctl.stage)fail('PERMISSION_DENIED',{control:'downgrade'});break;}
   case 'verifiedChange':{
    if(phase!=='edit'||!x)break;if(digest(x.data.attributes[ctl.attribute])===digest(next.attributes[ctl.attribute]))break;
    // A changed sensitive value voids the earlier verification; it must be redone by someone else.
    next.verificationRequired={...(next.verificationRequired??{}),[ctl.verify]:true};break;}
   case 'evidenceRequired':{
    if(stage?.id!==ctl.stage)break;const items=b?.evidence??[];if(!items.length)fail('INVALID_ARGUMENT',{control:'evidenceRequired'});break;}
   case 'segregation':{
    if(!stage||!ctl.stages.includes(stage.id)||!x)break;
    const prior=ctl.stages.filter(s=>s!==stage.id).map(s=>[completedBy(x.data,s),...x.data.approvals.filter(v=>v.stage===s)]).flat().filter(Boolean);
    if((ctl.includeCreator!==false&&same(x.data.creator,c))||prior.some(p=>same(p,c)))fail('PERMISSION_DENIED',{control:'segregation'});break;}
   case 'conflict':{
    // Declared related parties are append-only: nobody can remove a name to clear a conflict.
    if(phase==='edit'&&x&&(x.data.attributes[ctl.attribute]??[]).some(p=>!(next.attributes[ctl.attribute]??[]).includes(p)))fail('PERMISSION_DENIED',{control:'conflict'});
    if(!stage||!ctl.stages.includes(stage.id)||!x)break;const related=x.data.attributes[ctl.attribute]??[];
    if(related.includes(c.subject)||related.includes(c.actor)||await registry(r,c,'relationship',c.subject+':'+x.data.creator.subject))fail('PERMISSION_DENIED',{control:'conflict'});break;}
   case 'qualification':{
    if(stage?.id!==ctl.stage)break;const q=await registry(r,c,'qualification',c.subject+':'+ctl.qualification);
    if(!q||Date.parse(q.expires)<=now)fail('PERMISSION_DENIED',{control:'qualification'});
    // Optionally every assignee listed on the case must hold the qualification too.
    if(ctl.attribute)for(const p of [(next??x?.data)?.attributes[ctl.attribute]??[]].flat()){const pq=await registry(r,c,'qualification',p+':'+ctl.qualification);if(!pq||Date.parse(pq.expires)<=now)fail('PERMISSION_DENIED',{control:'qualification'});}break;}
   case 'identityVerified':{
    if(!stage||!ctl.stages.includes(stage.id)||!x)break;const v=completedBy(x.data,ctl.verify);
    if(!v||same(v,x.data.creator)||x.data.verificationRequired?.[ctl.verify])fail('INVALID_STATE',{control:'identityVerified'});break;}
   case 'consent':{
    if(!stage||!ctl.stages.includes(stage.id))break;const subjects=[next??x?.data].map(v=>v.attributes[ctl.subjectAttribute]).flat().filter(Boolean);
    for(const s of subjects){const record=await registry(r,c,'consent',s+':'+ctl.purpose);if(record?.state!=='GRANTED')fail('PERMISSION_DENIED',{control:'consent'});}break;}
   case 'deadline':{
    if(!stage||!ctl.stages.includes(stage.id))break;const due=(next??x.data).attributes[ctl.attribute];
    if(due&&Date.parse(due)<=now)fail('INVALID_STATE',{control:'deadline'});break;}
   case 'validity':{
    if(!stage||!ctl.stages.includes(stage.id))break;const until=(next??x.data).attributes[ctl.attribute];
    if(!until||Date.parse(until)<=now)fail('INVALID_STATE',{control:'validity'});break;}
   case 'notBefore':{
    if(!stage||!ctl.stages.includes(stage.id))break;const from=(next??x.data).attributes[ctl.attribute];
    if(!from||Date.parse(from)>now)fail('INVALID_STATE',{control:'notBefore'});break;}
   case 'approvedVersion':{
    if(stage?.id!==ctl.effect||!x)break;const approved=x.data.approvedBinding?.[ctl.approval];
    if(!approved||approved!==binding(x.data))fail('STALE_APPROVAL',{control:'approvedVersion'});break;}
   case 'splitThreshold':{
    if(stage?.id!==ctl.approval||!x)break;
    // Related open requests by the same requester count together; splitting cannot avoid the threshold.
    const rows=await r.query("SELECT data FROM enterprise_lifecycle WHERE tenant=$1 AND definition=$2 AND active AND id<>$3",[c.tenant,d.id,x.id]);
    const total=rows.filter(y=>y.data.creator.subject===x.data.creator.subject).reduce((a,y)=>a+(y.data.attributes[ctl.attribute]??0),x.data.attributes[ctl.attribute]??0);
    if(total>ctl.threshold)await requireRole(r,c,[ctl.role]);break;}
   case 'systemSample':{
    if(stage?.id!==ctl.stage)break;const data=next??x.data;
    if(digest(data.attributes[ctl.sample]??[])!==digest(systemSample(data.attributes[ctl.population]??[],ctl.size,x?.id??b?.id)))fail('INVALID_ARGUMENT',{control:'systemSample'});break;}
   default:break;
  }
 }
}
// Deterministic sample derived from the case identity; a user cannot pick favourable items.
export function systemSample(population,size,caseId){return [...population].sort((a,b)=>digest([caseId,a]).localeCompare(digest([caseId,b]))).slice(0,size);}

async function participant(r,c,d,x){
 if(same(x.data.creator,c)||x.data.completed.some(y=>same(y,c))||x.data.approvals.some(v=>same(v,c)))return true;
 const embargo=control(d,'embargo')[0];
 // With an insider list, holding a role is not enough: the person must be on the list.
 if(embargo?.participantsAttribute)return (x.data.attributes[embargo.participantsAttribute]??[]).some(p=>p===c.subject||p===c.actor);
 const own=await roles(r,c),limit=embargo?stageIndex(d,embargo.until):d.stages.length-1;
 return d.stages.slice(0,limit+1).some(s=>s.roles?.some(role=>own.includes(role)));
}
async function hidden(r,c,d,x){
 const e=control(d,'embargo')[0];if(!e||completedBy(x.data,e.until)&&!e.permanent)return false;return !(await participant(r,c,d,x));
}
// Information wall: related parties of a conflict control with hideFromRelated cannot see the case at all.
const walled=(c,d,x)=>control(d,'conflict').some(ctl=>ctl.hideFromRelated&&(x.data.attributes[ctl.attribute]??[]).some(p=>p===c.subject||p===c.actor));
async function view(r,c,d,x,o){
 const redact=await hidden(r,c,d,x),stage=d.stages[x.data.stageIndex];
 const effects=await r.query('SELECT stage,operation_id,state FROM enterprise_lifecycle_effects WHERE tenant=$1 AND id=$2 ORDER BY stage',[c.tenant,x.id]);
 return {id:x.id,definition:d.id,issueId:d.issueId,version:x.version,revision:x.revision,objectRevision:o.revision,status:x.data.status,
  stage:stage?{id:stage.id,label:stage.label,kind:stage.kind}:null,embargoed:redact,
  title:redact?null:x.data.title,content:redact?null:x.data.content,attributes:redact?{}:x.data.attributes,
  stages:d.stages.map(s=>({id:s.id,label:s.label,kind:s.kind,completed:!!completedBy(x.data,s.id)})),
  approvals:x.data.approvals.map(v=>({stage:v.stage,actor:v.actor,decision:v.decision,current:v.binding===binding(x.data)})),
  completed:x.data.completed.map(y=>({stage:y.stage,actor:y.actor,at:y.at,note:redact?null:y.note,evidence:redact?[]:y.evidence})),
  effects:effects.map(e=>({stage:e.stage,operationId:e.operation_id,state:e.state})),handoff:x.data.handoff??null,history:x.data.history};
}

// Cross-department flows (ENT-701). A receiving department may start a case from the
// handoff it accepted on a journey. The binding is checked inside the same transaction:
// the accepted step belongs to the case's department, the journey is not cancelled,
// the offered reference is a completed case of the offering department, and each
// accepted step starts at most one case (also enforced by a unique index).
const sameDepartment=(a,b)=>Boolean(a&&b)&&a.legalEntityId===b.legalEntityId&&a.departmentId===b.departmentId&&a.caseId===b.caseId;
async function bindHandoff(k,r,c,b){
 exact(b.handoff,['journey','eventId']);id(b.handoff.journey);id(b.handoff.eventId);
 const j=await r.one("SELECT * FROM enterprise_controls WHERE tenant=$1 AND id=$2 AND kind='journey' FOR UPDATE",[c.tenant,b.handoff.journey]);
 const step=j?.data.steps.find(s=>s.eventId===b.handoff.eventId);
 if(!j||!step&&j.data.offer?.eventId!==b.handoff.eventId||!sameDepartment(step?.scope??j.data.recipientScope,b.scope))fail('NOT_FOUND');
 if(journeyCancelled(k,c.tenant,j.id)||j.data.state!=='ACCEPTED'||!step||j.data.offer?.eventId!==b.handoff.eventId)fail('INVALID_STATE',{control:'handoff'});
 const sender=j.data.steps.find(s=>s.sequence===step.sequence-1)?.scope??j.scope,reference=j.data.offer.payload.reference;
 const upstream=await r.one('SELECT data FROM enterprise_lifecycle WHERE tenant=$1 AND id=$2',[c.tenant,reference]),object=upstream&&await r.object(reference);
 if(!upstream||upstream.data.status!=='COMPLETED'||!sameDepartment(object?.enterprise_scope,sender))fail('INVALID_STATE',{control:'handoff'});
 if(await r.one("SELECT 1 FROM enterprise_lifecycle WHERE tenant=$1 AND data->'handoff'->>'eventId'=$2",[c.tenant,b.handoff.eventId]))fail('CONFLICT',{control:'handoff'});
 return {journey:j.id,flow:j.data.flow,eventId:b.handoff.eventId,sequence:step.sequence,upstream:reference,upstreamDigest:digest(upstream.data)};
}

export async function load(k,r,c,key,{lock=true}={}){
 id(key);const o=await r.object(key);authorize(c,o);if(o.type!=='LifecycleCase'||!visible(c,o.enterprise_scope.classification))fail('NOT_FOUND');
 const x=await r.one(`SELECT * FROM enterprise_lifecycle WHERE tenant=$1 AND id=$2${lock?' FOR UPDATE':''}`,[c.tenant,key]);if(!x)fail('NOT_FOUND');
 // A case runs under the definition version it was created with; a definition edited
 // without a version bump no longer matches the digest the case recorded.
 const d=lifecycleDefinitionVersion(x.definition,x.version);if(x.data.definitionDigest&&x.data.definitionDigest!==d.digest)fail('INCONSISTENT_STATE');if(walled(c,d,x))fail('NOT_FOUND');
 // Journal witness fences an SQL snapshot older than a committed lifecycle version.
 const latest=k.journal.records().filter(v=>v.operationKind==='lifecycle-version'&&v.tenant===c.tenant&&v.id===key).at(-1);
 if(latest&&latest.revision>x.revision){const aborted=k.journal.records().some(v=>v.actionId===latest.actionId&&v.operationKind==='submission'&&v.phase==='ABORTED');if(!aborted)fail('RECOVERING');}
 return {o,x,d};
}
export async function save(k,r,u,c,x,o,actionId,event,{witness=true}={}){
 x.revision++;
 x.data.history.push({at:new Date(k.clock()).toISOString(),actor:c.actor,subject:c.subject,...event});
 // A completed case keeps its business key when the definition forbids duplicates over the whole history.
 const keep=x.data.status==='ACTIVE'||x.data.status==='COMPLETED'&&!!lifecycleVersions.get(x.definition+'@'+x.version)&&control(lifecycleVersions.get(x.definition+'@'+x.version),'unique')[0]?.includeCompleted;
 const key=keep?x.business_key:null;
 if(witness)k.journal.append({operationKind:'lifecycle-version',tenant:c.tenant,id:x.id,revision:x.revision,digest:digest(x.data),actionId});
 await r.query('UPDATE enterprise_lifecycle SET revision=$3,data=$4,active=$5,business_key=$6,action_id=$7 WHERE tenant=$1 AND id=$2',[c.tenant,x.id,x.revision,JSON.stringify(x.data),x.data.status==='ACTIVE',key,actionId]);
 const fields={definition:x.definition,status:x.data.status,stage:x.data.stageIndex};
 await u.mutate(o,fields,actionId);
}
function businessKey(d,attrs){const u=control(d,'unique')[0];if(!u)return null;const parts=u.attributes.map(a=>attrs[a]);if(parts.some(v=>v===undefined))fail('INVALID_ARGUMENT');return digest([d.id,parts]);}

async function createEffect(k,r,u,c,d,x,o,stage,actionId){
 const a=await u.action(actionId);if(!a)fail('INCONSISTENT_STATE');
 const event={contractVersion:'2.0.0',operationKind:'lifecycle-effect',destination:stage.destination,definition:d.id,definitionDigest:d.digest,stage:stage.id,
  operationId:a.operation_id,actionId,aggregateId:x.id,sequence:await u.nextSequence(x.id),tenant:c.tenant,scope:o.enterprise_scope,bindingDigest:binding(x.data),
  payload:{title:x.data.title,attributes:stage.payload?Object.fromEntries(stage.payload.filter(a=>a in x.data.attributes).map(a=>[a,x.data.attributes[a]])):x.data.attributes}};
 await u.enqueue(event);
 await r.query("INSERT INTO enterprise_lifecycle_effects(tenant,id,stage,operation_id,action_id,event,digest,state) VALUES($1,$2,$3,$4,$5,$6,$7,'READY')",[c.tenant,x.id,stage.id,a.operation_id,actionId,event,digest(event)]);
 return a.operation_id;
}

export async function lifecycle(k,u,r,c,op,b,actionId,internal={}){
 if(op==='lifecycleDefinitions'){
  exact(b,['issueId'],[]);
  return {definitions:[...lifecycleDefinitions.values()].filter(d=>!b.issueId||d.issueId===b.issueId).map(d=>({id:d.id,issueId:d.issueId,version:d.version,digest:d.digest,title:d.title,department:d.department,governance:d.governance,companyPolicy:companyPolicy(d),attributes:d.attributes,stages:d.stages,controls:d.controls.map(x=>({type:x.type,counterexample:x.counterexample}))}))};
 }
 if(op==='lifecycleRegister'){
  exact(b,['kind','key','data']);if(c.delegationId)fail('PERMISSION_DENIED');text(b.key,200);
  const shapes={role:['roles'],consent:['subject','purpose','state'],qualification:['principal','qualification','expires'],relationship:['principal','party']};
  if(!shapes[b.kind])fail('INVALID_ARGUMENT');exact(b.data,shapes[b.kind]);
  if(b.kind==='role'){list(b.data.roles,20).forEach(id);if(!(await u.principal(id(b.key))))fail('NOT_FOUND');}
  if(b.kind==='consent'){if(!['GRANTED','WITHDRAWN'].includes(b.data.state)||b.key!==b.data.subject+':'+b.data.purpose)fail('INVALID_ARGUMENT');}
  if(b.kind==='qualification'){if(!Number.isFinite(Date.parse(b.data.expires))||b.key!==b.data.principal+':'+b.data.qualification)fail('INVALID_ARGUMENT');}
  if(b.kind==='relationship'&&b.key!==b.data.principal+':'+b.data.party)fail('INVALID_ARGUMENT');
  // Segregation of duties: a registrar never records its own roles, qualifications or relationships (ENT-702 F-07).
  if((b.kind==='role'?b.key:b.data.principal)===c.subject)fail('PERMISSION_DENIED');
  await r.query('INSERT INTO enterprise_lifecycle_registry VALUES($1,$2,$3,$4,$5) ON CONFLICT(tenant,kind,key) DO UPDATE SET data=EXCLUDED.data,action_id=EXCLUDED.action_id',[c.tenant,b.kind,b.key,JSON.stringify(b.data),actionId]);
  return {kind:b.kind,key:b.key,state:'RECORDED'};
 }
 if(op==='lifecycleInbox'){
  // Cross-department inbox (ENT-601). Only cases inside the caller's scopes and
  // classification are considered; counts are computed from the visible rows only.
  exact(b,['department'],[]);if(b.department!==undefined)text(b.department,80);
  const own=await roles(r,c),rows=await r.query('SELECT l.*,o.enterprise_scope FROM enterprise_lifecycle l JOIN objects o ON o.id=l.id WHERE l.tenant=$1 ORDER BY l.id',[c.tenant]);
  const actionable=[],mine=[],returned=[];
  for(const x of rows){
   if(!c.scopes.some(s=>digest(s)===digest(x.enterprise_scope))||!visible(c,x.enterprise_scope.classification))continue;
   const d=lifecycleVersions.get(x.definition+'@'+x.version);if(!d||x.data.definitionDigest&&x.data.definitionDigest!==d.digest||b.department&&d.department!==b.department||walled(c,d,x))continue;
   const stage=d.stages[x.data.stageIndex],redact=await hidden(r,c,d,x)||control(d,'purpose').length>0;
   const item={id:x.id,definition:d.id,issueId:d.issueId,department:d.department,title:redact?null:x.data.title,status:x.data.status,stage:stage?.label??null,revision:x.revision};
   const creator=same(x.data.creator,c),last=x.data.history.at(-1)?.event;
   if(creator)mine.push(item);
   if(x.data.status!=='ACTIVE'||!stage)continue;
   if(last==='RETURNED'&&(creator||stage.roles?.some(role=>own.includes(role))))returned.push(item);
   const holder=stage.kind==='start'?creator:stage.roles?.length?stage.roles.some(role=>own.includes(role)):true;
   const voted=stage.kind==='approval'&&x.data.approvals.some(v=>v.stage===stage.id&&same(v,c)&&v.binding===binding(x.data));
   if(holder&&!voted&&!(stage.kind==='approval'&&creator))actionable.push(item);
  }
  return {actionable,mine,returned,counts:{actionable:actionable.length,mine:mine.length,returned:returned.length}};
 }
 if(op==='lifecycleList'||op==='lifecycleReport'){
  exact(b,op==='lifecycleList'?['definition','purpose']:['definition','groupBy','purpose'],op==='lifecycleList'?['definition']:['definition','groupBy']);const d=lifecycleDefinition(b.definition);
  purposeCheck(d,b.purpose);
  const rows=await r.query('SELECT l.*,o.enterprise_scope,o.revision AS object_revision,o.tenant AS object_tenant,o.store FROM enterprise_lifecycle l JOIN objects o ON o.id=l.id WHERE l.tenant=$1 AND l.definition=$2 ORDER BY l.id',[c.tenant,d.id]);
  const items=[];
  // Cases of every loaded version are listed, each judged by its own version.
  const versionOf=x=>lifecycleVersions.get(x.definition+'@'+x.version);
  for(const x of rows){const o={tenant:x.object_tenant,store:x.store,enterprise_scope:x.enterprise_scope},dx=versionOf(x);if(!dx||!c.scopes.some(s=>digest(s)===digest(o.enterprise_scope))||!visible(c,o.enterprise_scope.classification)||walled(c,dx,x))continue;items.push(x);}
  if(op==='lifecycleList'){const out=[];for(const x of items){const dx=versionOf(x),redact=await hidden(r,c,dx,x);out.push({id:x.id,title:redact?null:x.data.title,status:x.data.status,stage:dx.stages[x.data.stageIndex]?.label??null,revision:x.revision,version:x.version,embargoed:redact});}return {items:out};}
  if(!d.attributes[b.groupBy])fail('INVALID_ARGUMENT');
  const k=control(d,'minimumGroup')[0]?.k??1,groups=new Map();
  for(const x of items){if(await hidden(r,c,versionOf(x),x))continue;const key=String(x.data.attributes[b.groupBy]??'');groups.set(key,(groups.get(key)??0)+1);}
  // Small groups are suppressed, never reported as exact counts or subtracted totals.
  const shown=[...groups].filter(([,n])=>n>=k).map(([value,count])=>({value,count}));
  return {groupBy:b.groupBy,minimumGroup:k,groups:shown,suppressedGroups:[...groups].filter(([,n])=>n<k).length};
 }
 if(op==='lifecycleCreate'){
  exact(b,['id','definition','scope','title','content','attributes','purpose','handoff'],['id','definition','scope','title','content']);id(b.id);scope(b.scope);
  const d=lifecycleDefinition(b.definition);if(b.scope.classification!==d.governance.classification)fail('INVALID_ARGUMENT');
  const candidate={tenant:c.tenant,store:null,enterprise_scope:b.scope};authorize(c,candidate);if(!visible(c,b.scope.classification))fail('PERMISSION_DENIED');
  await requireRole(r,c,d.stages[0].roles);
  const next={title:text(b.title,200),content:text(b.content,20000),attributes:attributes(d,b.attributes??{})};
  if(await r.object(b.id))fail('CONFLICT');
  await enforce(k,r,c,d,null,'create',{stage:d.stages[0],next,b});
  const handoff=b.handoff===undefined?null:await bindHandoff(k,r,c,b);
  const data={status:'ACTIVE',stageIndex:1,definitionDigest:d.digest,...next,...(internal.provenance?{provenance:internal.provenance}:{}),...(handoff?{handoff}:{}),creator:who(c),completed:[{stage:d.stages[0].id,...who(c),at:new Date(k.clock()).toISOString(),note:'起案',evidence:[]}],approvals:[],approvedBinding:{},history:[]};
  const key=businessKey(d,next.attributes);
  if(key&&await r.one('SELECT 1 FROM enterprise_lifecycle WHERE tenant=$1 AND definition=$2 AND business_key=$3',[c.tenant,d.id,key]))fail('CONFLICT',{control:'unique'});
  const o=await r.create(c,{id:b.id,type:'LifecycleCase',scope:b.scope,fields:{definition:d.id,status:'ACTIVE',stage:1}},actionId);
  data.history.push({at:new Date(k.clock()).toISOString(),actor:c.actor,subject:c.subject,event:'CREATED',stage:d.stages[0].id});
  if(handoff)data.history.push({at:new Date(k.clock()).toISOString(),actor:c.actor,subject:c.subject,event:'HANDOFF_BOUND',stage:d.stages[0].id,journey:handoff.journey,sequence:handoff.sequence});
  try{await r.query('INSERT INTO enterprise_lifecycle(tenant,id,definition,version,revision,data,business_key,active,action_id) VALUES($1,$2,$3,$4,1,$5,$6,true,$7)',[c.tenant,b.id,d.id,d.version,JSON.stringify(data),key,actionId]);}
  catch(error){if(error.code==='23505')fail('CONFLICT',{control:error.constraint==='enterprise_lifecycle_handoff'?'handoff':'unique'});throw error;}
  k.journal.append({operationKind:'lifecycle-version',tenant:c.tenant,id:b.id,revision:1,digest:digest(data),actionId});
  const x=await r.one('SELECT * FROM enterprise_lifecycle WHERE tenant=$1 AND id=$2',[c.tenant,b.id]);
  return {...await view(r,c,d,x,o),state:'ACTIVE'};
 }
 const {o,x,d}=await load(k,r,c,b?.id);
 if(op==='lifecycleRead'){exact(b,['id','purpose'],['id']);purposeCheck(d,b.purpose);return view(r,c,d,x,o);}
 if(op==='lifecycleAudit'){
  // Auditors (ENT-701) see who did what, under which approval and with which external
  // effects, checked against the hash-chained audit log. Case content is never returned.
  exact(b,['id']);
  const rows=await r.query('SELECT sequence,previous_hash,hash,record FROM audit ORDER BY sequence');let previous='GENESIS';
  for(const row of rows){if(row.previous_hash!==previous||row.hash!==digest({previous,record:row.record}))fail('INCONSISTENT_STATE');previous=row.hash;}
  const v=await view(r,c,d,x,o);
  const events=rows.filter(row=>row.record.kind==='EnterpriseCommand'&&row.record.objectId===x.id).map(row=>({sequence:Number(row.sequence),operation:row.record.operation,actor:row.record.actor,subject:row.record.subject,delegationId:row.record.delegationId??null,actionId:row.record.actionId,operationId:row.record.operationId,inputDigest:row.record.inputDigest,resultDigest:row.record.resultDigest}));
  return {id:x.id,definition:d.id,version:x.version,revision:x.revision,status:x.data.status,stage:v.stage,chain:{verified:true,records:rows.length,head:previous},
   contentDigest:digest({title:x.data.title,content:x.data.content,attributes:x.data.attributes}),approvals:v.approvals,completed:x.data.completed.map(y=>({stage:y.stage,actor:y.actor,at:y.at,evidence:(y.evidence??[]).length})),
   effects:v.effects,handoff:v.handoff,history:x.data.history.map(({at,actor,subject,event,stage})=>({at,actor,subject,event,stage})),events};
 }
 if(op==='lifecycleAccess'){
  exact(b,['id','subject']);id(b.subject);const g=control(d,'grantWhileActive')[0];if(!g)fail('UNSUPPORTED_CAPABILITY');
  const granted=(x.data.attributes[g.attribute]??[]).includes(b.subject)&&!!completedBy(x.data,g.from)&&!(g.until&&completedBy(x.data,g.until));
  return {id:x.id,subject:b.subject,allowed:granted&&x.data.status==='ACTIVE',status:x.data.status};
 }
 // Every write: current revision, active case, current stage only (no skipping).
 if(x.data.status!=='ACTIVE')fail('INVALID_STATE',{control:'terminal'});
 if(b.revision!==x.revision)fail('CONFLICT');
 const stage=d.stages[x.data.stageIndex];
 if(op==='lifecycleCancel'){
  exact(b,['id','revision','reason','purpose'],['id','revision','reason']);text(b.reason);
  if(!same(x.data.creator,c))await requireRole(r,c,['owner']);
  const pending=await r.one("SELECT 1 FROM enterprise_lifecycle_effects WHERE tenant=$1 AND id=$2 AND state IN ('READY','UNKNOWN')",[c.tenant,x.id]);if(pending)fail('INVALID_STATE');
  x.data.status='CANCELLED';await save(k,r,u,c,x,o,actionId,{event:'CANCELLED',reason:b.reason});return {...await view(r,c,d,x,await r.object(x.id)),state:'CANCELLED'};
 }
 if(op==='lifecycleApprove'){
  exact(b,['id','revision','stage','decision','reason','purpose'],['id','revision','stage','decision']);
  if(stage.kind!=='approval'||b.stage!==stage.id)fail('INVALID_STATE');if(!['APPROVE','RETURN'].includes(b.decision))fail('INVALID_ARGUMENT');if(b.reason!==undefined)text(b.reason);
  await requireRole(r,c,stage.roles);
  if(same(x.data.creator,c)||x.data.approvals.some(v=>v.stage===stage.id&&same(v,c)&&v.binding===binding(x.data)))fail('PERMISSION_DENIED');
  await enforce(k,r,c,d,x,'approve',{stage,b});
  const current=binding(x.data),voterRoles=(await roles(r,c)).filter(role=>stage.roles.includes(role));
  x.data.approvals.push({stage:stage.id,...who(c),roles:voterRoles,decision:b.decision,binding:current,at:new Date(k.clock()).toISOString()});
  if(b.decision==='RETURN'){
   x.data.approvals=x.data.approvals.filter(v=>v.stage!==stage.id);delete x.data.approvedBinding[stage.id];
   // Return to the previous working stage; an external effect that was already sent is never redone.
   let back=x.data.stageIndex-1;while(back>0&&d.stages[back].kind==='effect')back--;
   x.data.stageIndex=Math.max(0,back);const backId=d.stages[x.data.stageIndex].id;x.data.completed=x.data.completed.filter(y=>y.stage!==backId);
  }else if(approvedEnough(stage,x.data.approvals.filter(v=>v.stage===stage.id&&v.decision==='APPROVE'&&v.binding===current))){
   x.data.approvedBinding[stage.id]=current;x.data.completed.push({stage:stage.id,...who(c),at:new Date(k.clock()).toISOString(),note:'承認',evidence:[]});nextStage(d,x);
  }
  if(x.data.stageIndex>=d.stages.length)x.data.status='COMPLETED';
  await save(k,r,u,c,x,o,actionId,{event:b.decision==='RETURN'?'RETURNED':'APPROVED',stage:stage.id});return {...await view(r,c,d,x,await r.object(x.id)),state:x.data.status};
 }
 if(op!=='lifecycleAdvance')fail('UNSUPPORTED_CAPABILITY');
 exact(b,['id','revision','stage','note','evidence','title','content','attributes','purpose'],['id','revision','stage','note']);text(b.note,2000);
 if(b.stage!==stage.id||!['start','task','effect'].includes(stage.kind))fail('INVALID_STATE');
 if(stage.kind==='start'){if(!same(x.data.creator,c))fail('PERMISSION_DENIED');}else await requireRole(r,c,stage.roles);
 const items=evidence(b.evidence);
 const editing=b.title!==undefined||b.content!==undefined||b.attributes!==undefined;
 if(editing&&!(stage.edit||stage.kind==='start'))fail('PERMISSION_DENIED');
 const next={title:b.title===undefined?x.data.title:text(b.title,200),content:b.content===undefined?x.data.content:text(b.content,20000),attributes:b.attributes===undefined?x.data.attributes:attributes(d,{...x.data.attributes,...b.attributes})};
 if(editing)await enforce(k,r,c,d,x,'edit',{stage,next,b});
 // With an edit, the stage must also pass on the stored values: changing a value in the same command cannot clear a control.
 if(editing)await enforce(k,r,c,d,x,'advance',{stage,next:{title:x.data.title,content:x.data.content,attributes:x.data.attributes},b});
 await enforce(k,r,c,d,{...x,data:{...x.data,...next}},'advance',{stage,next,b});
 const keyChanged=editing&&businessKey(d,next.attributes);
 if(editing){x.data.title=next.title;x.data.content=next.content;x.data.attributes=next.attributes;if(next.verificationRequired)x.data.verificationRequired={...x.data.verificationRequired,...next.verificationRequired};
  if(keyChanged&&keyChanged!==x.business_key){if(await r.one('SELECT 1 FROM enterprise_lifecycle WHERE tenant=$1 AND definition=$2 AND business_key=$3 AND id<>$4',[c.tenant,d.id,keyChanged,x.id]))fail('CONFLICT',{control:'unique'});x.business_key=keyChanged;}}
 if(control(d,'verifiedChange').some(v=>v.verify===stage.id)&&x.data.verificationRequired?.[stage.id]){
  if(x.data.completed.some(y=>same(y,c))||same(x.data.creator,c))fail('PERMISSION_DENIED',{control:'verifiedChange'});delete x.data.verificationRequired[stage.id];
 }
 if(stage.kind==='effect'){
  const existing=await r.one('SELECT state FROM enterprise_lifecycle_effects WHERE tenant=$1 AND id=$2 AND stage=$3',[c.tenant,x.id,stage.id]);if(existing)fail('CONFLICT');
  const operationId=await createEffect(k,r,u,c,d,x,o,stage,actionId);
  await save(k,r,u,c,x,o,actionId,{event:'EFFECT_REQUESTED',stage:stage.id,operationId,note:b.note});
  return {...await view(r,c,d,x,await r.object(x.id)),state:'EFFECT_READY'};
 }
 x.data.completed.push({stage:stage.id,...who(c),at:new Date(k.clock()).toISOString(),note:b.note,evidence:items});nextStage(d,x);
 if(x.data.stageIndex>=d.stages.length)x.data.status='COMPLETED';
 await save(k,r,u,c,x,o,actionId,{event:'ADVANCED',stage:stage.id});return {...await view(r,c,d,x,await r.object(x.id)),state:x.data.status};
}
// Next stage; effects that were already accepted before a return are not sent again.
export function nextStage(d,x){x.data.stageIndex++;while(x.data.stageIndex<d.stages.length&&d.stages[x.data.stageIndex].kind==='effect'&&completedBy(x.data,d.stages[x.data.stageIndex].id))x.data.stageIndex++;}
function approvedEnough(stage,approvals){
 if(approvals.length<stage.quorum)return false;
 return !stage.distinctRoles||stage.roles.every(role=>approvals.some(v=>v.roles?.includes(role)));
}
function purposeCheck(d,value){const p=control(d,'purpose')[0];if(p&&!p.allowed.includes(value))fail('PERMISSION_DENIED',{control:'purpose'});}

// Idempotent replays must still be visible to the current caller.
export async function lifecycleReplay(k,r,c,op,b){
 if(lifecycleCaseOps.has(op)){const o=await r.object(b.id);authorize(c,o);if(o.type!=='LifecycleCase'||!visible(c,o.enterprise_scope.classification))fail('NOT_FOUND');}
}

// Loaded last: validation uses helpers declared above.
const loaded=loadDefinitions();
export const lifecycleDefinitions=loaded.current;
const lifecycleVersions=loaded.versions;

// Company-specific legal/regulatory settings are templates until a named confirmer
// confirms them (ENT-704); the status is shown with each definition, never a guarantee.
const policyFile=process.env.ENTERPRISE_COMPANY_POLICY?pathToFileURL(process.env.ENTERPRISE_COMPANY_POLICY):new URL('../../config/enterprise/company-policy.json',import.meta.url);
const policies=fs.existsSync(policyFile)?new Map(JSON.parse(fs.readFileSync(policyFile,'utf8')).policies.map(e=>[e.definition,e])):new Map();
function companyPolicy(d){const e=policies.get(d.id);if(!e)return {status:'MISSING',legalGuarantee:false,rules:[]};return {status:e.status,legalGuarantee:false,rules:e.rules.map(r=>({kind:r.kind,confirmer:r.confirmer})),...(e.status==='CONFIRMED'?{confirmedBy:e.confirmedBy,confirmedAt:e.confirmedAt}:{})};}
