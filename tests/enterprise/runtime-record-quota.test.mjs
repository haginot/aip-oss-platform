// Real runtime metadata and real journal; isolated authority, not launch approval.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {describeRuntime} from '../../scripts/native-controls/describe-runtime.mjs';
import {encodeRuntimeRecord,decodeRuntimeRecord} from '../../scripts/native-controls/runtime-record.mjs';
import {createQuotaObjectStore} from '../../scripts/native-controls/quota-object.mjs';
import {createRuntimeRecordStore} from '../../scripts/native-controls/runtime-record-quota.mjs';
import {createQuotaCopy} from '../../scripts/native-controls/quota-copy.mjs';
import {readQuotaArchive} from '../../scripts/enterprise/quota-archive.mjs';
import {provisionQuotaHeadAt,readAnchoredQuotaAt,reserveAnchoredQuotaAt} from '../../scripts/native-controls/quota-head.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const runtime=describeRuntime(fs.realpathSync('node_modules/takt'));
function fixture(t){
 const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'runtime-record-quota-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const n of ['events','claims','head'])fs.mkdirSync(join(root,n),{mode:0o700});
 const binding={stateId:'state',taskId:'task',generation:1,executionId:'abcdef',runSlug:'run',profileSha256:'a'.repeat(64),runtimeSha256:hash(JSON.stringify(runtime))};
 const genesis={profileSha256:binding.profileSha256},external=join(root,'external');provisionQuotaHeadAt(external,genesis);
 const args=[external,genesis,join(root,'claims'),join(root,'head'),binding];
 const read=()=>readAnchoredQuotaAt(...args),reserve=c=>reserveAnchoredQuotaAt(...args,c);
 const directory=join(root,'events'),path=join(directory,'runtime-abcdef.json');
 const record={schemaVersion:1,purpose:'CENTRAL_EXECUTION_RUNTIME',stateId:binding.stateId,taskId:binding.taskId,generation:1,
  executionId:binding.executionId,runId:binding.runSlug,project:root,global:root,pid:process.pid,processIdentity:{testOnly:true},runtime};
 const raw=Buffer.from(JSON.stringify(encodeRuntimeRecord(record))+'\n');
 const store=createRuntimeRecordStore({binding,directory,project:root,globalDirectory:root,read,reserve});
 return {root,directory,path,binding,read,reserve,record,raw,store};
}
test('actual full runtime metadata fits its declared storage class before phase zero',t=>{
 const f=fixture(t);
 t.diagnostic(JSON.stringify({purpose:'RUNTIME_RECORD_ONLY_NOT_LAUNCH',storedBytes:f.raw.length,runtimeBytes:Buffer.byteLength(JSON.stringify(runtime))}));
 f.store.publish(f.path,f.raw);
 assert.deepEqual(decodeRuntimeRecord(JSON.parse(fs.readFileSync(f.path))),f.record);
 assert.equal(f.read().used.provider,0);assert.equal(f.read().used.source,Math.ceil(f.raw.length/4096)*4096+65536);
 const before=f.read();assert(f.store.publish(f.path,f.raw).replayed);assert.deepEqual(f.read(),before);
 const publicStore=createQuotaObjectStore({read:f.read,reserve:f.reserve,authorize:()=>({class:'provider',scope:'public',phase:0,iteration:1})});
 assert.throws(()=>publicStore.publish(join(f.directory,'other.json'),f.raw),/public phase quota/);
 assert.deepEqual(f.read(),before);
});
test('wrong runtime, execution, project and arbitrary logs cannot spend the source allowance',async t=>{
 for(const fault of ['runtime','state','task','generation','execution','run','project','registry','logs','path'])await t.test(fault,t=>{
  const f=fixture(t),value=structuredClone(f.record);
  if(fault==='runtime')value.runtime.node.sha256='0'.repeat(64);
  if(fault==='execution')value.executionId='wrong';
  if(fault==='state')value.stateId='wrong';
  if(fault==='task')value.taskId='wrong';
  if(fault==='generation')value.generation++;
  if(fault==='run')value.runId='wrong';
  if(fault==='project')value.project=f.root+'/other';
  if(fault==='registry')value.global=f.root+'/other';
  const raw=fault==='logs'?Buffer.from('{"log":"arbitrary"}'):Buffer.from(JSON.stringify(encodeRuntimeRecord(value)));
  const before=f.read();assert.throws(()=>f.store.publish(fault==='path'?join(f.directory,'phase-other.json'):f.path,raw));
  assert.deepEqual(f.read(),before);assert.deepEqual(fs.readdirSync(f.directory),[]);
 });
});
test('copy rejects a source claim with a mismatched runtime before writing archive objects',t=>{
 const f=fixture(t),value={...f.record,runtime:{unbound:true}};
 // Explicit adversarial owner adapter: it bypasses the typed store, so the
 // archive must authenticate the content independently of its source claim.
 const store=createQuotaObjectStore({read:f.read,reserve:f.reserve,authorize:()=>({class:'source',scope:'runtime',iteration:1})});
 store.publish(f.path,Buffer.from(JSON.stringify(encodeRuntimeRecord(value))));
 const directory=join(f.root,'archive');fs.mkdirSync(directory,{mode:0o700});
 const copy=createQuotaCopy({binding:f.binding,sourceDirectory:f.directory,target:{directory,bytes:16*1024**2},
  read:f.read,reserve:f.reserve,verifyTarget:()=>{}});
 assert.throws(()=>copy.copy(),/executing manifest/);
 // The copy coordinator may durably retain its attempt anchor. It must never
 // publish the forged runtime as a completed archive or silently retry it.
 assert(!fs.readdirSync(directory).some(n=>n.startsWith('quota-archive-')));
 assert.throws(()=>copy.read());
});
test('source exhaustion and failed runtime publication remain fenced',async t=>{
 for(const fault of ['quota','partial'])await t.test(fault,t=>{
  const f=fixture(t);
  if(fault==='quota'){
   f.reserve({id:'occupied',kind:'bytes',class:'source',iteration:1,bytes:8*1024**3,objects:0});
   const before=f.read();assert.throws(()=>f.store.publish(f.path,f.raw),/quota exhausted source/);
   assert.deepEqual(f.read(),before);assert(!fs.existsSync(f.path));
  }else{
   const write=fs.writeFileSync;
   const mock=t.mock.method(fs,'writeFileSync',(path,raw,...args)=>{
    if(Buffer.isBuffer(raw)&&raw.equals(f.raw)){write(path,raw.subarray(0,10),...args);throw Error('injected runtime ENOSPC');}
    return write(path,raw,...args);
   });
   try{assert.throws(()=>f.store.publish(f.path,f.raw),/injected runtime ENOSPC/);}finally{mock.mock.restore();}
   const before=f.read();assert.equal(before.claims.at(-1).state,'FAILED');
   assert(fs.readdirSync(f.directory).some(p=>p.endsWith('.quota-writing')));
   assert.throws(()=>f.store.publish(f.path,f.raw),/incomplete or failed/);assert.deepEqual(f.read(),before);
  }
 });
});
test('runtime source record survives reserved copy and independent offline readback',t=>{
 const f=fixture(t);f.store.publish(f.path,f.raw);
 const directory=join(f.root,'archive');fs.mkdirSync(directory,{mode:0o700});
 const copy=createQuotaCopy({binding:f.binding,sourceDirectory:f.directory,target:{directory,bytes:16*1024**2},
  read:f.read,reserve:f.reserve,verifyTarget:()=>{}});
 const result=copy.copy(),before=f.read();assert.deepEqual(copy.read(),result);assert.deepEqual(f.read(),before);
 const raw=fs.readFileSync(join(directory,result.manifest.path));assert.equal(JSON.parse(raw).schemaVersion,3);
 const read=(path)=>fs.readFileSync(join(directory,path));
 const archive=readQuotaArchive(raw,result.manifest.sha256,f.binding,read);
 fs.renameSync(f.directory,f.directory+'.unavailable');
 assert.deepEqual(archive.read(f.path,{bytes:f.raw.length,sha256:hash(f.raw)}),f.raw);
 assert.deepEqual(decodeRuntimeRecord(JSON.parse(archive.read(f.path,{bytes:f.raw.length,sha256:hash(f.raw)}))),f.record);
 const legacy=JSON.parse(raw);legacy.schemaVersion=1;const downgraded=Buffer.from(JSON.stringify(legacy));
 assert.throws(()=>readQuotaArchive(downgraded,hash(downgraded),f.binding,read),/private quota object/);
 const changed=JSON.parse(raw);changed.binding.runtimeSha256='0'.repeat(64);const changedRaw=Buffer.from(JSON.stringify(changed));
 assert.throws(()=>readQuotaArchive(changedRaw,hash(changedRaw),changed.binding,read),/executing manifest/);
});
