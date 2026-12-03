import assert from 'node:assert/strict';
import fs from 'node:fs';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {test} from 'node:test';
import {EventEmitter,getEventListeners} from 'node:events';
import {PassThrough} from 'node:stream';
import {createHash} from 'node:crypto';
import {originalUpstream} from '../../scripts/native-controls/patch.mjs';
import {freshRuntimeSources} from '../../scripts/native-controls/fresh-runtime.mjs';
import {boundedRunner,ownedRunner,commandGateRunnerSource} from '../../scripts/native-controls/command-gate-runner.mjs';
import {createPayloadObserver} from '../../scripts/native-controls/payload-observation.mjs';
import {createQuotaObjectStore} from '../../scripts/native-controls/quota-object.mjs';
import {createPayloadArchive} from '../../scripts/native-controls/payload-archive.mjs';
import {provisionQuotaHeadAt,readAnchoredQuotaAt,reserveAnchoredQuotaAt} from '../../scripts/native-controls/quota-head.mjs';

const upstream=originalUpstream(),emitted=freshRuntimeSources(upstream);
const quotaPath='dist/features/web-ui/occurrence-quota.mjs';
async function fixture(t,{quota=true,productionContext=false}={}){
 const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'gate-startup-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const put=(name,content)=>{const p=join(root,name);fs.mkdirSync(dirname(p),{recursive:true});fs.writeFileSync(p,content);return p;};
 put('package.json','{"type":"module"}');
 for(const [name,content] of Object.entries(emitted))if(name.startsWith('dist/features/web-ui/'))put(name,content);
 // Same owner-binding seam as quota-copy.test. The emitted quota lifecycle
 // bodies and their real observer/capture dependencies remain unchanged.
 put(quotaPath,emitted[quotaPath]+`\nexport function installFixture(value,port){
 owner=value;const finish=quotaGateFinished;
 quotaGateFinished=async (...args)=>{port.calls++;port.lifecycle=args[1];await port.barrier;try{return finish(...args);}finally{port.done++;}};
 }\nexport const unbindFixture=()=>{owner=undefined;};\nexport {current as fixtureCurrent};\n`);
 const copyUpstream=path=>{
  let code=fs.readFileSync(join(upstream,path),'utf8');
  code=code.replace(/from '([^']+)'/g,(all,p)=>p.startsWith('.')?'from '+JSON.stringify(pathToFileURL(join(upstream,dirname(path),p)).href):all);
  put(path,code);
 };
 copyUpstream('dist/core/execution/locations.js');
 put(ownedRunner,quota?emitted[ownedRunner]:commandGateRunnerSource(fs.readFileSync(join(upstream,boundedRunner),'utf8')));
 copyUpstream('dist/shared/utils/utf8.js');
 put('dist/shared/utils/spawn.js',`export {forceTerminateWindowsProcess} from ${JSON.stringify(pathToFileURL(join(upstream,'dist/shared/utils/spawn.js')).href)};`);
 put('dist/infra/task/native-gate-groups.mjs',emitted['dist/infra/task/native-gate-groups.mjs']);
 copyUpstream('dist/infra/task/process.js');copyUpstream('dist/infra/fs/file-lock.js');
 put('dist/core/workflow/quality-gates/native-gate-supervisor.mjs',emitted['dist/core/workflow/quality-gates/native-gate-supervisor.mjs']);
 const module=await import(pathToFileURL(join(root,quotaPath)));
 const groups=await import(pathToFileURL(join(root,'dist/infra/task/native-gate-groups.mjs')));
 const run=(await import(pathToFileURL(join(root,ownedRunner)))).runBoundedCommand;
 for(const name of ['claims','head','output','events','logs','source','scratch'])fs.mkdirSync(join(root,name),{mode:0o700});
 const binding={executionId:'startup-test',profileSha256:'a'.repeat(64)},genesis={profileSha256:binding.profileSha256};
 const external=join(root,'external');provisionQuotaHeadAt(external,genesis);
 const args=[external,genesis,join(root,'claims'),join(root,'head'),binding];
 const read=()=>readAnchoredQuotaAt(...args),reserve=c=>reserveAnchoredQuotaAt(...args,c);
 const domainFor=name=>{const path=join(root,name),s=fs.statSync(path);return {path,device:s.dev,inode:s.ino,bytes:128*1024**2};};
 const domain=domainFor('output'),directory=join(root,'events'),iteration=1;
 const store=createQuotaObjectStore({read,reserve,authorize:()=>({iteration,class:'provider',scope:'public',phase:2})});
 const payloadStore=createQuotaObjectStore({read,reserve,authorize:()=>({iteration,class:'payload',parentId:'payload:'+iteration})});
 const archive=createPayloadArchive({domain,directory,has:p=>read().claims.some(c=>c.object?.path===p),read:(p,c)=>payloadStore.read(p,c),publish:(p,b)=>payloadStore.publish(p,b)});
 // Exercise the production current()/profile validation, not a constant
 // occurrence, when testing terminal context failures. Admission remains a
 // synthetic owner-binding seam; this is not hard-mount qualification.
 const context=productionContext?()=>({iteration:module.fixtureCurrent().start.iteration}):()=>({iteration});
 const observer=createPayloadObserver({domain,directory,executionId:binding.executionId,context,read,reserve,publish:(p,b)=>store.publish(p,b),archive});
 const port={calls:0,done:0,finishes:0,copies:0};
 const finish=observer.finish;observer.finish=(...args)=>{port.finishes++;return finish(...args);};
 const raw=Buffer.from('{}'),profile=put('profile.json',raw);
 put('logs/engine.jsonl',JSON.stringify({type:'step_start',iteration:1})+'\n');
 const owner={path:profile,raw,run:{logsAbs:join(root,'logs')},binding,p:{domains:{source:domainFor('source'),scratch:domainFor('scratch'),output:domain}},payloadObserver:observer,archiveCopy:{copy(){port.copies++;}}};
 module.installFixture(owner,port);
 return {root,put,module,groups,run,port,owner,observer,read,domain,profile,terminal:()=>JSON.parse(fs.readFileSync(join(directory,'payload-startup-test-1-after.json')))};
}

// Synthetic mount facts are installed only during command construction, after
// real capture acquisition, and restored at spawn before terminal observation.
// No subprocess runs this policy. Kernel qualification needs the operator host.
function mountFacts(f){
 const stat=fs.statSync,lstat=fs.lstatSync,statfs=fs.statfsSync;
 const domains=Object.values(f.owner.p.domains),devices=new Map(domains.map((d,n)=>[d.path,9000+n]));
 const originals=domains.map(d=>d.device);
 for(const d of domains)d.device=devices.get(d.path);
 fs.lstatSync=(p,...args)=>{const s=lstat(p,...args);if(devices.has(p))s.dev=devices.get(p);return s;};
 fs.statSync=(p,...args)=>{const s=stat(p,...args);if(devices.has(p))s.dev=devices.get(p);return s;};
 fs.statfsSync=(p,...args)=>devices.has(p)?{blocks:128,bsize:1024**2,bavail:127}:statfs(p,...args);
 return ()=>{fs.statSync=stat;fs.lstatSync=lstat;fs.statfsSync=statfs;domains.forEach((d,n)=>d.device=originals[n]);};
}

for(const fault of ['after-begin','profile-after-begin','capture-second-open','command','spawn','spawn-and-cleanup','spawn-and-close']){
 test(`startup ${fault}: actual observation/capture finish once before returning original error`,async t=>{
  const f=await fixture(t,{productionContext:fault==='profile-after-begin'}),original=Error('startup '+fault),cleanup=Error('cleanup refused');
  const opened=new Set(),active=new Set(),closed=new Set(),sealed=new Set();
  const open=fs.openSync,close=fs.closeSync,fsync=fs.fsyncSync,readFile=fs.readFileSync;
  let spawnCalls=0,release,restoreMount=()=>{},acquired=false,profileFailure=true;
  f.port.barrier=new Promise(r=>release=r);
  const begin=f.observer.begin;
  f.observer.begin=c=>{const r=begin(c);acquired=true;return r;};
  const realSpawn=childProcess.spawn;
  childProcess.spawn=()=>{spawnCalls++;restoreMount();throw original;};syncBuiltinESMExports();
  t.after(()=>{release();restoreMount();childProcess.spawn=realSpawn;syncBuiltinESMExports();
   // A failing original regression must not leak its descriptors into other cases.
   for(const fd of opened)if(!closed.has(fd)){try{close(fd);}catch{}}
  });
  // current() verifies mount capacity before capture. Supply only those mount
  // facts here; all file/observation/capture identities remain the real ones.
  const stat=fs.statSync,statfs=fs.statfsSync;
  t.mock.method(fs,'statSync',(p,...args)=>{const s=stat(p,...args);if(p===f.root)s.dev=-1;return s;});
  t.mock.method(fs,'statfsSync',(p,...args)=>Object.values(f.owner.p.domains).some(d=>d.path===p)?{blocks:128,bsize:1024**2,bavail:127}:statfs(p,...args));
  t.mock.method(fs,'readFileSync',(p,...args)=>{if(profileFailure&&['after-begin','profile-after-begin'].includes(fault)&&acquired&&p===f.profile)throw original;return readFile(p,...args);});
  t.mock.method(fs,'openSync',(p,...args)=>{
   if(fault==='capture-second-open'&&String(p).endsWith('-stderr.bin'))throw original;
   const fd=open(p,...args);
   if(String(p).includes('engine-output-')&&(args[0]&fs.constants.O_WRONLY)){opened.add(fd);active.add(fd);}
   return fd;
  });
  t.mock.method(fs,'closeSync',fd=>{
   const owned=active.delete(fd);if(owned)closed.add(fd);const result=close(fd);
   if(fault==='spawn-and-close'&&owned&&closed.size===1)throw cleanup;
   return result;
  });
  t.mock.method(fs,'fsyncSync',fd=>{if(active.has(fd))sealed.add(fd);if(fault==='spawn-and-cleanup'&&active.has(fd))throw cleanup;return fsync(fd);});
  const domains=f.owner.p.domains,source=domains.source;
  Object.defineProperty(domains,'source',{enumerable:true,get(){
   if(opened.size===2){
    if(fault==='command')throw original;
    if(fault.startsWith('spawn')){
     Object.defineProperty(domains,'source',{value:source,enumerable:true,configurable:true});
     restoreMount=mountFacts(f);
    }
   }
   return source;
  },configurable:true});
  let returned=false;
  const pending=f.run({command:'true',cwd:f.root,timeoutMs:1000}).then(value=>({value}),error=>({error})).then(outcome=>{returned=true;return outcome;});
  await Promise.resolve();await Promise.resolve();
  assert(acquired);assert.equal(f.read().used.payload,128*1024**2);
  assert.equal(opened.size,['after-begin','profile-after-begin'].includes(fault)?0:fault==='capture-second-open'?1:2,'fault reached its intended acquisition boundary');
  assert.equal(returned,false,'terminal barrier must be awaited even on synchronous startup failure');
  assert.equal(f.port.calls,1);
  release();const outcome=await pending;
  assert.equal(outcome.error,undefined,'startup failures use the same result contract as child errors');
  assert.equal(outcome.value.error,original);assert.equal(outcome.value.exitCode,1);
  assert.equal(f.port.done,1);assert.equal(f.port.finishes,1);
  assert.equal(spawnCalls,fault.startsWith('spawn')?1:0);
  assert.deepEqual(closed,opened,'all acquired capture descriptors closed');
  assert.equal(active.size,0);
  if(['command','spawn'].includes(fault))assert.deepEqual(sealed,opened);
  assert.equal(f.terminal().result.exitCode,1);
  assert.equal(f.terminal().complete,!['profile-after-begin','spawn-and-cleanup','spawn-and-close'].includes(fault));
  if(['profile-after-begin','spawn-and-cleanup','spawn-and-close'].includes(fault)){
   assert.equal(f.terminal().errorSha256,createHash('sha256').update(String(fault==='profile-after-begin'?original:cleanup)).digest('hex'));
  }
  assert.equal(f.terminal().retirementAllowed,false);
  const terminalClaims=f.read();
  await f.module.quotaGateFinished({exitCode:0,timedOut:false},f.port.lifecycle);
  assert.equal(f.port.finishes,1,'a consumed lifecycle cannot finish again');assert.deepEqual(f.read(),terminalClaims);
  if(fault==='profile-after-begin'){
   assert.throws(()=>f.observer.begin('next'),error=>error===original,'released observer reaches the persistent production profile failure');
   profileFailure=false;
   assert.throws(()=>f.observer.begin('next'),/prior payload observation unresolved/);
   assert.throws(()=>f.observer.finish({exitCode:0,timedOut:false}),/not running/);
   assert.deepEqual(f.read(),terminalClaims);
  }
  assert.equal(process.getActiveResourcesInfo().filter(n=>n==='Timeout').length,0,'startup leaves no timers');
 });
}

test('failed begin cannot finish another active observation',async t=>{
 const f=await fixture(t);f.observer.begin('other gate');
 const before=f.read();
 const result=await f.run({command:'competing gate',cwd:f.root,timeoutMs:1000});
 assert.match(result.error.message,/already running/);assert.equal(result.exitCode,1);
 assert.equal(f.port.finishes,0);assert.deepEqual(f.read(),before);
 f.observer.finish({exitCode:1,timedOut:false});assert.equal(f.port.finishes,1);
});

test('quota-disabled generated runner handles native synchronous spawn validation failure',async t=>{
 const f=await fixture(t,{quota:false});
 const result=await f.run({command:'invalid\0command',cwd:f.root,timeoutMs:1000});
 assert.equal(result.error.code,'ERR_INVALID_ARG_VALUE');assert.equal(result.exitCode,1);
 assert.equal(f.port.calls,0);assert.equal(process.getActiveResourcesInfo().filter(n=>n==='Timeout').length,0);
});

for(const mode of ['success','nonzero','abort','timeout','spawn-error','after-spawn','after-spawn-kill-refusal']){
 test(`real supervisor ${mode}: owned children, timers and abort listener are gone`,async t=>{
  const f=await fixture(t,{quota:false}),abort=new AbortController(),children=[];
  const lock={owner:{gateGroups:[]},registerGate(group){this.owner.gateGroups.push(group);}};
  f.groups.registerExecutionLock(lock);
  t.after(()=>{
   f.groups.unregisterExecutionLock(lock);
   for(const child of children){child.stdin?.end();if(child.pid!==undefined){try{process.kill(-child.pid,'SIGKILL');}catch(error){if(error.code!=='ESRCH')throw error;}}}
  });
  const spawn=childProcess.spawn,kill=process.kill,original=Error('encoding setup refused');let killRefused=false;
  childProcess.spawn=(...args)=>{
   const child=spawn(...args);children.push(child);
   if(mode.startsWith('after-spawn'))child.stdout.setEncoding=()=>{throw original;};
   return child;
  };
  if(mode==='after-spawn-kill-refusal')process.kill=(pid,signal)=>{
   if(signal==='SIGTERM'&&pid===-children[0]?.pid){killRefused=true;throw Object.assign(Error('kill refused'),{code:'EPERM'});}
   return kill(pid,signal);
  };
  syncBuiltinESMExports();t.after(()=>{process.kill=kill;childProcess.spawn=spawn;syncBuiltinESMExports();});
  const command=mode==='success'?`${JSON.stringify(process.execPath)} -e 'process.stdout.write("x".repeat(70000));'`:mode==='nonzero'?'exit 7':'sleep 10';
  const pending=f.run({command,cwd:mode==='spawn-error'?join(f.root,'missing'):f.root,timeoutMs:mode==='timeout'?100:3000,signal:abort.signal});
  if(mode==='abort')abort.abort();
  const result=await pending;
  assert.equal(result.exitCode,mode==='success'?0:mode==='nonzero'?7:1);
  if(mode==='success'){assert(result.outputLimitExceeded);assert.match(result.stdout,/OUTPUT TRUNCATED/);}
  if(mode.startsWith('after-spawn'))assert.equal(result.error,original);
  if(mode==='spawn-error')assert.equal(result.error.code,'ENOENT');
  if(mode==='after-spawn-kill-refusal'){assert(killRefused);assert.match(result.stderr,/kill refused/);}
  if(mode==='abort')assert(result.aborted);
  if(mode==='timeout')assert(result.timedOut);
  assert.equal(children.length,1);
  for(const child of children){
   assert(child.stdin.writableEnded);assert(child.stdout.destroyed);assert(child.stderr.destroyed);
   if(child.pid!==undefined){
    assert.throws(()=>process.kill(child.pid,0),{code:'ESRCH'});
    assert.throws(()=>process.kill(-child.pid,0),{code:'ESRCH'});
   }
  }
  assert.equal(getEventListeners(abort.signal,'abort').length,0);
  assert.equal(process.getActiveResourcesInfo().filter(n=>n==='Timeout').length,0);
 });
}

test('pre-abort acquires nothing; unbound quota keeps the original command',async t=>{
 const f=await fixture(t),abort=new AbortController();abort.abort();
 const before=f.read();
 const result=await f.run({command:'true',signal:abort.signal,timeoutMs:1000});
 assert(result.aborted);assert.equal(f.port.calls,0);assert.deepEqual(f.read(),before);
 f.module.unbindFixture();
 const unbound=await f.run({command:'printf unbound',cwd:f.root,timeoutMs:3000});
 assert.equal(unbound.exitCode,0);assert.equal(unbound.stdout,'unbound');assert.equal(f.port.finishes,0);
});

test('non-owned platform keeps shell stdio and exit status; no ownership IPC',async t=>{
 const f=await fixture(t,{quota:false}),platform=Object.getOwnPropertyDescriptor(process,'platform');
 const child=new EventEmitter();Object.assign(child,{stdout:new PassThrough(),stderr:new PassThrough()});
 const spawn=childProcess.spawn;let called=false;
 childProcess.spawn=(command,args,options)=>{
  called=true;assert.equal(command,'command');assert.deepEqual(args,[]);
  assert.equal(options.shell,true);assert.equal(options.detached,false);assert.deepEqual(options.stdio,['ignore','pipe','pipe']);
  return child;
 };
 Object.defineProperty(process,'platform',{value:'win32'});syncBuiltinESMExports();
 try{
  const pending=f.run({command:'command',timeoutMs:1000});
  child.stdout.write('output');child.emit('close',7);
  const result=await pending;assert(called);assert.equal(result.exitCode,7);assert.equal(result.stdout,'output');
  assert(child.stdout.destroyed);assert(child.stderr.destroyed);
  const original=Error('non-owned synchronous spawn failure');
  childProcess.spawn=()=>{throw original;};syncBuiltinESMExports();
  const failed=await f.run({command:'command',timeoutMs:1000});
  assert.equal(failed.exitCode,1);assert.equal(failed.error,original);
 }finally{Object.defineProperty(process,'platform',platform);childProcess.spawn=spawn;syncBuiltinESMExports();}
});
