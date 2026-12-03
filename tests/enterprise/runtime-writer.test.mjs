// Execute the patched writer bodies with a test-only quota-port adapter.
// This tests direct call coverage, not production registration or hard mounts.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {syncBuiltinESMExports} from 'node:module';
import {originalUpstream} from '../../scripts/native-controls/patch.mjs';
import {freshRuntimeSources,prepareFreshRuntime,verifyFreshRuntime} from '../../scripts/native-controls/fresh-runtime.mjs';
import {reserveRuntime,runtime,identifyCopies} from '../native-controls/helpers.mjs';
import {createOwnerHistory} from '../../scripts/native-controls/owner-history.mjs';
import {provisionQuotaHeadAt,readAnchoredQuotaAt,reserveAnchoredQuotaAt} from '../../scripts/native-controls/quota-head.mjs';
const upstream=originalUpstream(),sources=freshRuntimeSources(upstream);
try{prepareFreshRuntime(reserveRuntime(runtime));}finally{identifyCopies();}
verifyFreshRuntime(runtime);
const live=fs.realpathSync(runtime);
const {createOwnerWritePort}=await import(pathToFileURL(join(live,'dist/features/web-ui/owner-write.mjs')));
async function fixture(t,path,retain=false,bound=true){
 const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'runtime-writer-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const name of ['public','claims','head'])fs.mkdirSync(join(root,name),{mode:0o700});
 const binding={executionId:'writer-test',profileSha256:'a'.repeat(64)},genesis={profileSha256:binding.profileSha256};
 const ext=join(root,'external');provisionQuotaHeadAt(ext,genesis);
 const args=[ext,genesis,join(root,'claims'),join(root,'head'),binding],read=()=>readAnchoredQuotaAt(...args);
 const reserve=c=>reserveAnchoredQuotaAt(...args,c);
 const history=retain?createOwnerHistory({directory:join(root,'public'),read,reserve}):undefined;
 const port=createOwnerWritePort({domains:{metadata:{path:root,device:fs.statSync(root).dev}},publicRoots:[root],
  occurrence:()=>({iteration:1,phase:1}),read,reserve,history});
 const adapter=join(root,'adapter.mjs');fs.writeFileSync(adapter,'let port;export const install=p=>port=p;export const quotaOwnerPerform=(p,c,o,a,historyTarget)=>port?port.perform(p,c,o,a,undefined,historyTarget):a();export const quotaOwnerCreation=(...args)=>port.create(...args);export const assertQuotaHealthy=()=>port.healthy();export const quotaRetainPreparationFailure=error=>{if(!port)return false;port.poison(error);return true;};');
 const bridge=await import(pathToFileURL(adapter));bridge.install(bound?port:undefined);
 assert.equal(typeof sources[path],'string','actual generated writer required: '+path);
 const text=sources[path].replace(/(from\s+['"])([^'"]+)(['"])/g,(_,a,s,b)=>{
  const target=s.endsWith('/occurrence-quota.mjs')?pathToFileURL(adapter).href:
   s.startsWith('.')?pathToFileURL(resolve(live,dirname(path),s)).href:s;
  return a+target+b;
 });
 const file=join(root,'writer.mjs');fs.writeFileSync(file,text);
 return {root,port,read,history,writer:await import(pathToFileURL(file))};
}
test('patched session atomic writer charges first and leaves no temp or mutation on quota refusal',async t=>{
 const f=await fixture(t,'dist/shared/utils/atomic-file.js'),path=join(f.root,'public','session.json');
 f.writer.writeFileAtomic(path,'{"session":"actual"}');assert.equal(f.read().sequence,2);
 const before=fs.readFileSync(path),names=fs.readdirSync(dirname(path));
 assert.throws(()=>f.writer.writeFileAtomic(path,'x'.repeat(8*1024**2)),/public phase quota/);
 assert.deepEqual(fs.readFileSync(path),before);assert.deepEqual(fs.readdirSync(dirname(path)),names);
});
test('quota-bound atomic startup failure retains charged temporary bytes',async t=>{
 const f=await fixture(t,'dist/shared/utils/atomic-file.js'),path=join(f.root,'public','meta.json');
 f.writer.writeFileAtomic(path,'original');
 const write=fs.writeFileSync,error=Object.assign(Error('injected atomic startup ENOSPC'),{code:'ENOSPC'});let attempts=0;
 const mock=t.mock.method(fs,'writeFileSync',(target,content,...args)=>{
  if(String(target).startsWith(path+'.')&&String(target).endsWith('.tmp')){
   attempts++;write(target,content.slice(0,5),...args);throw error;
  }
  return write(target,content,...args);
 });
 syncBuiltinESMExports();
 try{
  assert.throws(()=>f.writer.writeFileAtomic(path,'replacement'),e=>e===error);
  assert.equal(fs.readFileSync(path,'utf8'),'original');
  const state=f.read();assert.equal(state.claims.at(-1).state,'FAILED');
  assert.throws(()=>f.port.healthy(),e=>e===error);
  const temporary=fs.readdirSync(dirname(path)).filter(n=>n.startsWith('meta.json.')&&n.endsWith('.tmp'));
  t.diagnostic(JSON.stringify({purpose:'ATOMIC_FAILURE_RETENTION',temporary,terminalState:state.claims.at(-1).state,
   original:fs.readFileSync(path,'utf8'),temporaryBytes:temporary.map(n=>fs.readFileSync(join(dirname(path),n),'utf8'))}));
  assert.equal(temporary.length,1,'charged partial startup temporary file must remain');
  assert.equal(fs.readFileSync(join(dirname(path),temporary[0]),'utf8'),'repla');
  const names=fs.readdirSync(dirname(path));
  for(const target of [path,join(dirname(path),'new.json')]){
   assert.throws(()=>f.writer.writeFileAtomic(target,'retry'),e=>e===error);
   assert.deepEqual(f.read(),state);assert.deepEqual(fs.readdirSync(dirname(path)),names);
   assert.equal(fs.readFileSync(path,'utf8'),'original');
   assert.equal(fs.readFileSync(join(dirname(path),temporary[0]),'utf8'),'repla');
  }
  assert.equal(attempts,1,'fenced retries must not enter the atomic writer');
 }finally{mock.mock.restore();syncBuiltinESMExports();}
});
test('unbound atomic startup failure cleans partial temporary bytes and permits retry',async t=>{
 const f=await fixture(t,'dist/shared/utils/atomic-file.js',false,false),path=join(f.root,'public','meta.json');
 f.writer.writeFileAtomic(path,'original');
 const state=f.read(),names=fs.readdirSync(dirname(path)),write=fs.writeFileSync;
 const error=Object.assign(Error('injected unbound atomic startup ENOSPC'),{code:'ENOSPC'});let attempts=0;
 const mock=t.mock.method(fs,'writeFileSync',(target,content,...args)=>{
  if(String(target).startsWith(path+'.')&&String(target).endsWith('.tmp')){
   attempts++;write(target,content.slice(0,5),...args);throw error;
  }
  return write(target,content,...args);
 });
 syncBuiltinESMExports();
 try{
  for(let i=0;i<2;i++){
   assert.throws(()=>f.writer.writeFileAtomic(path,'replacement'),e=>e===error);
   assert.equal(fs.readFileSync(path,'utf8'),'original');
   assert.deepEqual(fs.readdirSync(dirname(path)),names);assert.deepEqual(f.read(),state);
  }
  assert.equal(attempts,2);
 }finally{mock.mock.restore();syncBuiltinESMExports();}
 f.writer.writeFileAtomic(path,'replacement');
 assert.equal(fs.readFileSync(path,'utf8'),'replacement');
 assert.deepEqual(fs.readdirSync(dirname(path)),names);assert.deepEqual(f.read(),state);f.port.healthy();
});
test('patched provider logger cannot swallow a partial write failure after a successful reservation',async t=>{
 const f=await fixture(t,'dist/core/logging/providerEventLogger.js');
 const logger=f.writer.createProviderEventLogger({enabled:true,logsDir:join(f.root,'public'),sessionId:'synthetic',runId:'synthetic-run'});
 const context={provider:'codex',providerModel:'synthetic-test',step:'test'},event={type:'synthetic',data:{value:1}};
 logger.logEvent(context,event);f.port.healthy();assert.equal(f.read().sequence,2);
 const append=fs.appendFileSync,error=Object.assign(Error('injected ENOSPC'),{code:'ENOSPC'});
 const mock=t.mock.method(fs,'appendFileSync',(path,content,options)=>{append(path,content.slice(0,5),options);throw error;});
 syncBuiltinESMExports();
 try{
  assert.throws(()=>logger.logEvent(context,event),e=>e===error);
  const state=f.read(),bytes=fs.readFileSync(logger.filepath);
  assert.equal(state.claims.at(-1).state,'FAILED');
  assert.throws(()=>logger.logEvent(context,event),e=>e===error);
  assert.deepEqual(f.read(),state);assert.deepEqual(fs.readFileSync(logger.filepath),bytes);
 }finally{mock.mock.restore();syncBuiltinESMExports();}
});
test('patched private writer settles nested creation, temporary content and append',async t=>{
 const f=await fixture(t,'dist/shared/utils/private-file.js'),path=join(f.root,'public','private.txt');
 f.writer.writePrivateFile(path,'first');f.port.healthy();
 f.writer.appendPrivateFile(path,' second');f.port.healthy();
 assert.equal(fs.readFileSync(path,'utf8'),'first second');
 const state=f.read();assert(state.claims.filter(c=>c.write).length>=3);
 assert.equal(state.claims.filter(c=>c.kind==='write-state'&&c.state==='SEALED').length,state.claims.filter(c=>c.write).length);
});
test('first private append and later append retain exact history without a separate empty-file grant',async t=>{
 const f=await fixture(t,'dist/shared/utils/private-file.js',true),path=join(f.root,'public','session.jsonl');
 f.writer.appendPrivateFile(path,'first\n');
 const first=f.read().claims.filter(c=>c.write);assert.equal(first.length,1);
 f.writer.appendPrivateFile(path,'second\n');
 const last=f.read().claims.filter(c=>c.write).at(-1);
 assert.deepEqual(Buffer.concat([...f.history.readVersion(first[0].id)]),Buffer.from('first\n'));
 assert.deepEqual(Buffer.concat([...f.history.readBefore(last.id)]),Buffer.from('first\n'));
 assert.deepEqual(Buffer.concat([...f.history.readVersion(last.id)]),fs.readFileSync(path));
 f.port.healthy();
});
test('patched rollback charges restored snapshot and refuses oversized restore before write',async t=>{
 const f=await fixture(t,'dist/core/workflow/engine/instruction-build-transaction.js'),path=join(f.root,'public','snapshot');
 fs.writeFileSync(path,'original');const tx=new f.writer.InstructionBuildTransaction();tx.recordSnapshotWrite(path);
 fs.writeFileSync(path,'replacement');tx.rollback();assert.equal(fs.readFileSync(path,'utf8'),'original');assert.equal(f.read().sequence,2);
 const tx2=new f.writer.InstructionBuildTransaction();fs.writeFileSync(path,'x'.repeat(8*1024**2));tx2.recordSnapshotWrite(path);
 fs.writeFileSync(path,'keep');assert.throws(()=>tx2.rollback(),/public phase quota/);assert.equal(fs.readFileSync(path,'utf8'),'keep');
});
test('patched snapshot writer charges the actual snapshot before publication',async t=>{
 const f=await fixture(t,'dist/core/workflow/engine/StepExecutor.js'),directory=join(f.root,'public');
 const invoke=(content,name)=>f.writer.StepExecutor.prototype.writeSnapshot.call({deps:{getCwd:()=>f.root}},content,directory,name);
 invoke('actual snapshot','one.md');assert.equal(f.read().sequence,2);
 assert.throws(()=>invoke('x'.repeat(8*1024**2),'two.md'),/public phase quota/);assert(!fs.existsSync(join(directory,'two.md')));
});
test('patched report inheritance charges copied content and diagnostic; refusal cannot copy',async t=>{
 const f=await fixture(t,'dist/core/workflow/report-inheritance.js');
 const runs=join(f.root,'public'),old=join(runs,'20261115000000-aaaaaaaa','reports'),target=join(runs,'20261115000001-bbbbbbbb','reports');
 fs.mkdirSync(old,{recursive:true});fs.writeFileSync(join(old,'review.md'),'real report');
 const options={cwd:f.root,runsDirectory:runs,sourceRunSlug:'20261115000000-aaaaaaaa',currentRunSlug:'20261115000001-bbbbbbbb',
  targetReportDirectory:target,reviewReportNames:['review.md']};
 const result=f.writer.inheritReviewReports(options);assert.equal(result.status,'copied',JSON.stringify(result));
 f.writer.writeReviewReportInheritanceDiagnostic(options,result);
 const state=f.read(),grants=state.claims.filter(c=>c.write);
 assert.equal(state.sequence,8);
 assert.deepEqual(grants.map(c=>c.operation),['directory','directory','replace','replace']);
 assert.deepEqual(grants.slice(0,2).map(c=>[c.bytes,c.objects]),[[81920,13],[81920,13]]);
 assert.equal(state.claims.filter(c=>c.kind==='write-state'&&c.state==='SEALED').length,4);
 assert.equal(fs.readFileSync(join(target,'review.md'),'utf8'),'real report');
 // Exhaust the remaining phase without publishing anything, then invoke the
 // real copy body. Its caught error must still poison the worker's quota port.
 const remaining=8*1024**2-f.read().used.provider-65536;
 f.port.perform(join(target,'unused'),'x'.repeat(remaining),'replace',()=>fs.writeFileSync(join(target,'unused'),'x'.repeat(remaining)));
 fs.writeFileSync(join(old,'next.md'),'next');
 const refused=f.writer.inheritReviewReports({...options,reviewReportNames:['next.md']});assert.equal(refused.status,'unavailable');
 assert(!fs.existsSync(join(target,'next.md')));assert.throws(()=>f.port.healthy(),/public phase quota/);
});
test('patched atomic and provider writers retain prior versions through the history port',async t=>{
 for(const path of ['dist/shared/utils/atomic-file.js','dist/core/logging/providerEventLogger.js']){
  const f=await fixture(t,path,true);let file,write;
  if(path.endsWith('/atomic-file.js')){
   file=join(f.root,'public','session.json');write=value=>f.writer.writeFileAtomic(file,JSON.stringify({session:value}));
  }else{
   const logger=f.writer.createProviderEventLogger({enabled:true,logsDir:join(f.root,'public'),sessionId:'synthetic',runId:'synthetic-run'});
   file=logger.filepath;write=value=>logger.logEvent({provider:'codex',providerModel:'synthetic-test',step:'test'},{type:'synthetic',data:{value}});
  }
  write('first');const first=fs.readFileSync(file),a=f.read().claims.filter(c=>c.history).at(-1);
  write('second');const second=fs.readFileSync(file),b=f.read().claims.filter(c=>c.history).at(-1);
  assert.deepEqual(Buffer.concat([...f.history.readVersion(a.id)]),first);
  assert.deepEqual(Buffer.concat([...f.history.readBefore(b.id)]),first);
  assert.deepEqual(Buffer.concat([...f.history.readVersion(b.id)]),second);
  f.port.healthy();
 }
});
