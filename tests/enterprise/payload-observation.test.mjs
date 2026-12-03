import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync,spawn} from 'node:child_process';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {randomBytes,createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {observePayload,createPayloadObserver,payloadObservationLimits} from '../../scripts/native-controls/payload-observation.mjs';
import {createQuotaObjectStore} from '../../scripts/native-controls/quota-object.mjs';
import {createPayloadArchive} from '../../scripts/native-controls/payload-archive.mjs';
import {provisionQuotaHeadAt,readAnchoredQuotaAt,reserveAnchoredQuotaAt} from '../../scripts/native-controls/quota-head.mjs';
import {freshRuntimeSources} from '../../scripts/native-controls/fresh-runtime.mjs';
import {originalUpstream} from '../../scripts/native-controls/patch.mjs';
import {ownedRunner} from '../../scripts/native-controls/command-gate-runner.mjs';
function fixture(t){
 const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'payload-observation-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const name of ['claims','head','output','events'])fs.mkdirSync(join(root,name),{mode:0o700});
 const binding={executionId:'payload-test',profileSha256:'a'.repeat(64)},genesis={profileSha256:binding.profileSha256};
 const external=join(root,'external');provisionQuotaHeadAt(external,genesis);
 const args=[external,genesis,join(root,'claims'),join(root,'head'),binding],read=()=>readAnchoredQuotaAt(...args),reserve=c=>reserveAnchoredQuotaAt(...args,c);
 let iteration=1;const context=()=>({iteration}),directory=join(root,'events');
 const domain={path:join(root,'output'),device:fs.statSync(root).dev,inode:fs.statSync(join(root,'output')).ino,bytes:128*1024**2};
 const store=createQuotaObjectStore({read,reserve,authorize:()=>({iteration,class:'provider',scope:'public',phase:2})});
 const payloadStore=createQuotaObjectStore({read,reserve,authorize:()=>({iteration,class:'payload',parentId:'payload:'+iteration})});
 const archive=createPayloadArchive({domain,directory,has:p=>read().claims.some(c=>c.object?.path===p),read:(p,c)=>payloadStore.read(p,c),publish:(p,b)=>payloadStore.publish(p,b)});
 const observer=createPayloadObserver({domain,directory,executionId:binding.executionId,context,read,reserve,publish:(p,b)=>store.publish(p,b),archive});
 return {root,args,domain,observer,read,directory,iteration:n=>iteration=n,file:join(domain.path,'proof')};
}
test('whole output observation includes empty directories, small files and incompressible bytes',t=>{
 const f=fixture(t),raw=randomBytes(1024**2);fs.mkdirSync(join(f.domain.path,'empty'));
 fs.writeFileSync(f.file,raw);for(let i=0;i<64;i++)fs.writeFileSync(join(f.domain.path,'small-'+i),'x');
 const result=observePayload(f.domain);assert.equal(result.entries.length,67);assert.equal(result.bytes,raw.length+64);
 assert.equal(result.entries.find(e=>e.path==='proof').sha256,createHash('sha256').update(raw).digest('hex'));
 assert.deepEqual(observePayload(f.domain),result);
});
test('aliases, hardlinks, special files, wrong identities and oversized sparse input fail',t=>{
 for(const fault of ['symlink','hardlink','fifo','sparse','identity']){
  const f=fixture(t);fs.writeFileSync(f.file,'original');
  if(fault==='symlink')fs.symlinkSync(f.file,join(f.domain.path,'alias'));
  if(fault==='hardlink')fs.linkSync(f.file,join(f.domain.path,'alias'));
  if(fault==='fifo')assert.equal(spawnSync('/usr/bin/mkfifo',[join(f.domain.path,'fifo')]).status,0);
  if(fault==='sparse')for(let i=0;i<3;i++){
   const path=join(f.domain.path,'sparse-'+i);fs.writeFileSync(path,'');
   fs.truncateSync(path,Math.ceil((payloadObservationLimits.bytes+1)/3));
  }
  if(fault==='identity')f.domain.inode++;
  assert.throws(()=>observePayload(f.domain));
 }
});
test('a separate writer changing a file during its read is detected',t=>{
 const f=fixture(t);fs.writeFileSync(f.file,'original');const read=fs.readSync;let changed=false;
 fs.readSync=(...args)=>{
  const count=read(...args);
  if(!changed){changed=true;assert.equal(spawnSync(process.execPath,['-e','require("fs").writeFileSync(process.argv[1],"modified")',f.file]).status,0);}
  return count;
 };
 try{assert.throws(()=>observePayload(f.domain),/changed/);}finally{fs.readSync=read;}
});
test('before and after records are durable; exact successful replay does not write or claim',t=>{
 const f=fixture(t);f.observer.begin('test-command');fs.writeFileSync(f.file,'actual output');
 f.observer.finish({exitCode:0,timedOut:false});const before=f.read();
 const terminal=JSON.parse(fs.readFileSync(join(f.directory,'payload-payload-test-1-after.json')));
 assert.equal(terminal.complete,true);assert.equal(terminal.retirementAllowed,false);assert.equal(terminal.observation.bytes,13);
 f.observer.begin('test-command');f.observer.finish({exitCode:0,timedOut:false});assert.deepEqual(f.read(),before);
 fs.writeFileSync(f.file,'changed');assert.throws(()=>f.observer.begin('test-command'),/changed before replay/);assert.deepEqual(f.read(),before);
});
test('failed gate remains failed; an unclassifiable output is preserved and fences next occurrence',t=>{
 const failed=fixture(t);failed.observer.begin('failure');fs.writeFileSync(failed.file,'failed output');failed.observer.finish({exitCode:1,timedOut:false});
 assert.throws(()=>failed.observer.begin('failure'),/failed payload cannot replay/);
 failed.iteration(2);failed.observer.begin('repair');failed.observer.finish({exitCode:0,timedOut:false});assert.equal(fs.readFileSync(failed.file,'utf8'),'failed output');
 const f=fixture(t);f.observer.begin('unknown-output');fs.symlinkSync('/outside',f.file);
 assert.throws(()=>f.observer.finish({exitCode:0,timedOut:false}),/unknown payload/);
 assert.equal(JSON.parse(fs.readFileSync(join(f.directory,'payload-payload-test-1-after.json'))).complete,false);
 const before=f.read();f.iteration(2);assert.throws(()=>f.observer.begin('retry'),/unresolved/);assert.deepEqual(f.read(),before);assert.equal(fs.readlinkSync(f.file),'/outside');
});
test('actual SIGKILL after the durable before record keeps capacity charged and refuses reuse',t=>{
 const f=fixture(t),module=name=>new URL('../../scripts/native-controls/'+name,import.meta.url).href;
 const script=`import fs from 'node:fs';import {createPayloadObserver} from ${JSON.stringify(module('payload-observation.mjs'))};
 import {createQuotaObjectStore} from ${JSON.stringify(module('quota-object.mjs'))};
 import {readAnchoredQuotaAt,reserveAnchoredQuotaAt} from ${JSON.stringify(module('quota-head.mjs'))};
 const args=${JSON.stringify(f.args)},read=()=>readAnchoredQuotaAt(...args),reserve=c=>reserveAnchoredQuotaAt(...args,c);
 const store=createQuotaObjectStore({read,reserve,authorize:()=>({iteration:1,class:'provider',scope:'public',phase:2})});
 createPayloadObserver({domain:${JSON.stringify(f.domain)},directory:${JSON.stringify(f.directory)},executionId:'payload-test',context:()=>({iteration:1}),read,reserve,publish:(p,b)=>store.publish(p,b)}).begin('crash');process.kill(process.pid,'SIGKILL');`;
 const r=spawnSync(process.execPath,['--input-type=module','-e',script]);assert.equal(r.signal,'SIGKILL',r.stderr.toString());
 const before=f.read();assert.equal(before.used.payload,128*1024**2);assert.throws(()=>f.observer.begin('crash'),/unresolved/);assert.deepEqual(f.read(),before);
});
test('changed observation inode and a writing replay are refused without new claims',t=>{
 for(const fault of ['inode','replay-write']){
  const f=fixture(t);f.observer.begin('command');fs.writeFileSync(f.file,'proof');f.observer.finish({exitCode:0,timedOut:false});const before=f.read();
  if(fault==='inode'){
   const path=join(f.directory,'payload-payload-test-1-after.json'),raw=fs.readFileSync(path);
   fs.renameSync(path,path+'.old');fs.writeFileSync(path,raw);assert.throws(()=>f.observer.begin('command'));
  }else{
   f.observer.begin('command');fs.writeFileSync(f.file,'new');assert.throws(()=>f.observer.finish({exitCode:0,timedOut:false}),/replay wrote output/);
  }
  assert.deepEqual(f.read(),before);
 }
});
test('concurrent independent owners cannot both obtain the producing slot',async t=>{
 const f=fixture(t),module=name=>new URL('../../scripts/native-controls/'+name,import.meta.url).href;
 const code=`import {createPayloadObserver} from ${JSON.stringify(module('payload-observation.mjs'))};
 import {createQuotaObjectStore} from ${JSON.stringify(module('quota-object.mjs'))};
 import {readAnchoredQuotaAt,reserveAnchoredQuotaAt} from ${JSON.stringify(module('quota-head.mjs'))};
 const args=${JSON.stringify(f.args)},read=()=>readAnchoredQuotaAt(...args),reserve=c=>reserveAnchoredQuotaAt(...args,c);
 const store=createQuotaObjectStore({read,reserve,authorize:()=>({iteration:1,class:'provider',scope:'public',phase:2})});
 const observer=createPayloadObserver({domain:${JSON.stringify(f.domain)},directory:${JSON.stringify(f.directory)},executionId:'payload-test',context:()=>({iteration:1}),read,reserve,publish:(p,b)=>store.publish(p,b)});
 try{observer.begin('command');process.exitCode=0;}catch{process.exitCode=2;}`;
 const run=()=>new Promise((resolve,reject)=>{const child=spawn(process.execPath,['--input-type=module','-e',code],{stdio:'ignore'});child.on('error',reject);child.on('exit',resolve);});
 const results=await Promise.all([run(),run()]);assert.equal(results.filter(n=>n===0).length,1);
 assert.equal(f.read().claims.filter(c=>c.class==='payload').length,1);assert.equal(f.read().used.payload,128*1024**2);
});
async function actualRunner(f,cleanup){
 const adapter=join(f.root,'adapter.mjs');
 fs.writeFileSync(adapter,`import {createGateOutput} from ${JSON.stringify(new URL('../../scripts/native-controls/gate-output.mjs',import.meta.url).href)};
 let observer,capture,cleanup,iteration=0;export const install=(o,c)=>{observer=o;cleanup=c;};export function quotaGateCommand(c){const b=observer.begin(c);capture=b.replayed?null:createGateOutput(${JSON.stringify(f.domain)},'test',++iteration);return c;}
 export const quotaGateFinished=r=>{let error;try{capture?.seal();}catch(e){error=e;}capture=null;observer.finish(r,error);};
 export const quotaGateOutputStream=(s,n,e)=>capture?capture.pipe(s,n,e):s;
 export const registerProjectExecutionGate=()=>{};export async function waitForProjectExecutionGate(pid){if(cleanup)return cleanup(pid);for(let n=0;n<100;n++){let alive=false;for(const p of [pid,-pid]){try{process.kill(p,0);alive=true;}catch(e){if(e.code!=='ESRCH')throw e;}}if(!alive)return;await new Promise(r=>setTimeout(r,20));}throw Error('group still alive');}`);
 (await import(pathToFileURL(adapter))).install(f.observer,cleanup);
 const upstream=originalUpstream(),sources=freshRuntimeSources(upstream);
 const wrapper='dist/core/workflow/quality-gates/commandGateRunner.js';
 const supervisor='dist/core/workflow/quality-gates/native-gate-supervisor.mjs';
 const relocated=new Map([[wrapper,join(f.root,'gate.mjs')],[ownedRunner,join(f.root,'runner.mjs')],[supervisor,join(f.root,'supervisor.mjs')]]);
 for(const [name,file] of relocated){
  const base=join(upstream,dirname(name));
  let source=sources[name].replace(/(from\s+|import\s+)(['"])(\.{1,2}\/[^'"]+)\2/g,(_,p,q,v)=>{
   const target=resolve(base,v),relative=target.slice(upstream.length+1);
   return p+q+pathToFileURL(['occurrence-quota.mjs','native-gate-groups.mjs'].some(n=>v.endsWith(n))?adapter:relocated.get(relative)??target).href+q;
  });
  source=source.replace("new URL('../../core/workflow/quality-gates/native-gate-supervisor.mjs', import.meta.url)",`new URL(${JSON.stringify(pathToFileURL(relocated.get(supervisor)).href)})`);
  fs.writeFileSync(file,source);
 }
 const {runCommandQualityGate}=await import(pathToFileURL(relocated.get(wrapper)));
 return runCommandQualityGate;
}
test('actual patched command gate captures real output and turns observation failure into gate failure',async t=>{
 const f=fixture(t),runCommandQualityGate=await actualRunner(f);
 const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
 const command='echo proof > '+quote(f.file)+'; '+quote(process.execPath)+' -e '+quote('process.stdout.write(Buffer.alloc(131073,255));process.stderr.write("stderr proof");');
 const result=await runCommandQualityGate({gate:{command,timeoutMs:5000},projectRoot:f.root});assert.equal(result.ok,true,JSON.stringify(result));
 assert.match(result.stdout,/OUTPUT TRUNCATED/);
 assert.deepEqual(fs.readFileSync(join(f.domain.path,'engine-output-test-1-stdout.bin')),Buffer.alloc(131073,255));
 assert.equal(fs.readFileSync(join(f.domain.path,'engine-output-test-1-stderr.bin'),'utf8'),'stderr proof');
 const terminal=JSON.parse(fs.readFileSync(join(f.directory,'payload-payload-test-1-after.json')));
 assert.equal(terminal.observation.bytes,131091);assert.equal(terminal.archive.bytes,131091);assert.equal(terminal.archive.chunks.length,1);
 f.iteration(2);
 const invalid=await runCommandQualityGate({gate:{command:'ln -s /outside '+quote(join(f.domain.path,'unexpected')),timeoutMs:5000},projectRoot:f.root});
 assert.equal(invalid.ok,false);assert.match(invalid.failure.stderr,/unknown payload file type/);
});
test('actual command gate fails and fences the next occurrence when raw output storage refuses',async t=>{
 const f=fixture(t),runCommandQualityGate=await actualRunner(f),original=fs.writeSync;
 let refused=false;
 fs.writeSync=(fd,buffer,...args)=>{
  if(Buffer.isBuffer(buffer)&&buffer.toString()==='fail-recording\n'){
   refused=true;throw Object.assign(Error('injected output storage refusal'),{code:'ENOSPC'});
  }
  return original(fd,buffer,...args);
 };
 let result;
 try{result=await runCommandQualityGate({gate:{command:'echo fail-recording',timeoutMs:5000},projectRoot:f.root});}
 finally{fs.writeSync=original;}
 assert(refused);assert.equal(result.ok,false);assert.match(result.failure.stderr,/output storage refusal/);
 const terminal=JSON.parse(fs.readFileSync(join(f.directory,'payload-payload-test-1-after.json')));
 assert.equal(terminal.complete,false);assert.equal(terminal.retirementAllowed,false);
 const before=f.read();f.iteration(2);assert.throws(()=>f.observer.begin('next'),/unresolved/);assert.deepEqual(f.read(),before);
});
test('kill refusal and delayed close finalize once before caller cleanup, even with guardian code zero',async t=>{
 const f=fixture(t),child=new EventEmitter();
 Object.assign(child,{pid:2147483647,stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
 child.send=(_message,callback)=>callback?.();
 let releaseCleanup,cleanupStarted=false,cleaned=false,publications=0,returned=false,refused=false;
 const cleanupDone=new Promise(resolve=>releaseCleanup=()=>{cleaned=true;resolve();});
 const finish=f.observer.finish;
 f.observer.finish=(...args)=>{assert(cleaned);publications++;return finish(...args);};
 const run=await actualRunner(f,async pid=>{assert.equal(pid,child.pid);cleanupStarted=true;await cleanupDone;});
 const originalSpawn=childProcess.spawn,originalKill=process.kill,originalWrite=fs.writeSync;
 const kills=[],terminalPath=join(f.directory,'payload-payload-test-1-after.json');
 try{
  childProcess.spawn=()=>child;syncBuiltinESMExports();
  process.kill=(pid,signal)=>{
   assert.equal(pid,-child.pid);kills.push(signal);
   if(signal==='SIGKILL')throw Object.assign(Error('injected group kill refusal'),{code:'EPERM'});
   return true;
  };
  fs.writeSync=(fd,buffer,...args)=>{
   if(Buffer.isBuffer(buffer)&&buffer.toString()==='ordered-refusal\n'){
    refused=true;throw Object.assign(Error('injected raw ENOSPC'),{code:'ENOSPC'});
   }
   return originalWrite(fd,buffer,...args);
  };
  t.mock.timers.enable({apis:['setTimeout']});
  const pending=run({gate:{command:'controlled-child',timeoutMs:5000},projectRoot:f.root}).then(result=>{
   returned=true;assert(cleaned);assert.equal(publications,1);
   const terminal=JSON.parse(fs.readFileSync(terminalPath));
   assert.equal(terminal.complete,false);assert.equal(terminal.retirementAllowed,false);
   assert.equal(result.ok,false);assert.match(result.failure.stderr,/raw ENOSPC/);
   assert.match(result.failure.stderr,/group kill refusal/);
   const before=f.read();f.iteration(2);assert.throws(()=>f.observer.begin('next'),/unresolved/);assert.deepEqual(f.read(),before);
   fs.rmSync(f.root,{recursive:true,force:true});
   return result;
  });
  child.emit('message',{type:'gate-ready'});
  child.stdout.emit('data',Buffer.from('ordered-refusal\n'));
  assert(refused);assert(child.stdin.writableEnded);
  t.mock.timers.tick(100);
  assert.deepEqual(kills,['SIGTERM','SIGKILL']);
  await Promise.resolve();assert.equal(returned,false);assert.equal(publications,0);assert(!fs.existsSync(terminalPath));
  child.emit('message',{type:'gate-exit',code:0});
  child.stdout.end();child.stderr.end();child.emit('close',0);
  assert(cleanupStarted);await Promise.resolve();assert.equal(returned,false);assert.equal(publications,0);
  releaseCleanup();await pending;
  child.emit('close',0);t.mock.timers.tick(10000);await Promise.resolve();
  assert.equal(publications,1);assert(!fs.existsSync(f.root));
 }finally{
  releaseCleanup();t.mock.timers.reset();
  fs.writeSync=originalWrite;process.kill=originalKill;childProcess.spawn=originalSpawn;syncBuiltinESMExports();
  child.stdin.destroy();child.stdout.destroy();child.stderr.destroy();f.observer.finish=finish;
 }
});
