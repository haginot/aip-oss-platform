// Installed in the selected runtime; only the actual central worker binds this
// module. Children get a kernel policy, never its journal or owner capability.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {resolveRunPaths} from '../../core/execution/locations.js';
import {quotaHeadPath,verifyQuotaCapacity,quotaCopyTarget,readAnchoredQuotaAt,reserveAnchoredQuotaAt} from './quota-head.mjs';
import {createQuotaCopy} from './quota-copy.mjs';
import {createTerminalCopy} from './terminal-copy.mjs';
import {inspectHardDomain,quotaCommand,assertPrivateStdio} from './hard-quota.mjs';
import {createOwnerWritePort} from './owner-write.mjs';
import {createOwnerHistory} from './owner-history.mjs';
import {startQuotaStorage,publishQuotaFailure} from './quota-start.mjs';
import {createProviderQuota} from './provider-quota.mjs';
import {readSourceStorage} from './source-storage.mjs';
import {createQuotaObjectStore,assertSealedQuotaObjects} from './quota-object.mjs';
import {createPayloadObserver} from './payload-observation.mjs';
import {createPayloadArchive} from './payload-archive.mjs';
import {createGateOutput} from './gate-output.mjs';
import {createRuntimeRecordStore} from './runtime-record-quota.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex'),MiB=1024**2;
let owner;
const inside=(p,root)=>p===root||p.startsWith(root+'/');
const isSessionLog=n=>n.endsWith('.jsonl')&&!/-(prompts|provider-events|usage-events(?:\.phase)?|otel-session-shadow)\.jsonl$/.test(n);
function readProfile(path){
 const st=fs.lstatSync(path);assert(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size<=64*1024,'quota profile type/size');
 assert.equal(st.uid,process.getuid());assert.equal(st.mode&0o077,0,'quota profile must be owner-only');
 const raw=fs.readFileSync(path);return {raw,profile:JSON.parse(raw)};
}
export function bindOccurrenceQuota(repository,task,project,runtime){
 if(task.workflow!=='enterprise-lifecycle')return;
 const planPath=join(project,'work/enterprise/plan.json');
 if(!fs.existsSync(planPath)||JSON.parse(fs.readFileSync(planPath)).entryMode!=='fresh-project')return;
 assert(!owner,'quota execution already bound');
 const base=join(repository.globalConfigDirectory,'enterprise-quotas',hash(project));
 const path=join(base,'profile.json'),{raw,profile:p}=readProfile(path);
 assert.equal(p.schemaVersion,2);assert.equal(p.purpose,'CENTRAL_HARD_QUOTA_PROFILE');
 assert.equal(p.project,project);assert.equal(p.sourceSha256,hash(readSourceStorage(join(project,'evidence/fresh-release/source.json'))),'quota source binding');
 assert.equal(p.runtimeSha256,hash(JSON.stringify(runtime)),'quota executing runtime');
 assert.deepEqual(Object.keys(p.domains).sort(),['diagnostic','metadata','output','provider','scratch','source']);
 const maxima={diagnostic:32,metadata:512,output:128,provider:512,scratch:512,source:6144};
 const measured=Object.fromEntries(Object.entries(p.domains).map(([role,d])=>{
  assert(d.bytes<=maxima[role]*MiB,'quota class reservation too large');return [role,inspectHardDomain(d)];
 }));
 assert.equal(new Set(Object.values(measured).map(d=>d.device)).size,6,'each quota class needs an independent hard mount');
 assert(Object.values(p.domains).reduce((n,d)=>n+d.bytes,0)<=8*1024**3,'quota suballocations exceed regular reservation');
 const belongs=(path,role)=>{assert(inside(fs.realpathSync(path),measured[role].path),'quota '+role+' location');assert.equal(fs.statSync(path).dev,measured[role].device,'quota '+role+' device');};
 belongs(project,'source');belongs(repository.globalConfigDirectory,'metadata');belongs(process.env.HOME,'provider');belongs(process.env.TMPDIR,'scratch');
 belongs(join(project,'evidence/enterprise'),'output');
 for(const role of ['source','provider','scratch','output'])assert(!inside(measured.metadata.path,measured[role].path),'child write domain exposes owner authority');
 const binding={stateId:repository.state.stateId,taskId:task.taskId,generation:task.generation,executionId:task.activeExecution.executionId,runSlug:task.activeExecution.runId,
  profileSha256:hash(raw),sourceSha256:p.sourceSha256,runtimeSha256:p.runtimeSha256};
 const journal=join(base,'claims'),head=join(base,'head'),external=quotaHeadPath(project,p.capacity);
 const genesis={purpose:'EXTERNAL_QUOTA_GENESIS',project,profileSha256:hash(raw),capacity:p.capacity};
 const readBound=()=>{verifyQuotaCapacity(p.capacity,p.domains);return readAnchoredQuotaAt(external,genesis,journal,head,binding);};
 assert.equal(readBound().sequence,0,'existing quota execution requires a reviewed continuation');
 belongs(repository.paths.eventsDirectory,'metadata');
 const target=quotaCopyTarget(project,p.capacity);
 assert(target,'fresh execution requires an admitted archive reservation');
 assert(!Object.values(p.domains).some(d=>d.device===target.domain.device),'copy must use its separately reserved export mount');
 for(const role of ['source','provider','scratch','output'])assert(!inside(target.domain.path,p.domains[role].path),'copy archive exposed to child writes');
 const archiveCopy=createQuotaCopy({binding,sourceDirectory:repository.paths.eventsDirectory,target,read:readBound,
  reserve:claim=>{verifyQuotaCapacity(p.capacity,p.domains);return reserveAnchoredQuotaAt(external,genesis,journal,head,binding,claim);},
  verifyTarget:()=>assert.deepEqual(quotaCopyTarget(project,p.capacity),target,'copy reservation changed')});
 archiveCopy.verify();
 assert.deepEqual(readProfile(path).raw,raw,'quota profile changed during admission');
 assert.equal(readBound().sequence,0,'quota history changed during admission');
 owner={path,raw,p,binding,journal,head,external,genesis,archiveCopy,run:resolveRunPaths(repository.paths,task.activeExecution.runId),repository};
 owner.runtimeStore=createRuntimeRecordStore({binding,directory:repository.paths.eventsDirectory,project,
  globalDirectory:repository.globalConfigDirectory,read:readQuota,reserve});
 // Persistent class mounts are reserved once. They are not reset when a step
 // finishes. Rotation requires a new reviewed owner transition and readback.
 owner.failureReserve=startQuotaStorage({domains:p.domains,binding,reserve});
 owner.providerQuota=createProviderQuota({read:readQuota,reserve,context:()=>{
  const {start,phase}=current();return {iteration:start.iteration,phase};
 }});
 owner.writePort=createOwnerWritePort({domains:p.domains,publicRoots:[owner.run.runRootAbs,repository.paths.eventsDirectory],
  read:readQuota,reserve,occurrence:writeOccurrence,
  history:createOwnerHistory({directory:repository.paths.eventsDirectory,read:readQuota,reserve})});
 owner.objectStore=createQuotaObjectStore({read:readQuota,reserve,authorize:(path,raw)=>{
  assert(path.startsWith(repository.paths.eventsDirectory+'/')&&!path.slice(repository.paths.eventsDirectory.length+1).includes('/'),'quota immutable event path');
  belongs(repository.paths.eventsDirectory,'metadata');
  const context=writeOccurrence(path,raw);
  return {class:'provider',scope:'public',iteration:context.iteration,phase:context.phase,publicBudgetVersion:context.publicBudgetVersion};
 }});
 const payloadStore=createQuotaObjectStore({read:readQuota,reserve,authorize:path=>{
  assert.equal(join(repository.paths.eventsDirectory,path.split('/').at(-1)),path,'payload object path');
  assert.match(path.split('/').at(-1),/^payload-object-[a-f0-9]{64}-(raw|gzip)\.blob$/);
  belongs(repository.paths.eventsDirectory,'metadata');
  const iteration=current().start.iteration;
  return {class:'payload',iteration,parentId:'payload:'+iteration};
 }});
 const archive=createPayloadArchive({domain:p.domains.output,directory:repository.paths.eventsDirectory,
  has:path=>readQuota().claims.some(c=>c.object?.path===path),
  read:(path,c)=>payloadStore.read(path,c),publish:(path,raw)=>payloadStore.publish(path,raw)});
 owner.payloadObserver=createPayloadObserver({domain:p.domains.output,directory:repository.paths.eventsDirectory,archive,
  executionId:binding.executionId,context:()=>({iteration:current().start.iteration}),read:readQuota,reserve,
  publish:(path,raw)=>owner.objectStore.publish(path,raw)});
 owner.terminalCopy=createTerminalCopy({binding,
   publish:record=>quotaOwnerRecord(join(repository.paths.eventsDirectory,'quota-'+binding.executionId+'-terminal.json'),JSON.stringify(record)+'\n'),
   preservation:owner.archiveCopy});
 const evidence={schemaVersion:1,purpose:'ENGINE_HARD_QUOTA_BINDING',...binding,domains:p.domains};
 const file=join(repository.paths.eventsDirectory,'quota-'+binding.executionId+'.json');
 quotaOwnerRecord(file,JSON.stringify(evidence)+'\n');
}
function writeOccurrence(path,data){
 const budget={publicBudgetVersion:2};
 const logs=fs.existsSync(owner.run.logsAbs)?fs.readdirSync(owner.run.logsAbs).filter(isSessionLog):[];
 assert(logs.length<=1,'quota engine log');
 const log=logs.length?join(owner.run.logsAbs,logs[0]):undefined;
 const rows=log?fs.readFileSync(log,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[];
 const start=rows.filter(r=>r.type==='step_start').at(-1);
 // Only the unique engine log can introduce the next occurrence. Provider or
 // prompt logs with similar JSON must not obtain another phase's allowance.
 let record;
 if(path===log){try{record=JSON.parse(data);}catch{}}
 if(record?.type==='step_start'){
  assert(Number.isSafeInteger(record.iteration)&&record.iteration>0&&record.iteration<=236,'quota step budget');
  return {...budget,iteration:record.iteration,phase:0};
 }
 if(record?.type==='phase_start'){
  assert(start,'quota phase requires durable step');
  assert.equal(record.step,start.step,'quota phase step mismatch');
  assert.equal(record.iteration,start.iteration,'quota phase iteration mismatch');
  assert.deepEqual(record.stack,start.stack,'quota phase stack mismatch');
  assert.equal(record.workflow,start.workflow,'quota phase workflow mismatch');
  assert([1,2,3].includes(record.phase),'quota phase number');
  assert.equal(record.phaseName,['execute','report','judge'][record.phase-1],'quota phase name');
  const prefix=`${start.step}:${start.iteration}:${record.phase}:`;
  assert(typeof record.phaseExecutionId==='string'&&record.phaseExecutionId.startsWith(prefix),'quota phase execution identity');
  const sequence=record.phaseExecutionId.slice(prefix.length);
  assert(/^[1-9][0-9]*$/.test(sequence)&&Number.isSafeInteger(Number(sequence)),'quota phase execution sequence');
  // Charge the prospective start to its own finite phase. It is not current for
  // provider calls until the actual append completes and the owner is healthy.
  return {...budget,iteration:start.iteration,phase:record.phase};
 }
 if(!start)return {...budget,iteration:1,phase:0};
 const phase=rows.filter(r=>r.type==='phase_start'&&r.iteration===start.iteration&&r.step===start.step).at(-1)?.phase??0;
 return {...budget,iteration:start.iteration,phase};
}
export function quotaOwnerWrite(path,content,operation='replace'){
 if(owner?.writePort)owner.writePort.before(path,content,operation);
}
export function quotaOwnerPerform(path,content,operation,action){
 return owner?.writePort?owner.writePort.perform(path,content,operation,action):action();
}
export function quotaOwnerCreation(path,operation,action){
 return owner?.writePort?owner.writePort.create(path,operation,action):action();
}
export function quotaOwnerDirectories(root,paths,action){
 return owner?.writePort?owner.writePort.performDirectories(root,paths,action):action();
}
export function quotaOwnerEnsureDirectories(root,paths,legacy){
 return owner?.writePort?owner.writePort.ensureDirectories(root,paths):legacy();
}
export function quotaOwnerTemporaryTree(parent,prefix,children){
 return owner?.writePort?owner.writePort.temporaryTree(parent,prefix,children):null;
}
// Preparation failures must retain their charged partial artifacts. Legacy
// callers without an actual bound owner keep their original cleanup behavior.
export function quotaRetainPreparationFailure(error){
 if(!owner?.writePort)return false;
 owner.writePort.poison(error);return true;
}
// The selected fresh lifecycle has no runtime.prepare hooks. Upstream hooks
// create system-temp paths and run unsupervised shell scripts before a phase;
// never let an added global/workflow hook escape the registered write domain.
export function assertQuotaRuntimePreparation(runtime){
 if(!owner)return;
 assertQuotaHealthy();
 try{
  assert(runtime?.prepare===undefined||(Array.isArray(runtime.prepare)&&runtime.prepare.length===0),
   'runtime.prepare is not qualified for the fresh quota lifecycle');
 }catch(error){owner.writePort?.poison(error);throw error;}
}
export function quotaOwnerRecord(path,content){
 if(!owner?.objectStore)return false;
 owner.objectStore.publish(path,Buffer.isBuffer(content)?content:Buffer.from(content));
 return true;
}
export function quotaOwnerRuntimeRecord(path,content){
 if(!owner?.runtimeStore)return false;
 assertQuotaHealthy();
 try{owner.runtimeStore.publish(path,Buffer.isBuffer(content)?content:Buffer.from(content));}
 catch(error){owner.writePort?.poison(error);throw error;}
 return true;
}
export function assertQuotaHealthy(){owner?.writePort?.healthy();if(owner?.objectStore)assertSealedQuotaObjects(readQuota());}
export function quotaBeginProviderAttempt(){owner?.providerQuota?.begin();}
export function quotaEndProviderAttempt(){owner?.providerQuota?.end();}
function readQuota(){
 verifyQuotaCapacity(owner.p.capacity,owner.p.domains);
 return readAnchoredQuotaAt(owner.external,owner.genesis,owner.journal,owner.head,owner.binding);
}
function reserve(claim){
 verifyQuotaCapacity(owner.p.capacity,owner.p.domains);
 return reserveAnchoredQuotaAt(owner.external,owner.genesis,owner.journal,owner.head,owner.binding,claim);
}
export function recordQuotaFailure(error){
 if(!owner||owner.failureRecorded)return;
 // A rejected grant can precede reservation creation. Preserve that original
 // startup error; never mask it with a second failure allocating diagnostic IO.
 if(!owner.failureReserve)return;
 publishQuotaFailure(owner.failureReserve,owner.binding,error);
 owner.failureReserve=null;
 owner.failureRecorded=true;
}
function current(){
 assertQuotaHealthy();
 assert.deepEqual(fs.readFileSync(owner.path),owner.raw,'quota profile changed during execution');
 for(const d of Object.values(owner.p.domains))inspectHardDomain(d);
 const logs=fs.readdirSync(owner.run.logsAbs).filter(isSessionLog);assert.equal(logs.length,1,'quota engine log');
 const rows=fs.readFileSync(join(owner.run.logsAbs,logs[0]),'utf8').trim().split('\n').map(JSON.parse);
 const start=rows.filter(r=>r.type==='step_start').at(-1);assert(start,'quota occurrence missing');
 assert(Number.isSafeInteger(start.iteration)&&start.iteration>0&&start.iteration<=236,'quota step budget');
 const phases=rows.filter(r=>r.type==='phase_start'&&r.iteration===start.iteration&&r.step===start.step);
 return {start,phase:phases.at(-1)?.phase};
}
export function quotaProviderSpawn(command,args,options){
 if(!owner)return {command,args,options};
 assertPrivateStdio(options);const {start,phase}=current();
 const env={...options.env};
 for(const k of Object.keys(env))assert(!k.startsWith('TAKT_CENTRAL_'),'central owner key sent to provider');
 assert.equal(fs.realpathSync(env.HOME),fs.realpathSync(process.env.HOME),'provider HOME outside quota');
 for(const k of ['CODEX_HOME','TMPDIR','TMP','TEMP'])if(env[k]){
  const role=k==='CODEX_HOME'?'provider':'scratch';
  assert(inside(fs.realpathSync(env[k]),owner.p.domains[role].path),'provider '+k+' outside quota');
 }
 if(args.includes('exec')){
  assert([1,2,3].includes(phase),'provider request has no actual engine phase');
  owner.providerQuota.spawn();
 }
 const wrapped=quotaCommand(['source','provider','scratch','output'].map(k=>owner.p.domains[k]),command,args);
 return {command:wrapped.command,args:wrapped.args,options:{...options,env}};
}
const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
// A runner owns only the observation whose begin actually returned to it.
// Failed/competing begins must never finish another runner's observation.
const gateLifecycles=new WeakMap();
export function quotaGateCommand(command,lifecycle){
 if(!owner)return command;
 const begin=owner.payloadObserver.begin(command);
 const acquired={owner,output:null};
 if(lifecycle)gateLifecycles.set(lifecycle,acquired);
 try{
 owner.gateOutput=acquired.output=begin.replayed?null:createGateOutput(owner.p.domains.output,owner.binding.executionId,current().start.iteration);
 // A producing gate needs CAS/progress writes. A completed gate still runs the
 // public input/authority/evidence validator, but may not produce again, even
 // outside the observed output tree. Descendants inherit the readonly policy.
 const wrapped=quotaCommand(['source','scratch','output'].map(k=>owner.p.domains[k]),'/bin/sh',['-c',command],{readonly:begin.replayed});
 return [wrapped.command,...wrapped.args].map(quote).join(' ');
 }catch(error){
  // The runner awaits its single terminal barrier. Direct legacy callers have
  // no barrier, so release their partial acquisition here, preserving failure.
  if(!lifecycle){try{quotaGateFinished({exitCode:1,timedOut:false});}catch{}}
  throw error;
 }
}
export function quotaGateFinished(result,lifecycle){
 const acquired=lifecycle?gateLifecycles.get(lifecycle):owner&&{owner,output:owner.gateOutput};
 if(!acquired)return;
 if(lifecycle)gateLifecycles.delete(lifecycle);
 const gateOwner=acquired.owner;
 let captureError;
 try{acquired.output?.seal();}catch(error){captureError=error;}
 finally{if(gateOwner.gateOutput===acquired.output)gateOwner.gateOutput=null;}
 gateOwner.payloadObserver.finish(result,captureError);
 gateOwner.archiveCopy?.copy();
}
export function quotaGateOutputStream(stream,name,onError,lifecycle){
 const output=lifecycle?gateLifecycles.get(lifecycle)?.output:owner?.gateOutput;
 return output?output.pipe(stream,name,onError):stream;
}
export async function quotaCommitTerminal(repository,input){
 return owner?.terminalCopy?owner.terminalCopy.commit(repository,input):repository.terminal(input);
}
export async function assertQuotaSuccessorAllowed(repository){
 if(!owner?.terminalCopy)return;
 owner.terminalCopy.assertSuccessorAllowed();
 await owner.terminalCopy.verify(repository);
}
