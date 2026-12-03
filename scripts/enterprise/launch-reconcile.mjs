// Observation only: reconciliation never submits a task, changes central state,
// or grants permission to resubmit an uncertain POST.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {hash,confined} from './evidence.mjs';
import {readRetainedFile} from './retained-file.mjs';
import {readLaunchResponse} from './launch-response.mjs';

export function localUiOrigin(value){
 const url=new URL(value);
 assert(['http:','https:'].includes(url.protocol)&&['127.0.0.1','localhost','[::1]'].includes(url.hostname),'official local UI origin required');
 assert(!url.username&&!url.password&&url.pathname==='/'&&!url.search&&!url.hash,'exact UI origin required');
 return url;
}
export function launchIntent(project,preparedManifestSha256,origin){
 const nonce=randomUUID();
 return {schemaVersion:3,purpose:'FRESH_LAUNCH_INTENT',status:'REQUEST_INTENT_RECONCILE_IF_INTERRUPTED',
  project,preparedManifestSha256,origin:localUiOrigin(origin).origin,nonce,workflow:'enterprise-lifecycle',worktree:false,autoPr:false,draftPr:false,
  prompt:`Fresh enterprise launch ${nonce}. Read ENTERPRISE_MISSION_ORDER.md. Execute the independently reviewed fresh regular lifecycle and its full 231-issue plan. No engineering approval is enterprise approval. Respect capacity and step reservations.`};
}
function validateIntent(intent){
 assert([2,3].includes(intent.schemaVersion),'launch intent schema');assert.equal(intent.purpose,'FRESH_LAUNCH_INTENT');
 assert.equal(intent.workflow,'enterprise-lifecycle');
 assert.equal(localUiOrigin(intent.origin).origin,intent.origin);
 assert.match(intent.nonce,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
 assert.match(intent.preparedManifestSha256,/^[a-f0-9]{64}$/);
 assert(intent.prompt.startsWith(`Fresh enterprise launch ${intent.nonce}. `),'launch nonce missing from exact prompt');
 for(const key of ['worktree','autoPr','draftPr'])assert.equal(intent[key],false);
}
export const launchRegistrationPath='evidence/fresh-launch-registration.json';
export function launchRegistration(intentRaw,project){
 const intent=JSON.parse(intentRaw);validateIntent(intent);
 assert.equal(project.id,hash(intent.project),'registration location differs');
 assert.equal(project.locationId,project.id,'registration location alias differs');
 assert.equal(project.projectDirectory,intent.project,'registration directory differs');
 assert.equal(project.canonicalDirectory,intent.project,'registration canonical directory differs');
 assert.equal(project.available,true,'registration unavailable');
 assert.match(project.stateId??'',/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,'registration state identity');
 for(const key of ['dev','ino'])assert(Number.isSafeInteger(project.fingerprint?.[key])&&project.fingerprint[key]>=0,'registration fingerprint');
 const bound=Object.fromEntries(['id','locationId','stateId','projectDirectory','canonicalDirectory','available','fingerprint'].map(key=>[key,project[key]]));
 return {schemaVersion:1,purpose:'FRESH_LAUNCH_REGISTRATION_NOT_APPROVAL',intentSha256:hash(intentRaw),project:bound};
}
export function readLaunchRegistration(root,intentRaw){
 const path=confined(root,launchRegistrationPath);
 try{fs.lstatSync(path);}catch(e){if(e.code==='ENOENT')return null;throw e;}
 const raw=readRetainedFile(path,{maxBytes:64*1024,exact:false,label:'launch registration'}),record=JSON.parse(raw);
 assert.deepEqual(record,launchRegistration(intentRaw,record.project),'launch registration binding changed');
 return raw;
}
export function matchLaunchObservation(intent,state){
 validateIntent(intent);assert.equal(state.schemaVersion,1);assert.equal(state.purpose,'FRESH_LAUNCH_STATE_READ_ONLY');
 assert.equal(state.project.projectDirectory,intent.project,'reconciliation project changed');
 assert(Array.isArray(state.tasks));assert(state.tasks.length<=1,'conflicting tasks in fresh registration');
 const task=state.tasks[0];
 if(!task)return {status:'REGISTERED_WITHOUT_TASK_RECONCILIATION_REQUIRED',authority:'NONE',resubmitAllowed:false,project:state.project};
 for(const key of ['workflow','worktree','autoPr','draftPr'])assert.equal(task[key],intent[key],'conflicting launch '+key);
 assert.equal(task.task,intent.prompt,'conflicting launch prompt/nonce');assert.equal(typeof task.taskId,'string');assert(task.taskId.length);
 // Both initial publication and later CLI reconciliation consume the central
 // task contract, not the UI's derived display statuses. Neither may report
 // malformed observations as a confirmed task after a lost response.
 assert(['pending','starting','running','completed','failed'].includes(task.status),'invalid observed task status');
 assert(Array.isArray(task.runIds)&&task.runIds.every(id=>typeof id==='string'&&id.length>0)&&
  new Set(task.runIds).size===task.runIds.length,'invalid observed run IDs');
 return {status:'LAUNCH_OBSERVED_NOT_ACCEPTANCE',authority:'NONE',resubmitAllowed:false,project:state.project,
  taskId:task.taskId,observedTaskStatus:task.status,runIds:task.runIds};
}
export async function reconcileFreshLaunch(root,origin){
 root=fs.realpathSync(root);const url=localUiOrigin(origin);
 const identity=fs.statSync(root);
 const readIntent=()=>readRetainedFile(confined(root,'evidence/fresh-launch-intent.json'),{maxBytes:64*1024,exact:false,label:'launch intent'});
 const readPrepared=()=>readRetainedFile(confined(root,'evidence/fresh-release/prepared.json'),{maxBytes:16*1024**2,exact:false,label:'prepared manifest'});
 const raw=readIntent(),intent=JSON.parse(raw);validateIntent(intent);
 const registrationRaw=readLaunchRegistration(root,raw),registration=registrationRaw&&JSON.parse(registrationRaw).project;
 assert.equal(intent.project,root);
 assert.equal(url.origin,intent.origin,'launch UI origin changed');
 const check=()=>{
  assert.equal(fs.realpathSync(root),root,'project directory changed during reconciliation');
  const stat=fs.statSync(root);
  assert(stat.dev===identity.dev&&stat.ino===identity.ino,'project directory changed during reconciliation');
  assert.deepEqual(readIntent(),raw,'launch intent changed during reconciliation');
  assert.deepEqual(readLaunchRegistration(root,raw),registrationRaw,'launch registration changed during reconciliation');
  assert.equal(hash(readPrepared()),intent.preparedManifestSha256,'prepared manifest changed during reconciliation');
 };
 check();
 const get=async path=>{
  check();
  const response=await fetch(new URL(path,url),{redirect:'error',headers:{origin:url.origin},signal:AbortSignal.timeout(10000)});
  const value=await readLaunchResponse(response);check();return value;
 };
 const discover=async()=>{
  const discovered=await get('/api/projects');
  assert(Array.isArray(discovered.projects)&&Array.isArray(discovered.warnings),'invalid registration discovery');
  assert.deepEqual(discovered.warnings,[],'ambiguous registration discovery');
  const projects=discovered.projects.filter(p=>{
   assert(p&&typeof p.projectDirectory==='string'&&p.projectDirectory,'invalid registration project');
   return p.projectDirectory===root||p.canonicalDirectory===root||p.id===hash(root)
    ||(p.fingerprint?.dev===identity.dev&&p.fingerprint?.ino===identity.ino);
  });
  assert(projects.length<=1,'ambiguous official registration');
  if(!projects.length)return null;
  const project=projects[0];assert.equal(project.available,true,'registration unavailable');
  assert.equal(project.id,hash(root),'registration location differs');
  assert.equal(project.locationId,project.id,'registration location alias differs');
  assert.equal(project.projectDirectory,root,'registration directory differs');
  assert.equal(project.canonicalDirectory,root,'registration canonical directory differs');
  assert.match(project.stateId??'',/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,'registration state identity');
  assert.deepEqual(project.fingerprint,{dev:identity.dev,ino:identity.ino},'registration fingerprint differs');
  return project;
 };
 const project=await discover();
 if(!project)return {status:'REGISTRATION_NOT_OBSERVED_RECONCILIATION_REQUIRED',authority:'NONE',resubmitAllowed:false};
 if(registration)assert.deepEqual(launchRegistration(raw,project).project,registration,'persisted registration differs');
 else if(intent.schemaVersion===3)return {status:'REGISTRATION_OBSERVED_UNBOUND_RECONCILIATION_REQUIRED',authority:'NONE',resubmitAllowed:false,project};
 const state=await get('/api/fresh-launch-state?project='+encodeURIComponent(project.id));
 for(const key of ['id','stateId','locationId','projectDirectory'])assert.equal(state.project?.[key],project[key],'registration changed during reconciliation');
 const result=matchLaunchObservation(intent,state),after=await discover();
 assert(after,'registration disappeared during reconciliation');
 for(const key of ['id','stateId','locationId','projectDirectory','canonicalDirectory','fingerprint'])assert.deepEqual(after[key],project[key],'registration changed during reconciliation');
 check();
 return result;
}
