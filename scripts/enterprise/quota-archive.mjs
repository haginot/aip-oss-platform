// Copy public immutable quota objects through another reserved object store.
// A snapshot is a byte-preservation record, never retirement or launch authority.
// Source and destination ports must already be bound to their actual owner and
// capacity journals. No raw provider session or arbitrary directory is walked.
import assert from 'node:assert/strict';
import {join,basename} from 'node:path';
import {createHash} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';
import {createOwnerHistoryReader} from '../native-controls/owner-history.mjs';
import {validateQuotaRuntimeRecord} from '../native-controls/runtime-record-quota.mjs';
import {publishQuotaManifest,decodeQuotaManifest} from './quota-manifest.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const encode=v=>Buffer.from(JSON.stringify(v)+'\n');
export const quotaArchiveLimits=Object.freeze({objectBytes:16*1024**2,rawBytes:512*1024**2,storedBytes:128*1024**2,entries:4096,manifestBytes:4*1024**2});
const publicName=/^(?:owner-history-[a-f0-9]{64}\.blob|payload-object-[a-f0-9]{64}-(?:raw|gzip)\.blob|(?:phase-[a-f0-9]{64}|runtime-[a-f0-9-]+|quota-[a-f0-9-]+(?:-terminal)?|payload-[a-zA-Z0-9_-]+)\.json)$/;
const exact=(v,keys)=>assert.deepEqual(Object.keys(v).sort(),keys.sort(),'quota archive fields');
const digest=v=>assert.match(v,/^[a-f0-9]{64}$/,'quota archive digest');
function extent(n,max){assert(Number.isSafeInteger(n)&&n>=0&&n<=max,'quota archive extent');}
function objectName(sha){digest(sha);return 'quota-archive-'+sha+'.blob';}
function select(state,directory,runtimeRecords=false){
 if(!runtimeRecords)assert(!state.claims.some(c=>c.history?.schemaVersion===2),'shared history requires current archive version');
 const objects=state.claims.filter(c=>c.object);assert(objects.length<=quotaArchiveLimits.entries,'quota archive entry count');
 const seen=new Set();let bytes=0;
 for(const c of objects){
  const o=c.object;
  const parent=state.claims.find(p=>p.id===c.parentId&&p.kind==='bytes'&&!p.object);
  if(c.kind==='object-allocation'){
   assert(parent&&parent.class===c.class&&parent.iteration===c.iteration,'archive object parent missing');
   if(c.class==='provider'){
    assert(parent.scope==='public'&&parent.history,'archive history must be public');
    assert.match(basename(o.path),/^owner-history-[a-f0-9]{64}\.blob$/);
   }else{
    assert.equal(c.class,'payload','private archive allocation');
    assert.match(basename(o.path),/^payload-object-[a-f0-9]{64}-(raw|gzip)\.blob$/);
   }
  }else if(runtimeRecords&&c.scope==='runtime'){
   assert(c.kind==='bytes'&&c.class==='source'&&!c.write&&!c.history&&c.phase===undefined,'invalid runtime archive class');
   assert.match(basename(o.path),/^runtime-[a-f0-9-]+\.json$/,'invalid runtime archive name');
  }else assert(c.kind==='bytes'&&c.class==='provider'&&c.scope==='public','private quota object cannot be archived');
  assert.equal(o.path,join(directory,basename(o.path)),'quota archive source directory');
  assert(publicName.test(basename(o.path)),'unclassified quota archive source');
  assert(!seen.has(o.path),'duplicate quota archive source');seen.add(o.path);
  assert.equal(o.pathSha256,hash(o.path));digest(o.contentSha256);extent(o.contentBytes,quotaArchiveLimits.objectBytes);
  bytes+=o.contentBytes;extent(bytes,quotaArchiveLimits.rawBytes);
  const terminal=state.claims.filter(p=>p.kind==='object-state'&&p.grantId===c.id).at(-1);
  assert.equal(terminal?.state,'SEALED','unresolved quota archive source');
 }
 return objects;
}
export function captureQuotaArchive({binding,sourceDirectory,destinationDirectory,sourceRead,sourceStore,destinationStore,chunkedManifest=false}){
 assert.notEqual(sourceDirectory,destinationDirectory,'quota archive requires a distinct store');
 const state=sourceRead(),runtimeRecords=state.claims.some(c=>c.scope==='runtime'||c.history?.schemaVersion===2);
 const objects=select(state,sourceDirectory,runtimeRecords),entries=[];
 // Authenticate the new class before writing any copy. Historical v1 archives
 // keep their original provider/payload-only classifier.
 for(const c of objects.filter(c=>c.scope==='runtime')){
  assert.equal(basename(c.object.path),'runtime-'+binding.executionId+'.json','runtime archive execution');
  validateQuotaRuntimeRecord(sourceStore.read(c.object.path,{bytes:c.object.contentBytes,sha256:c.object.contentSha256}),binding);
 }
 const publicIds=new Set(state.claims.filter(c=>c.scope==='public'||c.class==='payload'||c.object).map(c=>c.id));
 const claims=state.claims.filter(c=>publicIds.has(c.id)||publicIds.has(c.grantId));
 createOwnerHistoryReader({read:()=>({claims}),chunk:c=>sourceStore.read(join(sourceDirectory,`owner-history-${c.sha256}.blob`),c)}).verifyAll();
 let storedBytes=0;
 // These writes use the existing nonrefundable grant/WRITING/SEALED protocol.
 // A failure retains every completed/partial destination object and its claim.
 for(const c of objects){
  const raw=sourceStore.read(c.object.path,{bytes:c.object.contentBytes,sha256:c.object.contentSha256});
  assert.equal(raw.length,c.object.contentBytes);assert.equal(hash(raw),c.object.contentSha256);
  const compressed=gzipSync(raw),codec=compressed.length<raw.length?'gzip':'raw',stored=codec==='gzip'?compressed:raw;
  storedBytes+=stored.length;extent(storedBytes,quotaArchiveLimits.storedBytes);
  const storedSha256=hash(stored),path=objectName(storedSha256);
  destinationStore.publish(join(destinationDirectory,path),stored);
  assert.deepEqual(destinationStore.read(join(destinationDirectory,path),{bytes:stored.length,sha256:storedSha256}),stored,'quota archive destination readback');
  entries.push({original:c.object.path,grantId:c.id,bytes:raw.length,sha256:hash(raw),path,codec,storedBytes:stored.length,storedSha256});
 }
 assert.deepEqual(sourceRead(),state,'quota source changed during archive');
 // Re-read source bytes as well as its journal before committing the manifest.
 for(const c of objects)sourceStore.read(c.object.path,{bytes:c.object.contentBytes,sha256:c.object.contentSha256});
 const manifest={schemaVersion:runtimeRecords?3:1,purpose:'PUBLIC_QUOTA_COPY_NOT_RETIREMENT',binding,
  source:{directory:sourceDirectory,sequence:state.sequence,head:state.previous},claims,entries};
 return publishQuotaManifest(manifest,destinationDirectory,destinationStore,{chunked:chunkedManifest});
}
// The expected hash/binding must come from an independently retained reference.
// This explicit offline reader never makes the live inode verifier fall back.
export function readQuotaArchive(raw,expectedSha256,expectedBinding,readStored){
 extent(raw.length,quotaArchiveLimits.manifestBytes);digest(expectedSha256);assert.equal(hash(raw),expectedSha256,'quota archive manifest changed');
 if([2,4].includes(JSON.parse(raw).schemaVersion)){
  assert.deepEqual(JSON.parse(raw).header?.binding,expectedBinding,'quota archive execution binding');
  raw=decodeQuotaManifest(raw,readStored);
 }
 const m=JSON.parse(raw);exact(m,['schemaVersion','purpose','binding','source','claims','entries']);
 assert([1,3].includes(m.schemaVersion),'quota archive version');assert.equal(m.purpose,'PUBLIC_QUOTA_COPY_NOT_RETIREMENT');
 assert.deepEqual(m.binding,expectedBinding,'quota archive execution binding');
 exact(m.source,['directory','sequence','head']);assert(m.source.directory.startsWith('/'));extent(m.source.sequence,1000000);if(m.source.head!==null)digest(m.source.head);
 assert(Array.isArray(m.entries)&&m.entries.length<=quotaArchiveLimits.entries);const entries=new Map(),stored=new Map();let total=0,packed=0;
 assert(Array.isArray(m.claims)&&m.claims.length<=1000000,'quota archive claims');
 const objects=select({claims:m.claims},m.source.directory,m.schemaVersion===3);
 assert.equal(objects.length,m.entries.length,'quota archive object coverage');
 for(const e of m.entries){
  exact(e,['original','grantId','bytes','sha256','path','codec','storedBytes','storedSha256']);
  assert.equal(e.original,join(m.source.directory,basename(e.original)));assert(publicName.test(basename(e.original)));
  assert(!entries.has(e.original),'duplicate archive mapping');digest(e.sha256);digest(e.storedSha256);
  const grant=objects.find(c=>c.id===e.grantId);assert(grant,'quota archive grant missing');
  assert.equal(grant.object.path,e.original);assert.equal(grant.object.contentBytes,e.bytes);assert.equal(grant.object.contentSha256,e.sha256);
  assert.equal(e.path,objectName(e.storedSha256));assert(['raw','gzip'].includes(e.codec));
  extent(e.bytes,quotaArchiveLimits.objectBytes);extent(e.storedBytes,e.bytes);if(e.codec==='gzip')assert(e.storedBytes>0);
  if(e.codec==='raw'){assert.equal(e.storedBytes,e.bytes);assert.equal(e.storedSha256,e.sha256);}
  total+=e.bytes;packed+=e.storedBytes;extent(total,quotaArchiveLimits.rawBytes);extent(packed,quotaArchiveLimits.storedBytes);
  const format={codec:e.codec,bytes:e.bytes,sha256:e.sha256,storedBytes:e.storedBytes};
  if(stored.has(e.path))assert.deepEqual(stored.get(e.path),format,'conflicting archive encoding');else stored.set(e.path,format);
  entries.set(e.original,e);
 }
 const reader={manifest:m,read(original,expected){
  const e=entries.get(original);assert(e,'missing exact quota archive mapping');
  assert.equal(e.bytes,expected.bytes);assert.equal(e.sha256,expected.sha256,'unexpected quota archive content');
  const b=readStored(e.path,{bytes:e.storedBytes,sha256:e.storedSha256});assert.equal(b.length,e.storedBytes);assert.equal(hash(b),e.storedSha256);
  const value=e.codec==='raw'?b:gunzipSync(b,{maxOutputLength:e.bytes+1});assert.equal(value.length,e.bytes);assert.equal(hash(value),e.sha256,'quota archive raw readback');return value;
 }};
 reader.history=createOwnerHistoryReader({read:()=>({claims:m.claims}),
  chunk:c=>reader.read(join(m.source.directory,`owner-history-${c.sha256}.blob`),c)});
 reader.history.verifyAll();
 for(const c of objects.filter(c=>c.scope==='runtime')){
  assert.equal(basename(c.object.path),'runtime-'+m.binding.executionId+'.json','runtime archive execution');
  validateQuotaRuntimeRecord(reader.read(c.object.path,{bytes:c.object.contentBytes,sha256:c.object.contentSha256}),m.binding);
 }
 return reader;
}
