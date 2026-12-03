import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {put,quote,until,alive} from './helpers.mjs';
const [runtime,base,mode,argument]=process.argv.slice(2);
const load=p=>import(pathToFileURL(join(runtime,'dist',p)));
const {getProcessIdentity,sameProcessIdentity}=await load('infra/task/process.js');
if(mode==='gate'){
 const name=argument;
 if(name==='held'&&!fs.existsSync(join(base,'held.release'))){
  // Produce a report from the actual running gate, before force-failure.
  const states=join(base,'global/state/projects');
  const active=fs.readdirSync(states).flatMap(state=>{
   const tasks=JSON.parse(fs.readFileSync(join(states,state,'tasks.yaml'))).tasks;
   return tasks.filter(t=>t.task===name&&t.activeExecution).map(task=>({state,task}));
  });
  assert.equal(active.length,1);
  const report=join(states,active[0].state,'runs',active[0].task.runId,'reports','gate-report.md');
  assert(fs.statSync(join(report,'..')).isDirectory());
  fs.writeFileSync(report,'Report produced by the actual held workflow gate.\n',{flag:'wx'});
 }
 put(join(base,name+'.marker'),{pid:process.pid,identity:getProcessIdentity(process.pid),cwd:process.cwd()});
 if(name==='held')await until('gate release',()=>fs.existsSync(join(base,name+'.release')),30000);
 if(name.startsWith('worktree')||name.startsWith('merge'))fs.writeFileSync(join(process.cwd(),name+'.txt'),'actual workflow change '+name+'\n');
 process.exit(0);
}
const {CentralTaskRepository}=await load('infra/task/centralStateRepository.js');
const {registerProject}=await load('infra/config/global/projectRegistry.js');
const global=process.env.TAKT_CONFIG_DIR;
if(mode==='delete-child'){
 const spec=JSON.parse(fs.readFileSync(argument));
 const r=await CentralTaskRepository.openByState({globalConfigDirectory:global,stateId:spec.stateId});
 const pause=async boundary=>{process.send({boundary,pid:process.pid,identity:getProcessIdentity(process.pid)});await new Promise(()=>{});};
 if(spec.boundary==='mid-delete'){
  const rm=fs.promises.rm;fs.promises.rm=async(...args)=>{if(args[0]===spec.second)await pause('mid-delete');return rm(...args);};syncBuiltinESMExports();
 }
 await r.deleteTask(spec.taskId,spec.generation,{cleanup:spec.boundary==='pre-effect'?()=>pause('pre-effect'):undefined});
 throw new Error('Crash boundary was not reached');
}
const result={provider:'explicit mock',checks:[],processes:[],requests:[]},ownedProcesses=new Map();
function remember(pid){if(pid>0){const identity=getProcessIdentity(pid);if(identity)ownedProcesses.set(pid,identity);}}
function signal(pid,value){assert(sameProcessIdentity(ownedProcesses.get(pid),getProcessIdentity(pid)),'changed process identity');process.kill(pid,value);}
export function snapshotArtifacts(root){
 const rows=[];const visit=p=>{const s=fs.lstatSync(p),e={path:p.slice(root.length),dev:s.dev,ino:s.ino,mode:s.mode};
  if(s.isSymbolicLink())e.linktext=fs.readlinkSync(p);else if(s.isDirectory()){rows.push(e);for(const n of fs.readdirSync(p).sort())visit(join(p,n));return;}
  else {const b=fs.readFileSync(p);e.bytes=b.length;e.sha256=createHash('sha256').update(b).digest('hex');}rows.push(e);};visit(root);return rows;
}
async function assertProducerQuiescence(){await until('owned producer quiescence',()=>[...ownedProcesses.keys()].every(pid=>!alive(pid)),20000);result.processes=[...ownedProcesses].map(([pid,identity])=>({pid,identity,alive:alive(pid)}));}
const cleanSnapshot=p=>snapshotArtifacts(p).filter(x=>!x.path.includes('/locks/'));
async function createRepository(name){
 const root=join(base,name);fs.mkdirSync(root);const project=await registerProject({globalConfigDirectory:global,projectDirectory:root,command:'m2-fixture'});
 const repo=await CentralTaskRepository.open({globalConfigDirectory:global,...project});return {root,project,repo};
}
async function twoRuns(p){
 const r=p.repo,first=await r.enqueueAndClaim({task:'crash deletion',workflow:'fixture',worktree:false});
 const finish=async c=>r.failStarting({taskId:c.task.taskId,generation:c.task.generation,executionId:c.executionId,ownerToken:c.ownerToken,message:'no worker launched for deletion setup'});
 const firstPath=join(r.paths.runsDirectory,first.runId);put(join(firstPath,'artifact'),'first');await finish(first);
 const second=await r.requeueTask(first.task.taskId),secondPath=join(r.paths.runsDirectory,second.runId);put(join(secondPath,'artifact'),'second');
 const task=await finish(second);put(join(r.paths.runsDirectory,'foreign','artifact'),'foreign');return {task,firstPath,secondPath};
}
async function crashCases(){
 for(const boundary of ['pre-effect','mid-delete','unknown-owner']){
  const p=await createRepository(boundary),r=p.repo,c=await twoRuns(p),spec=join(base,boundary+'.json');
  put(spec,{stateId:r.state.stateId,taskId:c.task.taskId,generation:c.task.generation,second:c.secondPath,boundary:boundary==='unknown-owner'?'pre-effect':boundary});
  const before=cleanSnapshot(r.paths.stateDirectory),ledger=fs.readFileSync(r.paths.tasksFile),state=fs.readFileSync(r.paths.stateFile),foreign=snapshotArtifacts(join(r.paths.runsDirectory,'foreign'));
  const child=spawn(process.execPath,[import.meta.filename,runtime,base,'delete-child',spec],{env:process.env,stdio:['ignore','pipe','pipe','ipc']});remember(child.pid);
  let stdout='',stderr='',bytes=0;
  for(const name of ['stdout','stderr'])child[name].on('data',b=>{bytes+=b.length;if(bytes>65536)signal(child.pid,'SIGKILL');if(name==='stdout')stdout+=b;else stderr+=b;});
  const closed=new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal,stdout,stderr,outputClosed:true})));
  try{
   const reached=await Promise.race([new Promise(resolve=>child.once('message',resolve)),closed.then(x=>{throw new Error('crash child exited '+JSON.stringify(x));}),sleep(10000).then(()=>{throw new Error('crash boundary timeout');})]);
   assert.equal(reached.pid,child.pid);assert(sameProcessIdentity(reached.identity,ownedProcesses.get(child.pid)));
   signal(child.pid,'SIGKILL');const exit=await closed;assert.equal(exit.signal,'SIGKILL');assert.equal(exit.code,null);assert(bytes<=65536);
   assert(!alive(child.pid));assert.deepEqual(fs.readFileSync(r.paths.tasksFile),ledger);assert.deepEqual(fs.readFileSync(r.paths.stateFile),state);
   assert.equal(fs.existsSync(c.firstPath),boundary!=='mid-delete');assert(fs.existsSync(c.secondPath));assert.deepEqual(snapshotArtifacts(join(r.paths.runsDirectory,'foreign')),foreign);
   if(boundary!=='mid-delete')assert.deepEqual(cleanSnapshot(r.paths.stateDirectory),before);
   const partial=cleanSnapshot(r.paths.stateDirectory),lock=join(r.paths.locksDirectory,'state.lock');assert(fs.existsSync(lock));
   const deadLock=fs.readFileSync(lock,'utf8');
   if(boundary==='unknown-owner'){
    fs.writeFileSync(lock,JSON.stringify({version:1,unknown:true}));const fenced=snapshotArtifacts(r.paths.stateDirectory);let calls=0;
    await assert.rejects(r.deleteTask(c.task.taskId,c.task.generation,{cleanup:()=>{calls++;}}),/lock is busy/);
    assert.equal(calls,0);assert.deepEqual(snapshotArtifacts(r.paths.stateDirectory),fenced);
   }else{
    const reopened=await CentralTaskRepository.openByState({globalConfigDirectory:global,stateId:r.state.stateId});
    await reopened.deleteTask(c.task.taskId,c.task.generation);assert.equal(await reopened.readTask(c.task.taskId),undefined);
    assert(!fs.existsSync(c.firstPath)&&!fs.existsSync(c.secondPath));assert.deepEqual(snapshotArtifacts(join(r.paths.runsDirectory,'foreign')),foreign);
    await assert.rejects(reopened.deleteTask(c.task.taskId,c.task.generation),/not found/);
   }
   result.checks.push({name:boundary,reached,exit,before,partial,after:cleanSnapshot(r.paths.stateDirectory),deadLock,rollback:false});
  }finally{if(alive(child.pid))signal(child.pid,'SIGKILL');await closed;}
 }
}
let ui,token,lock;
async function request(path,body,auth=token){
 const response=await fetch(ui.origin+path,{method:body?'POST':'GET',headers:{origin:ui.origin,...(auth?{'x-takt-web-token':auth}:{}),...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(10000)});
 const receipt={path,status:response.status,body:await response.json()};result.requests.push(receipt);return receipt;
}
const git=(root,...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:'pipe',env:{...process.env,GIT_TERMINAL_PROMPT:'0',GIT_EDITOR:'true'}}).trim();
async function createProject(name='project'){
 const root=join(base,name);fs.mkdirSync(root);git(root,'init','-b','main');git(root,'config','user.name','M2 Fixture');git(root,'config','user.email','fixture@example.invalid');
 put(join(root,'.gitignore'),'.takt/\nnode_modules/\n');put(join(root,'initial.txt'),'initial\n');
 fs.mkdirSync(join(root,'node_modules'));fs.symlinkSync(runtime,join(root,'node_modules/takt'));
 // The owned Git fixture carries its runtime link into real worker-created
 // clones. No business hook or clone metadata is fabricated.
 git(root,'add','.gitignore','initial.txt');git(root,'add','-f','node_modules/takt');git(root,'commit','-m','isolated fixture base');
 put(join(root,'.takt/runtime.yaml'),{version:1,provider:{profiles:{fixture:{provider:'mock',model:'mock-model'}},defaults:{profile:'fixture'}},loop_analysis:{enabled:false,output:'file'}});
 for(const name of ['held','requeued','invalid-source','plain','worktree-delete','merge','merge-partial','identity']){
  const command='exec '+[process.execPath,import.meta.filename,runtime,base,'gate',name].map(quote).join(' ');
  put(join(root,'.takt/workflows',name+'.yaml'),{name,initial_step:'probe',max_steps:2,steps:[{name:'probe',persona:'Explicit mock control',edit:true,instruction:'Control only',quality_gates:[{type:'command',name:'actual-'+name,command,cwd:'.',timeout_ms:30000}],rules:[{condition:'Done',next:'COMPLETE'}]}]});
 }
 const registered=await request('/api/projects',{projectDirectory:root});assert.equal(registered.status,201,JSON.stringify(registered));
 const project=registered.body.project??registered.body;
 const repo=await CentralTaskRepository.open({globalConfigDirectory:global,...project});return {root,project,repo};
}
async function waitTerminal(p,name,status='completed'){
 const task=await until('terminal '+name,async()=>{const rows=await p.repo.readTasks();for(const x of rows)remember(x.activeExecution?.pid);return rows.find(x=>x.task===name&&['failed','completed'].includes(x.status)&&!x.drainingExecution);},30000);
 assert.equal(task.status,status,JSON.stringify(task));return task;
}
async function submit(p,name,worktree=false){
 const out=await request('/api/tasks',{projectId:p.project.id,prompt:name,workflow:name,worktree,baseBranch:'main',autoPr:false,draftPr:false});assert.equal(out.status,202,JSON.stringify(out));remember(out.body.pid);assert(['started','reused'].includes(out.body.disposition));return out;
}
const action=(p,t,name,auth=token)=>request('/api/tasks/'+t.taskId+'/actions/'+name,{projectId:p.project.id},auth);
async function actionCases(){
 const {startWebUi}=await load('features/web-ui/index.js');const {acquireProjectExecutionLock}=await load('infra/task/project-execution-lock.js');
 const {TaskRunner}=await load('infra/task/runner.js');
 const homeRegistry=join(process.env.HOME,'.takt');fs.symlinkSync(global,homeRegistry);
 put(join(global,'config.yaml'),{workflow_command_gates:{custom_scripts:true}});
 put(process.env.TAKT_MOCK_SCENARIO,[{content:'done',delay_ms:50},{content:'[STEP:1]',structured_output:{step:1}}]);
 ui=await startWebUi({port:0});token=(await request('/api/session')).body.token;assert(token);
 const p=await createProject(),r=p.repo;
 await submit(p,'held');const marker=await until('held gate',()=>fs.existsSync(join(base,'held.marker'))&&JSON.parse(fs.readFileSync(join(base,'held.marker'))));remember(marker.pid);
 const held=(await r.readTasks()).find(x=>x.task==='held');remember(held.activeExecution.pid);
 const ledger=fs.readFileSync(r.paths.tasksFile);
 assert.equal((await action(p,held,'delete','')).status,403);assert.equal((await action(p,held,'delete','invalid')).status,403);assert.deepEqual(fs.readFileSync(r.paths.tasksFile),ledger);result.checks.push({name:'token'});
 assert.equal((await action(p,held,'delete')).status,409);
 assert.equal((await action(p,held,'force_fail')).status,200);const draining=await r.readTask(held.taskId);assert(draining.drainingExecution);
 assert.equal((await action(p,draining,'delete')).status,409);put(join(base,'held.release'),'release');await waitTerminal(p,'held','failed');await assertProducerQuiescence();result.checks.push({name:'active-draining',held,draining,marker});
 const beforeRuns=(await r.readTask(held.taskId)).runIds;
 const sourceReport=join(r.paths.runsDirectory,held.runId,'reports','gate-report.md'),reportBytes=fs.readFileSync(sourceReport);
 const requeued=await request('/api/tasks/'+held.taskId+'/requeue',{projectId:p.project.id});assert.equal(requeued.status,202,JSON.stringify(requeued));remember(requeued.body.pid);
 const finished=await waitTerminal(p,'held');assert.equal(finished.taskId,held.taskId);assert.equal(finished.runIds.length,beforeRuns.length+1);await assertProducerQuiescence();result.checks.push({name:'requeue',beforeRuns,finished});
 const inheritedReport=join(r.paths.runsDirectory,finished.runId,'reports','gate-report.md');
 assert.deepEqual(fs.readFileSync(inheritedReport),reportBytes);assert.deepEqual(fs.readFileSync(sourceReport),reportBytes);
 const inheritance=JSON.parse(fs.readFileSync(join(r.paths.runsDirectory,finished.runId,'reports','resume-artifacts.json')));
 assert.equal(inheritance.sourceRunSlug,held.runId);assert.equal(inheritance.targetRunSlug,finished.runId);
 const reportSha256=createHash('sha256').update(reportBytes).digest('hex');
 assert(inheritance.files.some(x=>x.path==='gate-report.md'&&x.sha256===reportSha256&&x.size===reportBytes.length));
 result.checks.push({name:'real-source-report-inheritance',sourceReport,inheritedReport,reportSha256,inheritance});
 const runner=new TaskRunner(p.root);runner.addTask('local callback',{name:'m2-local',workflow:'plain',worktree:false});
 const callbackError=new Error('original callback error');await assert.rejects(r.deleteTask(finished.taskId,finished.generation,{cleanup:()=>{throw callbackError;}}),e=>e===callbackError);
 await assert.rejects(r.deleteTask(finished.taskId,finished.generation+1),/generation/);
 await r.deleteTask(finished.taskId,finished.generation,{cleanup:()=>runner.deleteTask('m2-local','pending')});assert.equal(runner.listTasks().length,0);result.checks.push({name:'callback-cas'});
 lock=acquireProjectExecutionLock(p.root,'watch');
 await submit(p,'requeued');const conflict=await waitTerminal(p,'requeued','failed');
 assert.equal(conflict.failure.code,'project_execution_conflict');assert(!fs.existsSync(join(base,'requeued.marker')));
 const conflictRun=join(r.paths.runsDirectory,conflict.runId);
 assert.throws(()=>fs.lstatSync(conflictRun),e=>e.code==='ENOENT');
 await assertProducerQuiescence();lock.release();lock=undefined;
 const retry=await request('/api/tasks/'+conflict.taskId+'/requeue',{projectId:p.project.id});assert.equal(retry.status,202);remember(retry.body.pid);
 const recovered=await waitTerminal(p,'requeued');await assertProducerQuiescence();
 assert.equal(recovered.taskId,conflict.taskId);assert.deepEqual(recovered.runIds.slice(0,-1),conflict.runIds);assert.equal(recovered.runIds.length,conflict.runIds.length+1);
 assert(fs.existsSync(join(base,'requeued.marker')));
 assert.throws(()=>fs.lstatSync(conflictRun),e=>e.code==='ENOENT');
 const recoveredMeta=JSON.parse(fs.readFileSync(join(r.paths.runsDirectory,recovered.runId,'meta.json')));
 assert.equal(recoveredMeta.sourceRunSlug,undefined);
 assert(!fs.existsSync(join(r.paths.runsDirectory,recovered.runId,'reports','resume-artifacts.json')));
 result.checks.push({name:'conflict-requeue',conflict,retry,recovered,conflictRunAbsentBeforeAndAfter:true,recoveredMeta});
 // Explicit source requests keep their normal validation even for a real
 // pre-run conflict. The official repository/launcher start the actual worker.
 lock=acquireProjectExecutionLock(p.root,'watch');await submit(p,'invalid-source');
 const explicitConflict=await waitTerminal(p,'invalid-source','failed');assert.equal(explicitConflict.failure.code,'project_execution_conflict');
 await assertProducerQuiescence();lock.release();lock=undefined;
 const explicitLedger=fs.readFileSync(r.paths.tasksFile);
 await assert.rejects(r.requeueTask(explicitConflict.taskId,{executionRequest:{resumeMode:'requeue',sourceRunSlug:'../invalid'}}),/source run is invalid/i);
 assert.deepEqual(fs.readFileSync(r.paths.tasksFile),explicitLedger);
 const executionRequest={resumeMode:'requeue',sourceRunSlug:explicitConflict.runId};
 const decision=await r.requeueTask(explicitConflict.taskId,{executionRequest});assert.deepEqual(decision.task.executionRequest,executionRequest);
 const {spawnReservedDecision}=await load('features/web-ui/launcher.js');
 const launched=await spawnReservedDecision({decision,repository:r,project:p.project,globalConfigDirectory:global,spawnProcess:spawn});remember(launched.pid);
 const explicitFailed=await waitTerminal(p,'invalid-source','failed');await assertProducerQuiescence();
 assert.equal(explicitFailed.failure.code,'worker_failed');assert.match(explicitFailed.failure.message,/Failed to inherit reports.*does not exist/);
 assert(!fs.existsSync(join(base,'invalid-source.marker')));assert(!fs.existsSync(join(r.paths.runsDirectory,explicitConflict.runId)));
 result.checks.push({name:'invalid-explicit-source-refusal',explicitConflict,executionRequest,launched,explicitFailed,invalidSyntaxLedgerUnchanged:true});
 for(const name of ['plain','worktree-delete','merge','merge-partial']){
  const worktree=name==='plain'?false:join(base,name+'-clone');await submit(p,name,worktree);
  const task=await waitTerminal(p,name);await assertProducerQuiescence();
  assert.equal(task.worktree,worktree);assert(Number.isInteger(task.generation));
  const beforeHead=git(p.root,'rev-parse','HEAD'),before=cleanSnapshot(r.paths.stateDirectory),oldLedger=fs.readFileSync(r.paths.tasksFile),state=fs.readFileSync(r.paths.stateFile);
  let rmReached=0;const rm=fs.promises.rm;
  if(name==='merge-partial'){fs.promises.rm=async(...args)=>{if(args[0]===join(r.paths.runsDirectory,task.runId)){rmReached++;throw Object.assign(new Error('M2 after merge run removal failure'),{code:'EIO'});}return rm(...args);};syncBuiltinESMExports();}
  let response;try{response=await action(p,task,name.startsWith('merge')?'merge':'delete');}finally{fs.promises.rm=rm;syncBuiltinESMExports();}
  const afterHead=git(p.root,'rev-parse','HEAD');assert.equal(git(p.root,'branch','--show-current'),'main');
  if(name==='merge-partial'){
   assert(response.status>=400,JSON.stringify(response));assert.equal(rmReached,1);assert.notEqual(afterHead,beforeHead);assert.deepEqual(fs.readFileSync(r.paths.tasksFile),oldLedger);assert(fs.existsSync(join(r.paths.runsDirectory,task.runId)));
  }else{assert.equal(response.status,200,JSON.stringify(response));assert.equal(await r.readTask(task.taskId),undefined);for(const id of task.runIds)assert(!fs.existsSync(join(r.paths.runsDirectory,id)));}
  assert.deepEqual(fs.readFileSync(r.paths.stateFile),state);
  if(worktree!==false){assert.equal(task.worktreePath,worktree);assert(!fs.existsSync(worktree));assert(!git(p.root,'branch','--list',task.branch));assert.deepEqual(fs.readdirSync(r.paths.worktreeMetadataDirectory),[]);}
  if(name.startsWith('merge')){assert.notEqual(afterHead,beforeHead);assert.equal(fs.readFileSync(join(p.root,name+'.txt'),'utf8'),'actual workflow change '+name+'\n');}
  result.checks.push({name:name==='plain'?'plain-delete':name,task,response,beforeHead,afterHead,rmReached,before,after:cleanSnapshot(r.paths.stateDirectory),rollback:false});
  if(name==='merge-partial')await r.deleteTask(task.taskId,task.generation);
 }
 for(const target of ['project','state','runs']){
  const q=await createProject('identity-'+target);await submit(q,'identity');const task=await waitTerminal(q,'identity');await assertProducerQuiescence();
  const path=target==='project'?q.root:target==='state'?q.repo.paths.stateDirectory:q.repo.paths.runsDirectory;
  fs.renameSync(path,path+'.original');fs.mkdirSync(path);
  if(target==='state')fs.cpSync(path+'.original',path,{recursive:true});
  put(join(path,'foreign'),'retain');
  const snapshot=()=>Object.fromEntries([...new Set([q.root,q.repo.paths.stateDirectory,path+'.original'])].map(root=>[root,cleanSnapshot(root)]));
  const before=snapshot();
  const refusal=await action(q,task,'delete');assert(refusal.status>=400);assert.match(JSON.stringify(refusal.body),/identity|fingerprint/i);
  assert.deepEqual(snapshot(),before);result.checks.push({name:'identity-refusal',target,refusal,before,after:snapshot()});
 }
}
try{if(mode==='actions')await actionCases();else {assert.equal(mode,'crashes');await crashCases();}await assertProducerQuiescence();result.ok=true;}
catch(error){result.error=error.stack;process.exitCode=1;}
finally{
 lock?.release();if(ui){ui.server.closeAllConnections();await new Promise(resolve=>ui.server.close(resolve));}
 for(const [pid] of ownedProcesses)if(alive(pid))signal(pid,'SIGKILL');
 await assertProducerQuiescence();result.cleanupConfirmed=true;put(join(base,'m2-result.json'),result);
}
