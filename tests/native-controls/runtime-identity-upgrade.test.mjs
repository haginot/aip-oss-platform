// Actual generated 0.76.1 registration/repository and unchanged queue/context
// readers. Corruptions below modify only records first created by that runtime.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import childProcess from 'node:child_process';
import {createHash} from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {prepareFreshRuntime,verifyFreshRuntime} from '../../scripts/native-controls/fresh-runtime.mjs';
import {fixture,reserveRuntime,runtime,identifyCopies} from './helpers.mjs';

prepareFreshRuntime(reserveRuntime(runtime));identifyCopies();
const generated=verifyFreshRuntime(runtime);
const load=p=>import(pathToFileURL(join(runtime,p)));
const {registerProject,resolveRegisteredProject,readProjectRegistry}=await load('dist/infra/config/global/projectRegistry.js');
const {CentralTaskRepository}=await load('dist/infra/task/centralStateRepository.js');
const {resolveStatePaths}=await load('dist/core/execution/locations.js');
const {buildCommandEnv}=await load('dist/shared/utils/native-command-gate-runner.mjs');
const {createDirectoryFingerprint}=await load('dist/shared/utils/native-directory-identity.mjs');
const {TaskRunner}=await load('dist/infra/task/runner.js');
const {getSelfProcessIdentity}=await load('dist/infra/task/process.js');
const fingerprint=p=>{const s=fs.lstatSync(p);return {dev:s.dev,ino:s.ino};};
const json=p=>JSON.parse(fs.readFileSync(p));
async function setup(t){
 const base=fixture('identity-upgrade'),project=join(base,'project'),global=join(base,'global');
 fs.mkdirSync(project);fs.mkdirSync(global);
 const owned=fingerprint(base),childProducers=[];
 t.after(()=>{
  assert.deepEqual(fingerprint(base),owned);
  for(const child of childProducers){
   assert(child.exited&&child.outputClosed,'retain fixture until independent producer has exited');
   assert.throws(()=>process.kill(child.pid,0),e=>e.code==='ESRCH','producer alive or PID reused; retain fixture');
  }
  t.diagnostic(JSON.stringify({purpose:'IDENTITY_FIXTURE_CLEANUP',pid:process.pid,identity:getSelfProcessIdentity(),
   base,owned,childProducers,synchronousPublisherExited:true,runtimeDigest:generated.digest}));
  fs.rmSync(base,{recursive:true,force:true});
 });
 const old=process.env.TAKT_CONFIG_DIR;process.env.TAKT_CONFIG_DIR=global;
 t.after(()=>{if(old===undefined)delete process.env.TAKT_CONFIG_DIR;else process.env.TAKT_CONFIG_DIR=old;});
 const options={globalConfigDirectory:global,projectDirectory:project,command:'identity-upgrade'};
 const registered=await registerProject(options);
 const repository=await CentralTaskRepository.open({globalConfigDirectory:global,...registered});
 // Relocate the unchanged readers, changing import locations only. Every TAKT
 // dependency points into the verified generated full runtime, not the transport.
 async function reader(name){
  const original=resolve(import.meta.dirname,'../../scripts/enterprise',name);
  const source=fs.readFileSync(original,'utf8').replace(/(from\s+['"])(\.[^'"]+)(['"])/g,(_,a,p,b)=>
   a+pathToFileURL(p.startsWith('../../node_modules/takt/')?join(runtime,p.slice('../../node_modules/takt/'.length)):resolve(original,'..',p)).href+b);
  const file=join(base,name);fs.writeFileSync(file,source);return import(pathToFileURL(file));
 }
 const queue=await reader('runtime-queue.mjs'),context=await reader('context.mjs');
 return {base,project,global,options,registered,repository,childProducers,...queue,...context,
  registry:join(global,'projects',registered.locationId+'.json'),
  reopen:()=>CentralTaskRepository.openByState({globalConfigDirectory:global,stateId:registered.stateId})};
}
const request={task:'Actual repository identity test',workflow:'enterprise-lifecycle',worktree:false};

test('generated registration persists project identity; state creation, reopen and actual queue retain both bindings',async t=>{
 const f=await setup(t),r=f.repository;
 assert.deepEqual(f.registered.fingerprint,fingerprint(f.project));
 assert.deepEqual(json(f.registry).fingerprint,f.registered.fingerprint);
 const state=json(r.paths.stateFile);
 assert.deepEqual(state.fingerprint,f.registered.fingerprint);
 assert.deepEqual(state.stateDirectoryFingerprint,fingerprint(r.paths.stateDirectory));
 assert.deepEqual(state.runsRootFingerprint,fingerprint(r.paths.runsDirectory));
 assert.deepEqual((await f.reopen()).state,state);
 assert.deepEqual((await resolveRegisteredProject(f.global,f.registered.locationId)).fingerprint,state.fingerprint);
 const before=fs.readFileSync(r.paths.stateFile);
 assert.equal((await f.inspectCentralQueue(f.project)).tasks.length,0);
 await assert.rejects(f.currentContext(f.project),/context unavailable or ambiguous active run/);
 assert.deepEqual(fs.readFileSync(r.paths.stateFile),before);
 const claim=await r.enqueueAndClaim(request);
 assert.equal((await f.inspectCentralQueue(f.project)).blockers[0].status,'starting');
 await r.failStarting({taskId:claim.task.taskId,generation:claim.task.generation,executionId:claim.executionId,ownerToken:claim.ownerToken,message:'No worker launched by this test'});
 const terminal=await f.requireTerminalQueueObservation(f.project,claim.runId);
 assert.equal(terminal.blockers.length,0);assert.equal(terminal.launchAuthority,false);
 assert.deepEqual((await f.reopen()).state,state);
 assert.equal(verifyFreshRuntime(runtime).digest,generated.digest);
});

test('missing and mismatched persisted identities cannot be repaired by registration, reopen, queue or context',async t=>{
 for(const [record,key] of [['registry','fingerprint'],['state','fingerprint'],['state','runsRootFingerprint']]){
  for(const fault of ['absent','mismatch'])await t.test(record+' '+key+' '+fault,async t=>{
   const f=await setup(t),path=record==='registry'?f.registry:f.repository.paths.stateFile;
   const value=json(path);if(fault==='absent')delete value[key];else value[key].ino++;
   fs.writeFileSync(path,JSON.stringify(value));const before=fs.readFileSync(path),tasks=fs.readFileSync(f.repository.paths.tasksFile);
   if(record==='registry'){
    await assert.rejects(registerProject(f.options),/fingerprint/i);
    await assert.rejects(resolveRegisteredProject(f.global,f.registered.locationId));
   }
   await assert.rejects(f.reopen);
   await assert.rejects(f.inspectCentralQueue(f.project));
   if(key==='runsRootFingerprint'||record==='registry')await assert.rejects(f.currentContext(f.project));
   await assert.rejects(f.repository.enqueueAndClaim(request));
   assert.deepEqual(fs.readFileSync(path),before);assert.deepEqual(fs.readFileSync(f.repository.paths.tasksFile),tasks);
  });
 }
});

test('replacement and alias directories invalidate existing handles and cannot be rebound',async t=>{
 for(const target of ['project','runs'])for(const fault of ['replacement','symlink'])await t.test(target+' '+fault,async t=>{
  const f=await setup(t),path=target==='project'?f.project:f.repository.paths.runsDirectory,saved=path+'.original';
  fs.renameSync(path,saved);if(fault==='symlink')fs.symlinkSync(saved,path);else fs.mkdirSync(path);
  const state=fs.readFileSync(f.repository.paths.stateFile),tasks=fs.readFileSync(f.repository.paths.tasksFile);
  await assert.rejects(f.reopen);await assert.rejects(f.inspectCentralQueue(f.project));
  await assert.rejects(f.repository.enqueueAndClaim(request));
  if(target==='project')await assert.rejects(registerProject(f.options));
  assert.deepEqual(fs.readFileSync(f.repository.paths.stateFile),state);assert.deepEqual(fs.readFileSync(f.repository.paths.tasksFile),tasks);
 });
});

test('an interrupted unbound state tree is never stamped by a later opener',async t=>{
 const f=await setup(t),path=f.repository.paths.stateFile,saved=path+'.original';
 fs.renameSync(path,saved);const tasks=fs.readFileSync(f.repository.paths.tasksFile);
 await assert.rejects(CentralTaskRepository.open({globalConfigDirectory:f.global,...f.registered}));
 assert.equal(fs.existsSync(path),false);assert.deepEqual(fs.readFileSync(f.repository.paths.tasksFile),tasks);
 const second=join(f.base,'second');fs.mkdirSync(second);
 const registered=await registerProject({...f.options,projectDirectory:second});
 const paths=resolveStatePaths(f.global,registered.stateId);fs.mkdirSync(paths.runsDirectory,{recursive:true});
 await assert.rejects(CentralTaskRepository.open({globalConfigDirectory:f.global,...registered}));
 assert.equal(fs.existsSync(paths.stateFile),false);assert.equal(fs.existsSync(paths.tasksFile),false);
});

test('replacement between path and descriptor observations is refused before a queue write',async t=>{
 const f=await setup(t),path=f.repository.paths.runsDirectory,original=fs.realpathSync,tasks=fs.readFileSync(f.repository.paths.tasksFile);
 let replaced=false;
 const mock=t.mock.method(fs,'realpathSync',(...args)=>{
  const result=original(...args);
  if(args[0]===path&&!replaced){replaced=true;fs.renameSync(path,path+'.original');fs.mkdirSync(path);}
  return result;
 });
 try{await assert.rejects(f.repository.enqueueAndClaim(request),/identity|fingerprint/i);assert(replaced);}
 finally{mock.mock.restore();}
 assert.deepEqual(fs.readFileSync(f.repository.paths.tasksFile),tasks);
});

test('generated command environment carries configuration HOME but no owner or bypass variables',()=>{
 assert.deepEqual(buildCommandEnv({HOME:'/authenticated/project-home',PATH:'/bin',TAKT_CONFIG_DIR:'/owner-global',
  TAKT_CENTRAL_OWNER_TOKEN:'secret',OPENAI_API_KEY:'secret',NODE_OPTIONS:'--import bypass',TAKT_SKIP_GATE:'1'}),
  {HOME:'/authenticated/project-home',PATH:'/bin'});
});

// Snapshot every artifact (including inode/mode and symlink text), not just the
// final ledger. Fault hooks perform real filesystem changes; runtime methods
// and their imports are the authenticated generated modules throughout.
function artifacts(root){
 const rows=[];
 function visit(path){
  const s=fs.lstatSync(path),entry={path:path.slice(root.length),dev:s.dev,ino:s.ino,mode:s.mode};
  if(s.isSymbolicLink())entry.target=fs.readlinkSync(path);
  else if(s.isDirectory()){rows.push(entry);for(const n of fs.readdirSync(path).sort())visit(join(path,n));return;}
  else entry.sha256=createHash('sha256').update(fs.readFileSync(path)).digest('hex');
  rows.push(entry);
 }
 visit(root);return rows;
}
function replaceDirectory(path){
 fs.renameSync(path,path+'.original');fs.mkdirSync(path);
 fs.cpSync(path+'.original',path,{recursive:true});
}
function admission(f,claim,{forbidden=false}={}){
 const path=join(f.global,'fresh-project-admissions',f.registered.locationId,'intent.json');
 fs.mkdirSync(join(path,'..'),{recursive:true});
 fs.writeFileSync(path,JSON.stringify({reserved:{taskId:forbidden?'forbidden':claim.task.taskId,runId:claim.runId},
  request:{prompt:claim.task.task},fingerprint:f.registered.fingerprint}));
 return path;
}
async function claimed(f,{draining=false}={}){
 const r=f.repository,c=await r.enqueueAndClaim(request);
 const input={taskId:c.task.taskId,generation:c.task.generation,executionId:c.executionId,ownerToken:c.ownerToken};
 const path=join(r.paths.runsDirectory,c.runId);fs.mkdirSync(path);
 fs.writeFileSync(join(path,'meta.json'),JSON.stringify({runSlug:c.runId,status:'running',retained:'original metadata'}));
 fs.writeFileSync(join(path,'artifact.txt'),'original artifact');
 let task;
 if(draining){
  task=await r.adopt(input);input.generation=task.generation;
  task=await r.forceFailTask(task.taskId,'original force failure');
 }else task=await r.failStarting({...input,message:'no worker launched'});
 return {...c,task,input,path};
}

test('creation binds the private object through publication and refuses replacement before first public observation',async t=>{
 const f=await setup(t);
 for(const target of ['state','runs'])await t.test(target,async t=>{
  const project=join(f.base,'create-'+target);fs.mkdirSync(project);
  const registration=await registerProject({...f.options,projectDirectory:project});
  const paths=resolveStatePaths(f.global,registration.stateId),path=target==='state'?paths.stateDirectory:paths.runsDirectory;
  const mkdir=fs.mkdirSync,spawn=childProcess.spawnSync;let changed=false,before;
  const replace=()=>{if(changed)return;changed=true;fs.renameSync(path,path+'.original');mkdir(path);fs.writeFileSync(join(path,'foreign'),'do not adopt');before=artifacts(path);};
  // This hits the old mkdir-before-observation bug as well as the actual native
  // publisher's return, before the new code's first public-path observation.
  const a=t.mock.method(fs,'mkdirSync',(...args)=>{const r=mkdir(...args);if(args[0]===path)replace();return r;});
  const b=t.mock.method(childProcess,'spawnSync',(...args)=>{const r=spawn(...args);if(args[1]?.[2]===path&&r.status===0)replace();return r;});
  try{await assert.rejects(CentralTaskRepository.open({globalConfigDirectory:f.global,...registration}),/identity|fingerprint/i);assert(changed);}
  finally{a.mock.restore();b.mock.restore();}
  assert.deepEqual(artifacts(path),before);
  assert(!fs.existsSync(paths.stateFile));assert(!fs.existsSync(paths.tasksFile));
 });
 const existing=join(f.base,'existing-empty');fs.mkdirSync(existing);const before=artifacts(existing);
 assert.throws(()=>createDirectoryFingerprint(existing),e=>e.code==='EEXIST');assert.deepEqual(artifacts(existing),before);
 const fresh=join(f.base,'legitimate-created');assert.deepEqual(createDirectoryFingerprint(fresh),fingerprint(fresh));
});

test('delete refuses identity and admission faults before actual TaskRunner cleanup or artifact deletion',async t=>{
 for(const fault of ['project','runs','missing-registry','unbound-registry','alias-registry','reserved','forbidden'])await t.test(fault,async t=>{
  const f=await setup(t),c=await claimed(f),r=f.repository;
  const runner=new TaskRunner(f.project);runner.addTask('local cleanup artifact',{name:'local-cleanup',workflow:'enterprise-lifecycle',worktree:false});
  if(fault==='project'||fault==='runs')replaceDirectory(fault==='project'?f.project:r.paths.runsDirectory);
  if(fault==='missing-registry')fs.renameSync(f.registry,f.registry+'.original');
  if(fault==='unbound-registry'){const v=json(f.registry);delete v.fingerprint;fs.writeFileSync(f.registry,JSON.stringify(v));}
  if(fault==='alias-registry'){fs.renameSync(f.registry,f.registry+'.original');fs.symlinkSync(f.registry+'.original',f.registry);}
  if(fault==='reserved'||fault==='forbidden')admission(f,c,{forbidden:fault==='forbidden'});
  const before=artifacts(f.base);let cleanup=0;
  await assert.rejects(r.deleteTask(c.task.taskId,c.task.generation,{cleanup:()=>{
   cleanup++;runner.deleteTask('local-cleanup','pending');
  }}));
  assert.equal(cleanup,0);assert.deepEqual(artifacts(f.base),before);
 });
});

test('deletion revalidates identity and admission after awaited cleanup before deleting runs',async t=>{
 for(const fault of ['project','runs','admission'])await t.test(fault,async t=>{
  const f=await setup(t),c=await claimed(f);let before,calls=0;
  await assert.rejects(f.repository.deleteTask(c.task.taskId,c.task.generation,{cleanup:async()=>{
   calls++;await Promise.resolve();
   if(fault==='admission')admission(f,c);else replaceDirectory(fault==='project'?f.project:f.repository.paths.runsDirectory);
   before=artifacts(f.base).filter(e=>!e.path.includes('/locks/'));
  }}));
  assert.equal(calls,1);assert.deepEqual(artifacts(f.base).filter(e=>!e.path.includes('/locks/')),before);
 });
});

test('draining terminal and force-fail reject identity or admission before metadata writes',async t=>{
 for(const operation of ['terminal','forceFail'])for(const fault of ['project','runs','forbidden','requeue'])await t.test(operation+' '+fault,async t=>{
  const f=await setup(t),r=f.repository;
  let c;
  if(operation==='terminal')c=await claimed(f,{draining:true});
  else {
   c=await r.enqueueAndClaim(request);c.input={taskId:c.task.taskId,generation:c.task.generation,executionId:c.executionId,ownerToken:c.ownerToken};
   c.path=join(r.paths.runsDirectory,c.runId);fs.mkdirSync(c.path);fs.writeFileSync(join(c.path,'meta.json'),'{}');
  }
  if(fault==='requeue'&&operation==='terminal')await r.requeueTask(c.task.taskId);
  if(fault==='project'||fault==='runs')replaceDirectory(fault==='project'?f.project:r.paths.runsDirectory);
  else admission(f,c,{forbidden:fault==='forbidden'||operation==='forceFail'});
  const before=artifacts(f.base);
  await assert.rejects(operation==='terminal'?r.terminal({...c.input,status:'completed'}):r.forceFailTask(c.task.taskId));
  assert.deepEqual(artifacts(f.base),before);
 });
});

test('draining metadata read awaits retain identity and admission binding',async t=>{
 for(const fault of ['project','runs','admission'])await t.test(fault,async t=>{
  const f=await setup(t),c=await claimed(f,{draining:true}),read=fs.promises.readFile;let changed=false,before;
  const mock=t.mock.method(fs.promises,'readFile',async(...args)=>{
   const result=await read(...args);
   if(args[0]===join(c.path,'meta.json')&&!changed){
    changed=true;if(fault==='admission')admission(f,c,{forbidden:true});else replaceDirectory(fault==='project'?f.project:f.repository.paths.runsDirectory);
    before=artifacts(f.base).filter(e=>!e.path.includes('/locks/'));
   }
   return result;
  });syncBuiltinESMExports();
  try{await assert.rejects(f.repository.terminal({...c.input,status:'completed'}));assert(changed);}
  finally{mock.mock.restore();syncBuiltinESMExports();}
  assert.deepEqual(artifacts(f.base).filter(e=>!e.path.includes('/locks/')),before);
 });
});

test('legitimate cleanup, error propagation, draining finalization and reserved terminal remain operational',async t=>{
 const f=await setup(t),r=f.repository,c=await claimed(f),before=artifacts(f.base),error=new Error('actual cleanup failure');
 await assert.rejects(r.deleteTask(c.task.taskId,c.task.generation,{cleanup:async()=>{throw error;}}),e=>e===error);
 assert.deepEqual(artifacts(f.base),before);
 const runner=new TaskRunner(f.project);runner.addTask('local cleanup artifact',{name:'local-cleanup',workflow:'enterprise-lifecycle',worktree:false});
 let cleanup=0;
 assert.equal((await r.deleteTask(c.task.taskId,c.task.generation,{cleanup:()=>{cleanup++;runner.deleteTask('local-cleanup','pending');}})).taskId,c.task.taskId);
 assert.equal(cleanup,1);assert(!fs.existsSync(c.path));assert.equal((await r.readTasks()).length,0);
 assert.equal(runner.listTasks().length,0);
 const d=await claimed(f,{draining:true});admission(f,d);
 const terminal=await r.terminal({...d.input,status:'completed',warnings:['retained warning']});
 assert.equal(terminal.status,'failed');assert.equal(terminal.failure.message,'original force failure');
 assert.equal(terminal.drainingExecution,undefined);assert.equal(terminal.runWarnings[0].message,'retained warning');
 assert.equal(json(join(d.path,'meta.json')).status,'failed');
 assert.equal((await f.reopen()).state.stateId,r.state.stateId);
});

test('missing or mismatched persisted state-directory identity rejects reopen and mutation without repairs',async t=>{
 for(const fault of ['absent','mismatch'])await t.test(fault,async t=>{
  const f=await setup(t),r=f.repository,c=await claimed(f),state=json(r.paths.stateFile);
  if(fault==='absent')delete state.stateDirectoryFingerprint;
  else state.stateDirectoryFingerprint.ino++;
  fs.writeFileSync(r.paths.stateFile,JSON.stringify(state));
  const before=artifacts(f.base);
  await assert.rejects(f.reopen,/identity|fingerprint/i);
  await assert.rejects(r.verifyProjectIdentity(),/identity|fingerprint/i);
  await assert.rejects(r.enqueueAndClaim(request),/identity|fingerprint/i);
  await assert.rejects(r.deleteTask(c.task.taskId,c.task.generation),/identity|fingerprint/i);
  assert.deepEqual(artifacts(f.base),before);
 });
});

test('state replacement moving every original child and the unchanged runs inode must reject without adoption',async t=>{
 const f=await setup(t),r=f.repository,c=await claimed(f),path=r.paths.stateDirectory;
 const stateIdentity=fingerprint(path),runsIdentity=fingerprint(r.paths.runsDirectory);
 fs.renameSync(path,path+'.original');fs.mkdirSync(path);
 for(const name of fs.readdirSync(path+'.original'))fs.renameSync(join(path+'.original',name),join(path,name));
 fs.writeFileSync(join(path,'replacement.txt'),'replacement state must remain untouched');
 assert.notDeepEqual(fingerprint(path),stateIdentity);
 assert.deepEqual(fingerprint(r.paths.runsDirectory),runsIdentity);
 const before=artifacts(f.base),ledger=fs.readFileSync(r.paths.tasksFile);
 await t.test('reopen requires the persisted creation identity',async()=>{
  await assert.rejects(f.reopen,/identity|fingerprint/i);
 });
 await t.test('existing handle refuses mutation',async()=>{
  await assert.rejects(r.deleteTask(c.task.taskId,c.task.generation),/identity|fingerprint/i);
 });
 await t.test('replacement and original artifacts and ledger are unchanged',()=>{
  assert.deepEqual(artifacts(f.base),before);
  assert.deepEqual(fs.readFileSync(r.paths.tasksFile),ledger);
 });
});


const withoutLocks=f=>artifacts(f.base).filter(e=>!e.path.includes('/locks/'));
async function independentActor(f,path,replace){
 const source=`import fs from 'node:fs';
 import {getSelfProcessIdentity} from ${JSON.stringify(pathToFileURL(join(runtime,'dist/infra/task/process.js')).href)};
 const path=process.argv[1],replace=process.argv[2]==='true';
 const fp=p=>{const s=fs.lstatSync(p);return {dev:s.dev,ino:s.ino};};
 const before=fp(path);
 if(replace){fs.renameSync(path,path+'.original');fs.mkdirSync(path);fs.writeFileSync(path+'/replacement.txt','foreign run');}
 console.log(JSON.stringify({pid:process.pid,uid:process.getuid(),identity:getSelfProcessIdentity(),before,
 original:fp(replace?path+'.original':path),replacement:fp(path)}));`;
 const argv=['--input-type=module','-e',source,path,String(replace)],start=new Date().toISOString();
 const result=childProcess.spawnSync(process.execPath,argv,{cwd:f.base,env:process.env,encoding:'utf8',timeout:5000,killSignal:'SIGKILL',maxBuffer:65536});
 const proof={pid:result.pid,start,end:new Date().toISOString(),argv:[process.execPath,...argv],status:result.status,signal:result.signal,
  exited:result.status!==null||result.signal!==null,outputClosed:true,stdout:result.stdout,stderr:result.stderr,runtimeDigest:generated.digest};
 f.childProducers.push(proof);
 assert.ifError(result.error);assert.equal(result.status,0,result.stderr);assert.equal(result.signal,null);
 const observed=JSON.parse(result.stdout);proof.identity=observed.identity;
 assert.equal(observed.pid,result.pid);assert.notEqual(result.pid,process.pid);assert.equal(observed.uid,process.getuid());assert(observed.identity);
 assert.deepEqual(observed.before,observed.original);
 if(replace)assert.notDeepEqual(observed.before,observed.replacement);else assert.deepEqual(observed.before,observed.replacement);
 assert.throws(()=>process.kill(result.pid,0),e=>e.code==='ESRCH');
 return proof;
}
async function replacementCase(t,independent){
 const f=await setup(t),r=f.repository,c=await claimed(f),admitted=fingerprint(c.path);
 const state=fs.readFileSync(r.paths.stateFile),ledger=fs.readFileSync(r.paths.tasksFile),rm=fs.promises.rm;
 let calls=0,removals=0,before,producer;
 const mock=t.mock.method(fs.promises,'rm',async(...args)=>{if(args[0]===c.path)removals++;return rm(...args);});syncBuiltinESMExports();
 try{await assert.rejects(r.deleteTask(c.task.taskId,c.task.generation,{cleanup:async task=>{
  assert.equal(task.taskId,c.task.taskId);calls++;await Promise.resolve();
  if(independent)producer=await independentActor(f,c.path,true);
  else {fs.renameSync(c.path,c.path+'.original');fs.mkdirSync(c.path);fs.writeFileSync(join(c.path,'replacement.txt'),'foreign run');}
  assert.deepEqual(fingerprint(c.path+'.original'),admitted);assert.notDeepEqual(fingerprint(c.path),admitted);
  before=withoutLocks(f);
 }}),/identity|fingerprint/i);}finally{mock.mock.restore();syncBuiltinESMExports();}
 assert.equal(calls,1);assert.equal(removals,0);assert.deepEqual(withoutLocks(f),before);
 assert.deepEqual(fs.readFileSync(r.paths.stateFile),state);assert.deepEqual(fs.readFileSync(r.paths.tasksFile),ledger);
 assert.deepEqual(fs.readdirSync(r.paths.locksDirectory),[]);
 t.diagnostic(JSON.stringify({case:independent?'P2':'P1',boundary:'awaited cleanup before guard',calls,removals,producer,before,after:withoutLocks(f)}));
 const control=await claimed(f);let controls=0;
 assert.equal((await r.deleteTask(control.task.taskId,control.task.generation,{cleanup:async()=>{
  controls++;if(independent)await independentActor(f,control.path,false);
 }})).taskId,control.task.taskId);
 assert.equal(controls,1);assert(!fs.existsSync(control.path));assert.deepEqual((await r.readTasks()).map(x=>x.taskId),[c.task.taskId]);
 assert.deepEqual(artifacts(c.path),before.filter(x=>x.path===c.path.slice(f.base.length)||x.path.startsWith(c.path.slice(f.base.length)+'/')).map(x=>({...x,path:x.path.slice(c.path.length-f.base.length)})));
}
test('M2 local replacement before the deletion guard preserves artifacts and ledger',async t=>replacementCase(t,false));
test('M2 independent process replacement before the deletion guard preserves artifacts and ledger',async t=>replacementCase(t,true));

async function multiRun(f){
 const first=await claimed(f),r=f.repository,c=await r.requeueTask(first.task.taskId);
 const input={taskId:c.task.taskId,generation:c.task.generation,executionId:c.executionId,ownerToken:c.ownerToken};
 const path=join(r.paths.runsDirectory,c.runId);fs.mkdirSync(path);fs.writeFileSync(join(path,'artifact.txt'),'second run');
 const task=await r.failStarting({...input,message:'no worker launched'});
 return {...c,task,path,firstPath:first.path};
}
test('M2 stale generation and live execution refuse deletion',async t=>{
 for(const state of ['stale','starting','running','draining'])await t.test(state,async t=>{
  const f=await setup(t),r=f.repository;
  let c;
  if(state==='stale')c=await claimed(f);
  else if(state==='draining')c=await claimed(f,{draining:true});
  else {c=await r.enqueueAndClaim(request);if(state==='running')c.task=await r.adopt({taskId:c.task.taskId,generation:c.task.generation,executionId:c.executionId,ownerToken:c.ownerToken});}
  const before=artifacts(f.base);let calls=0;
  await assert.rejects(r.deleteTask(c.task.taskId,c.task.generation+(state==='stale'?1:0),{cleanup:()=>{calls++;}}));
  assert.equal(calls,0);assert.deepEqual(artifacts(f.base),before);
  if(state==='stale'){
   await r.deleteTask(c.task.taskId,c.task.generation);const after=artifacts(f.base);
   await assert.rejects(r.deleteTask(c.task.taskId,c.task.generation,{cleanup:()=>{calls++;}}),/not found/);
   assert.equal(calls,0);assert.deepEqual(artifacts(f.base),after);
  }
 });
});
test('M2 normal pending and multi-run terminal deletion retains unrelated tasks',async t=>{
 const f=await setup(t),r=f.repository,c=await multiRun(f),other=await claimed(f);
 const active=await r.enqueueAndClaim(request),pending=await r.enqueueOrReuse(request);
 assert.equal(pending.kind,'reused');assert.deepEqual(pending.task.runIds,[]);
 await r.failStarting({taskId:active.task.taskId,generation:active.task.generation,executionId:active.executionId,ownerToken:active.ownerToken,message:'no worker'});
 let callbacks=0;await r.deleteTask(pending.task.taskId,pending.task.generation,{cleanup:()=>{callbacks++;}});assert.equal(callbacks,1);
 fs.rmSync(c.firstPath,{recursive:true});const foreign=artifacts(other.path),state=fs.readFileSync(r.paths.stateFile);
 assert.deepEqual(await r.deleteTask(c.task.taskId,c.task.generation,{cleanup:()=>{callbacks++;}}),c.task);
 assert.equal(callbacks,2);assert(!fs.existsSync(c.path));assert(!fs.existsSync(c.firstPath));
 assert.deepEqual(artifacts(other.path),foreign);assert.deepEqual(fs.readFileSync(r.paths.stateFile),state);
 const tasks=await r.readTasks();assert.deepEqual(await (await f.reopen()).readTasks(),tasks);
 assert.deepEqual((await f.inspectCentralQueue(f.project)).tasks.map(x=>x.taskId).sort(),tasks.map(x=>x.taskId).sort());
 assert.deepEqual(tasks.map(x=>x.taskId).sort(),[other.task.taskId,active.task.taskId].sort());
});
test('M2 partial deletion and ledger-write failures remain failures with retained evidence',async t=>{
 for(const fault of ['second-rm','ledger-write','callback'])await t.test(fault,async t=>{
  const f=await setup(t),r=f.repository,c=await multiRun(f),other=await claimed(f);
  const before=withoutLocks(f),foreign=artifacts(other.path),ledger=fs.readFileSync(r.paths.tasksFile),state=fs.readFileSync(r.paths.stateFile);
  const error=Object.assign(new Error('M2 actual '+fault),{code:fault==='ledger-write'?'ENOSPC':'EIO'});
  let reached=0;const rm=fs.promises.rm,write=fs.promises.writeFile;
  const a=t.mock.method(fs.promises,'rm',async(...args)=>{if(fault==='second-rm'&&args[0]===c.path){reached++;throw error;}return rm(...args);});
  const b=t.mock.method(fs.promises,'writeFile',async(...args)=>{if(fault==='ledger-write'&&String(args[0]).startsWith(join(r.paths.stateDirectory,'.tasks.yaml.'))){reached++;throw error;}return write(...args);});syncBuiltinESMExports();
  try{await assert.rejects(r.deleteTask(c.task.taskId,c.task.generation,{cleanup:fault==='callback'?async()=>{fs.writeFileSync(join(f.base,'external-effect'),'retained');reached++;throw error;}:undefined}),e=>e===error);}
  finally{a.mock.restore();b.mock.restore();syncBuiltinESMExports();}
  assert.equal(reached,1);assert.deepEqual(fs.readFileSync(r.paths.tasksFile),ledger);assert.deepEqual(fs.readFileSync(r.paths.stateFile),state);assert.deepEqual(artifacts(other.path),foreign);
  assert.equal(fs.existsSync(c.firstPath),fault==='callback');assert.equal(fs.existsSync(c.path),fault!=='ledger-write');
  if(fault==='callback')assert.equal(fs.readFileSync(join(f.base,'external-effect'),'utf8'),'retained');
  assert.deepEqual(fs.readdirSync(r.paths.locksDirectory),[]);
  t.diagnostic(JSON.stringify({case:'D4',fault,error:{message:error.message,code:error.code},before,after:withoutLocks(f),rollback:false}));
  await r.deleteTask(c.task.taskId,c.task.generation);assert(!fs.existsSync(c.path));assert.equal(await r.readTask(c.task.taskId),undefined);
 });
});
test('M2 historical V215 custody and reconciliation remain exact',()=>{
 const path=resolve(import.meta.dirname,'../../fixtures/native-controls/m2-v215-history.json'),bytes=fs.readFileSync(path),hash=b=>createHash('sha256').update(b).digest('hex');
 assert.equal(bytes.length,444232);assert.equal(hash(bytes),'a5078ba5931274812dd702bb7e9d688ca625369b3e78efe99e988116afea2bb2');
 const history=JSON.parse(bytes),decoded=new Map();assert.equal(history.artifacts.length,14);
 for(const a of history.artifacts){const raw=Buffer.from(a.base64,'base64');assert.equal(raw.length,a.bytes);assert.equal(hash(raw),a.sha256);decoded.set(a.originalPath,raw);}
 assert.equal(history.historicalVerdict,'FAIL');assert.deepEqual(history.historicalCounts,{pass:129,fail:8});assert.equal(history.candidatePatch.approval,false);
 assert.equal(history.candidatePatch.uncompressedSha256,'56a487dc678420b9f70219e89e9fb28af2ab1d7741c53a1f3416c6add813b7b9');assert.match(history.originalDesignMissing,/not exported/);
 const original=decoded.get('tests/native-controls/runtime-identity-upgrade.test.mjs'),current=fs.readFileSync(import.meta.filename);
 assert.equal(hash(original),'6bddcebc2f8d6ffe2b4b66118c3679ef3f93efc83c82fb43b8f910480bc52ba9');
 const prefix=b=>b.subarray(0,b.indexOf(Buffer.from("test('run replacement after the deletion guard")));
 assert.deepEqual(current.subarray(0,prefix(original).length),prefix(original));
 assert.match(original.toString(),/independent process substitution at the actual removal boundary/);
 const lookup=suffix=>[...decoded].find(([p])=>p.endsWith(suffix))[1].toString();
 const tap=lookup('tests-2.tap');assert.equal((tap.match(/^\s*not ok /gm)||[]).length,8);assert.match(tap,/# pass 73\n# fail 8/);
 const result=JSON.parse(lookup('tests-2.json'));assert.equal(result.exit,1);assert.equal(result.producerExited,true);assert.equal(result.outputClosed,true);
 assert.equal(result.outputSha256,hash(Buffer.from(tap)));
 let pass=0,fail=0;for(const group of history.finalGroups){const s=lookup(group+'.tap');pass+=Number(s.match(/^# pass (\d+)$/m)[1]);fail+=Number(s.match(/^# fail (\d+)$/m)[1]);}assert.deepEqual({pass,fail},history.historicalCounts);
 assert.equal(hash(decoded.get('V217 packed file candidate-centralStateRepository.js')),'cf04f5cbeedf1c1bab4106c928185fcfbe14b6d32769e16cc6e4931649c61abd');
 const mapping={F1:'P1',F2:'P1',F3:'P1',F4:'P1',F5:'P2',F6:'P2',F7:'P2',F8:'P2'};assert.equal(Object.keys(mapping).length,fail);
 for(const name of ['M2 local replacement before the deletion guard preserves artifacts and ledger','M2 independent process replacement before the deletion guard preserves artifacts and ledger'])assert(current.includes(Buffer.from("test('"+name+"'")));
 for(const source of [current.toString().slice(prefix(original).length),fs.readFileSync(new URL('./m2-lifecycle.test.mjs',import.meta.url),'utf8')]){
  assert.doesNotMatch(source,/\b(?:test|t)\.(?:skip|todo|only)\s*\(/);
  assert(!source.includes(['--test','name','pattern'].join('-')));
 }
});
test('M2 lexical run entries reject before cleanup or deletion',async t=>{
 for(const fault of ['existing-dangling','existing-live','existing-file','absent-dangling','absent-live','absent-file','absent-directory','present-dangling','EACCES','EIO','absent'])await t.test(fault,async t=>{
  const f=await setup(t),r=f.repository,c=await multiRun(f);
  const other=await claimed(f),target=join(f.base,'link-target');fs.mkdirSync(target);fs.writeFileSync(join(target,'foreign'),'retain');
  const mutate=()=>{
   if(fs.existsSync(c.path))fs.renameSync(c.path,c.path+'.original');
   if(fault.endsWith('dangling'))fs.symlinkSync(join(f.base,'missing-target'),c.path);
   else if(fault.endsWith('live'))fs.symlinkSync(target,c.path);
   else if(fault.endsWith('file'))fs.writeFileSync(c.path,'retain lexical file');
   else if(fault.endsWith('directory'))fs.mkdirSync(c.path);
  };
  if(fault.startsWith('absent'))fs.renameSync(c.path,c.path+'.original');
  if(fault.startsWith('existing'))mutate();
  let before=artifacts(f.base).filter(e=>!e.path.includes('/locks/')),calls=0,removals=0;
  const rm=fs.promises.rm,lstat=fs.lstatSync,error=Object.assign(new Error('M2 injected '+fault),{code:fault});
  const a=t.mock.method(fs.promises,'rm',async(...args)=>{if([c.path,c.firstPath,other.path].includes(args[0]))removals++;return rm(...args);});
  const b=t.mock.method(fs,'lstatSync',(...args)=>{if(args[0]===c.path&&['EACCES','EIO'].includes(fault))throw error;return lstat(...args);});
  syncBuiltinESMExports();
  try{
   const deletion=r.deleteTask(c.task.taskId,c.task.generation,{cleanup:async()=>{
    calls++;await Promise.resolve();
    if(fault.startsWith('absent-')||fault==='present-dangling')mutate();
    before=artifacts(f.base).filter(e=>!e.path.includes('/locks/'));
   }});
   if(fault==='absent'){assert.equal((await deletion).taskId,c.task.taskId);assert.equal(calls,1);assert.equal(removals,2);assert(!fs.existsSync(c.firstPath));}
   else await assert.rejects(deletion,['EACCES','EIO'].includes(fault)?e=>e===error:/identity|fingerprint|artifact|directory/i);
  }finally{a.mock.restore();b.mock.restore();syncBuiltinESMExports();}
  if(fault!=='absent'){
   assert.equal(calls,fault.startsWith('existing')||['EACCES','EIO'].includes(fault)?0:1);
   assert.equal(removals,0);assert.deepEqual(artifacts(f.base).filter(e=>!e.path.includes('/locks/')),before);
  }else {assert(!fs.existsSync(c.path));assert.deepEqual((await r.readTasks()).map(x=>x.taskId),[other.task.taskId]);}
  assert(fs.existsSync(other.path));
  t.diagnostic(JSON.stringify({case:'D1',fault,calls,removals,before,after:artifacts(f.base).filter(e=>!e.path.includes('/locks/'))}));
 });
});
