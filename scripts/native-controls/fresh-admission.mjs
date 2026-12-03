import {verifyFreshAdmissionAuthority as verifyAuthority} from "./native-fresh-admission-authority.mjs";
// Installed in the next engine, never loaded into an already running worker.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,dirname} from 'node:path';
import {createHash,randomUUID,randomBytes} from 'node:crypto';
import {AsyncLocalStorage} from 'node:async_hooks';
import {withFreshRegistryLock,CentralTaskRepository} from '../../infra/task/centralStateRepository.js';
import {registerProject,readProjectRegistry} from '../../infra/config/global/projectRegistry.js';
import {spawnReservedDecision} from './launcher.js';
import {spawn} from 'node:child_process';
const scope=new AsyncLocalStorage(),hash=b=>createHash('sha256').update(b).digest('hex');
const present=p=>{try{fs.lstatSync(p);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}};
function regular(p,limit=16*1024**2){
 const s=fs.lstatSync(p);assert(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size<=limit,'invalid admission file');
 assert.equal(fs.realpathSync(p),p,'admission file alias');
 return fs.readFileSync(p);
}
function paths(global,project){const id=hash(project),directory=join(global,'fresh-project-admissions',id);return {id,directory,intent:join(directory,'intent.json')};}
function readIntent(global,project){const p=paths(global,project);return present(p.intent)?JSON.parse(regular(p.intent)):null;}
function publish(path,value){
 const raw=Buffer.from(JSON.stringify(value)+'\n');fs.mkdirSync(dirname(path),{recursive:true,mode:0o700});
 assert.equal(fs.realpathSync(dirname(path)),dirname(path),'admission directory alias');
 const temp=path+'.'+randomUUID()+'.tmp',fd=fs.openSync(temp,'wx',0o600);
 try{fs.writeFileSync(fd,raw);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 fs.linkSync(temp,path);const dir=fs.openSync(dirname(path),'r');try{fs.fsyncSync(dir);fs.unlinkSync(temp);fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
}
export function freshReservedIdentity(){return scope.getStore()?.kind==='fresh'?scope.getStore().intent.reserved:undefined;}
export function assertNoFreshAdmission(global,project){assert(!readIntent(fs.realpathSync(global),fs.realpathSync(project)),'FRESH_ADMISSION_OWNS_PROJECT');}
export async function withRegistrationAdmission(global,project,action){
 project=fs.realpathSync(project);global=fs.realpathSync(global);const key=global+'\0'+project;
 if(scope.getStore()?.key===key)return action();
 return withFreshRegistryLock(global,hash(project),async()=>{
  assert(!readIntent(global,project),'FRESH_ADMISSION_OWNS_PROJECT');
  return scope.run({key,kind:'ordinary'},action);
 });
}
export function assertFreshTaskWrite(global,project,tasks){
 const intent=readIntent(global,project);if(!intent)return;
 assert(tasks.length===1&&tasks[0].taskId===intent.reserved.taskId,'FRESH_ADMISSION_REFUSES_OTHER_TASK');
 const task=tasks[0];assert.deepEqual(task.runIds,[intent.reserved.runId],'FRESH_ADMISSION_REFUSES_OTHER_RUN');
 assert(!['pending'].includes(task.status),'FRESH_ADMISSION_REFUSES_REQUEUE');
 assert.equal(task.workflow,'enterprise-lifecycle');assert.equal(task.task,intent.request.prompt);
 assert.equal(task.worktree,false);assert(task.autoPr!==true&&task.draftPr!==true);
}
function validateRequest(body){
 assert.deepEqual(Object.keys(body).sort(),['intent','schemaVersion']);assert.equal(body.schemaVersion,1);
 const r=body.intent;assert.equal(r.schemaVersion,3);assert.equal(r.purpose,'FRESH_LAUNCH_INTENT');
 assert.match(r.nonce,/^[a-f0-9-]{36}$/);assert.match(r.preparedManifestSha256,/^[a-f0-9]{64}$/);
 assert.equal(r.workflow,'enterprise-lifecycle');assert.equal(r.worktree,false);assert.equal(r.autoPr,false);assert.equal(r.draftPr,false);
 assert(typeof r.prompt==='string'&&r.prompt.startsWith('Fresh enterprise launch '+r.nonce+'. ')&&r.prompt.length<=65536);
 const project=fs.realpathSync(r.project);assert.equal(project,r.project);return project;
}
function publicIntent(intent,extra={}){
 return {schemaVersion:1,purpose:'FRESH_ADMISSION_NOT_ACCEPTANCE',admissionId:intent.requestSha256,
  nonce:intent.request.nonce,project:intent.project,reserved:{stateId:intent.reserved.stateId,taskId:intent.reserved.taskId,runId:intent.reserved.runId,executionId:intent.reserved.executionId},...extra};
}
export function readFreshAdmission(global,project,nonce){
 project=fs.realpathSync(project);global=fs.realpathSync(global);
 const intent=readIntent(global,project);
 assert(intent,'ADMISSION_NOT_OBSERVED');assert.equal(intent.request.nonce,nonce,'ADMISSION_CONFLICT');
 const stat=fs.statSync(project);assert.deepEqual(intent.fingerprint,{dev:stat.dev,ino:stat.ino},'ADMISSION_DIRECTORY_CHANGED');
 const p=paths(global,project),result=join(p.directory,'result.json');
 if(present(result))return publicIntent(intent,JSON.parse(regular(result)));
 return publicIntent(intent,{status:present(join(p.directory,'spawn.json'))?'SPAWN_OUTCOME_UNKNOWN_RECONCILE':'ADMISSION_PENDING_SAME_INTENT',resubmitAllowed:false});
}
export async function launchFreshProject(global,body){
 const project=validateRequest(body);global=fs.realpathSync(global);const p=paths(global,project),request=body.intent,requestSha256=hash(JSON.stringify(request));
 // Refuse ordinary existing projects before opening recovery-mutating state.
 const existing=readIntent(global,project);
 if(!existing){const registry=await readProjectRegistry(global);assert.deepEqual(registry.warnings,[]);assert(!registry.projects.some(r=>r.canonicalDirectory===project),'ALREADY_REGISTERED');await verifyAuthority(project,request);}
 return withFreshRegistryLock(global,p.id,async()=>{
  let intent=readIntent(global,project);const st=fs.statSync(project),fingerprint={dev:st.dev,ino:st.ino};
  if(intent){assert.equal(intent.requestSha256,requestSha256,'ADMISSION_CONFLICT');assert.deepEqual(intent.fingerprint,fingerprint,'ADMISSION_DIRECTORY_CHANGED');}
  else{
   const registry=await readProjectRegistry(global);assert.deepEqual(registry.warnings,[]);assert(!registry.projects.some(r=>r.canonicalDirectory===project),'ALREADY_REGISTERED');
   const authority=await verifyAuthority(project,request);
   const reserved={stateId:randomUUID(),taskId:randomUUID(),executionId:randomUUID(),runId:new Date().toISOString().replace(/[-:T]/g,'').slice(0,14)+'-'+randomBytes(4).toString('hex'),ownerToken:randomBytes(32).toString('hex')};
   intent={schemaVersion:1,project,fingerprint,request,requestSha256,authority,reserved};publish(p.intent,intent);
  }
  return scope.run({key:global+'\0'+project,kind:'fresh',intent},async()=>{
   const spawnPath=join(p.directory,'spawn.json'),resultPath=join(p.directory,'result.json');
   if(present(resultPath))return publicIntent(intent,JSON.parse(regular(resultPath)));
   if(present(spawnPath))return publicIntent(intent,{status:'SPAWN_OUTCOME_UNKNOWN_RECONCILE',resubmitAllowed:false});
   await verifyAuthority(project,request);
   const registered=await registerProject({globalConfigDirectory:global,projectDirectory:project,command:'fresh-project-launch'});
   assert.equal(registered.stateId,intent.reserved.stateId,'foreign registration');assert.deepEqual(registered.fingerprint,intent.fingerprint);
   const repository=await CentralTaskRepository.open({globalConfigDirectory:global,stateId:registered.stateId,locationId:registered.locationId,canonicalDirectory:project,displayName:registered.displayName,fingerprint:registered.fingerprint});
   const tasks=await repository.readTasks();let decision;
   if(tasks.length){assertFreshTaskWrite(global,project,tasks);assert.equal(tasks[0].status,'starting');assert.equal(tasks[0].activeExecution.pid,0);decision={task:tasks[0],...intent.reserved};}
   else decision=await repository.enqueueAndClaim({task:request.prompt,workflow:request.workflow,worktree:false,autoPr:false,draftPr:false});
   assert.equal(decision.task.taskId,intent.reserved.taskId);assert.equal(decision.executionId,intent.reserved.executionId);
   // A crash after this durable boundary is deliberately UNKNOWN. Re-query
   // never spawns again, including the interval before the child adopts.
   publish(spawnPath,{requestSha256,taskId:decision.task.taskId,executionId:decision.executionId});
   const acknowledgement=await spawnReservedDecision({globalConfigDirectory:global,project:registered,repository,decision:{...decision,kind:'started'},spawnProcess:spawn});
   const result={status:'LAUNCHED_NOT_ACCEPTED',registered,acknowledgement};publish(resultPath,result);return publicIntent(intent,result);
  });
 });
}
