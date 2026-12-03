// Lossless storage for baseline payloads, never an approval or a cold-archive
// accounting transition. The original files are not removed by this module.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {dirname} from 'node:path';
import {gzipSync,gunzipSync} from 'node:zlib';
import {hash,confined} from './evidence.mjs';
import {storeBlob,inspectStoredBlob,baselineStore,bundleLimits,verifyBaselineBundle} from './retention.mjs';
import {readRetainedFile} from './retained-file.mjs';

export function baselineInventory(root,limits=bundleLimits,scope='inputs'){
 assert(['inputs','outputs'].includes(scope),'baseline bundle scope');
 for(const key of Object.keys(bundleLimits))assert(Number.isSafeInteger(limits[key])&&limits[key]>0&&limits[key]<=bundleLimits[key],'invalid bundle limit');
 const entries=[];let bytes=0;
 function walk(path){
  if(path==='evidence/enterprise'&&scope==='inputs')return;
  const absolute=confined(root,path),st=fs.lstatSync(absolute);
  if(st.isDirectory()){for(const name of fs.readdirSync(absolute).sort())walk(path+'/'+name);return;}
  assert(st.isFile()&&st.nlink===1,'baseline payload must be an unlinked regular file');
  assert(st.size<=limits.fileBytes,'baseline file exceeds reservation');bytes+=st.size;
  assert(bytes<=limits.rawBytes,'baseline snapshot exceeds reservation');
  entries.push({path,bytes:st.size});
 }
 walk('evidence');return {entries,bytes};
}
export function captureBaselineBundle(root,storeProject,limits=bundleLimits,scope='inputs'){
 if(scope==='outputs')assert(!confined(storeProject,baselineStore).startsWith(confined(root,'evidence')+'/'),'baseline store cannot capture itself');
 const before=baselineInventory(root,limits,scope);
 // Preflight the whole bounded set before publishing any object. Do not hide
 // capacity failures by exporting only a prefix or by truncating a payload.
 const store=confined(storeProject,baselineStore);let compressed=0;
 const payloads=before.entries.map(e=>{
  const raw=readRetainedFile(confined(root,e.path),{maxBytes:limits.fileBytes,bytes:e.bytes,label:'baseline payload'});
  const existing=inspectStoredBlob(store,raw,limits.compressedBytes);
  compressed+=existing?.compressedBytes??gzipSync(raw,{level:9}).length;assert(compressed<=limits.compressedBytes,'baseline compressed reservation exceeded');
  return {...e,sha256:hash(raw),raw};
 });
 assert.deepEqual(baselineInventory(root,limits,scope),before,'baseline set changed during capture');
 for(const e of payloads)assert.equal(hash(readRetainedFile(confined(root,e.path),{maxBytes:limits.fileBytes,bytes:e.bytes,label:'baseline payload'})),e.sha256,'baseline bytes changed during capture');
 fs.mkdirSync(store,{recursive:true});
 let remaining=limits.compressedBytes;
 const entries=payloads.map(e=>{const ref=storeBlob(store,e.raw,remaining);remaining-=ref.compressedBytes;return {original:e.path,...ref};});
 const bundle={schemaVersion:1,purpose:'BASELINE_PAYLOADS_NOT_APPROVAL',scope,store:baselineStore,entries,digest:hash(JSON.stringify(entries))};
 verifyBaselineBundle(storeProject,bundle);return bundle;
}
export function restoreBaselineBundle(storeProject,target,bundle){
 verifyBaselineBundle(storeProject,bundle);
 // Refuse foreign destinations before writing even the first payload.
 for(const e of bundle.entries){const path=confined(target,e.original);if(fs.existsSync(path)){
  const st=fs.lstatSync(path);assert(st.isFile()&&st.nlink===1,'foreign baseline destination type');
  assert.equal(hash(readRetainedFile(path,{maxBytes:e.bytes,label:'foreign baseline destination'})),e.sha256,'foreign baseline destination');
 }}
 for(const e of bundle.entries){
  const path=confined(target,e.original);if(fs.existsSync(path))continue;
  const packed=readRetainedFile(confined(storeProject,bundle.store+'/'+e.path),{maxBytes:e.compressedBytes,label:'baseline object'});assert.equal(hash(packed),e.compressedSha256,'baseline object changed');
  const raw=gunzipSync(packed,{maxOutputLength:e.bytes+1});assert.equal(hash(raw),e.sha256,'baseline readback');
  fs.mkdirSync(dirname(path),{recursive:true});fs.writeFileSync(path,raw,{flag:'wx',mode:0o600});
 }
 return bundle.entries.length;
}

export {baselineStore,bundleLimits,verifyBaselineBundle} from './retention.mjs';
