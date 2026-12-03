import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {gzipSync,gunzipSync} from 'node:zlib';
import {hash,confined} from './evidence.mjs';
import {readRetainedFile} from './retained-file.mjs';
const limit=128*1024**2;
// Prospective operator export preflight. Include every archive/manifest and
// operator record, directory allocation and reserved still-to-be-written data.
// This does not authorize export, mutate evidence or replace the operator cap.
export function calibrationExportAllocation(roots,{reservedBytes=0}={}){
 assert(Array.isArray(roots)&&roots.length>0);
 assert(Number.isSafeInteger(reservedBytes)&&reservedBytes>=0&&reservedBytes<=limit,'export overhead reservation');
 const identities=new Set();let logicalBytes=0,allocatedBytes=0,chargedAllocation=0,files=0,directories=0;
 function walk(path,unit){
  const st=fs.lstatSync(path);assert(st.isDirectory()||st.isFile(),'export regular file or directory required');
  const id=st.dev+':'+st.ino;assert(!identities.has(id),'overlapping export roots or hardlinks');identities.add(id);
  allocatedBytes+=st.blocks*512;
  chargedAllocation+=Math.max(st.isDirectory()?unit:0,Math.ceil(st.size/unit)*unit,st.blocks*512);
  if(st.isDirectory()){directories++;for(const name of fs.readdirSync(path))walk(join(path,name),unit);}
  else{assert(st.nlink===1&&st.size<32*1024**2,'export per-file reservation');files++;logicalBytes+=st.size;}
  assert(identities.size<=100000,'export entry reservation');
  assert(chargedAllocation+reservedBytes<=limit,'combined calibration/operator export reservation');
 }
 for(const root of roots)walk(root,Math.max(4096,fs.statfsSync(root).bsize));
 return {files,directories,logicalBytes,allocatedBytes,reservedBytes,chargedBytes:chargedAllocation+reservedBytes,limit};
}
export function calibrationReceiptAllocation(root){
 const st=fs.lstatSync(root),unit=Math.max(4096,fs.statfsSync(root).bsize);
 assert(st.isDirectory(),'physical calibration proof root');
 const roots=fs.readdirSync(root).filter(n=>!['chunks','manifests','working','dependencies'].includes(n)).map(n=>join(root,n));
 return Math.max(unit,Math.ceil(st.size/unit)*unit,st.blocks*512)+(roots.length?calibrationExportAllocation(roots).chargedBytes:0);
}
// Close a snapshot only after the producer has stopped. Include the root and
// empty directories, all earlier attempts and every physically present object.
export function calibrationProofAllocation(root) {
 if(!fs.existsSync(root))return {chargedBytes:0,files:[],directories:[]};
 const files=[],directories=[],unit=Math.max(4096,fs.statfsSync(root).bsize);
 let chargedBytes=0;
 function walk(path) {
  const absolute=join(root,path),st=fs.lstatSync(absolute);
  const charged=Math.max(st.isDirectory()?unit:0,Math.ceil(st.size/unit)*unit,st.blocks*512);
  chargedBytes+=charged;
  assert(chargedBytes<=limit,'calibration source proof reservation');
  const entry={path,dev:st.dev,ino:st.ino,bytes:st.size,mtimeMs:st.mtimeMs,ctimeMs:st.ctimeMs,charged};
  if(st.isDirectory()) {
   directories.push(entry);
   for(const name of fs.readdirSync(absolute).sort()) {
    if(!path && ['working','dependencies'].includes(name)) {
     assert(fs.lstatSync(join(root,name)).isDirectory(),'physical calibration source directory');continue;
    }
    walk(path?path+'/'+name:name);
   }
  }else{
   assert(st.isFile()&&st.nlink===1&&st.size<32*1024**2,'export per-file reservation');
   files.push({...entry,sha256:hash(readRetainedFile(absolute,{maxBytes:st.size}))});
  }
  assert(files.length+directories.length<=100000,'export entry reservation');
 }
 walk('');return {chargedBytes,files,directories};
}
const regular=p=>{const st=fs.lstatSync(p);assert(st.isFile()&&st.nlink===1,'independent regular calibration object required');return st;};
const absent=(pid,group=false)=>{try{process.kill(group?-pid:pid,0);return false;}catch(e){if(e.code==='ESRCH')return true;throw e;}};
function treeEntry(root,path,stat){
 return {path,dev:stat.dev,ino:stat.ino,mode:stat.mode,nlink:stat.nlink,size:stat.size,
  mtimeMs:stat.mtimeMs,ctimeMs:stat.ctimeMs,
  ...(stat.isSymbolicLink()?{target:fs.readlinkSync(join(root,path))}:{})};
}
function observeTree(root){
 const entries=[];
 function walk(path){
  const stat=fs.lstatSync(join(root,path));entries.push(treeEntry(root,path,stat));
  if(stat.isDirectory())for(const name of fs.readdirSync(join(root,path)).sort())walk(path+'/'+name);
 }
 walk('working');return entries;
}
export function packCalibrationWorking(root,owner,suites){
 const working=confined(root,'working'),st=fs.lstatSync(working);
 assert(st.isDirectory()&&!st.isSymbolicLink());assert.deepEqual({dev:st.dev,ino:st.ino},owner,'calibration working ownership changed');
 assert(suites.length>0,'no supervised calibration attempt');
 for(const s of suites){
  assert(s.supervision.cleanupConfirmed,'calibration children not quiescent');
  const pid=s.supervision.pid;assert(Number.isSafeInteger(pid)&&pid>1,'guardian identity missing');
  assert(absent(pid)&&absent(pid,true),'calibration guardian PID/group alive or reused');
 }
 const files=[],links=[],directories=[],tree=[];let bytes=0;
 function walk(rel){
  const p=join(root,rel),stat=fs.lstatSync(p);
  const entry=treeEntry(root,rel,stat);tree.push(entry);
  if(stat.isSymbolicLink()){
   assert.equal(rel,'working/node_modules','unexpected calibration symlink');links.push({path:rel,target:entry.target});return;
  }
  if(stat.isDirectory()){directories.push({path:rel,mode:stat.mode&0o777});for(const name of fs.readdirSync(p).sort())walk(rel+'/'+name);return;}
  regular(p);assert(bytes+stat.size<=64*1024**2,'calibration archive raw reservation');
  const raw=readRetainedFile(p,{maxBytes:64*1024**2-bytes,bytes:stat.size,label:'calibration payload'});bytes+=raw.length;
  files.push({path:rel,bytes:raw.length,sha256:hash(raw),mode:stat.mode&0o777,base64:raw.toString('base64')});
 }
 walk('working');
 const raw=Buffer.from(JSON.stringify({schemaVersion:1,purpose:'CALIBRATION_WORKING_BYTES_NOT_AUTHORITY',owner,files,links,directories}));assert(raw.length<=limit);
 const packed=gzipSync(raw,{level:9});assert(packed.length<=16*1024**2,'calibration compressed reservation');
 const capacity=fs.statfsSync(root);assert(capacity.bavail*capacity.bsize>=128*1024**2+packed.length,'calibration preservation reserve');
 const name=`working-${hash(raw)}.json.gz`,p=confined(root,name),fd=fs.openSync(p,'wx',0o400);
 try{fs.writeFileSync(fd,packed);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 const dir=fs.openSync(root,'r');try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
 const ref={path:name,sha256:hash(raw),bytes:raw.length,compressedSha256:hash(packed),compressedBytes:packed.length};
 const back=readCalibrationWorking(root,ref);
 for(const [name,raw] of back){assert.deepEqual(readRetainedFile(confined(root,name),{maxBytes:raw.length,label:'calibration readback'}),raw,'calibration readback differs from working bytes');}
 assert.deepEqual({dev:fs.lstatSync(working).dev,ino:fs.lstatSync(working).ino},owner,'working replaced before cleanup');
 for(const s of suites)assert(absent(s.supervision.pid)&&absent(s.supervision.pid,true),'new/reused producer before cleanup');
 // Existing payload equality alone misses new files, empty directories, link
 // retargeting and replacement with equal bytes. Refuse removal on any tree
 // change. This supplements, and never substitutes for, producer quiescence.
 assert.deepEqual(observeTree(root),tree,'calibration working tree changed before cleanup');
 // The immutable compressed payload is durable before removing this one owned
 // disposable source copy. No central state, authority or runtime is followed.
 fs.rmSync(working,{recursive:true});return ref;
}
export function readCalibrationWorking(root,ref){
 archiveBounds(ref);
 const p=confined(root,ref.path);assert.equal(regular(p).size,ref.compressedBytes,'compressed archive length');
 return readCalibrationWorkingBytes(readRetainedFile(p,{maxBytes:ref.compressedBytes,label:'compressed calibration archive'}),ref);
}
function archiveBounds(ref){
 assert(ref.bytes>0&&ref.bytes<=limit);
 assert(Number.isSafeInteger(ref.compressedBytes)&&ref.compressedBytes>0&&ref.compressedBytes<=16*1024**2,'compressed archive bound');
}
// The terminal export reader supplies authenticated bytes, never a relocated
// original path. This parser grants no authority and performs no extraction.
export function readCalibrationWorkingBytes(packed,ref){
 archiveBounds(ref);
 assert.equal(packed.length,ref.compressedBytes);assert.equal(hash(packed),ref.compressedSha256);
 const raw=gunzipSync(packed,{maxOutputLength:ref.bytes+1});assert.equal(raw.length,ref.bytes);assert.equal(hash(raw),ref.sha256);
 const value=JSON.parse(raw);assert.equal(value.schemaVersion,1);assert.equal(value.purpose,'CALIBRATION_WORKING_BYTES_NOT_AUTHORITY');
 const files=new Map();
 for(const e of value.files){
  assert(e.path.startsWith('working/')&&!e.path.split('/').includes('..')&&!files.has(e.path),'calibration path');
  const b=Buffer.from(e.base64,'base64');assert.equal(b.length,e.bytes);assert.equal(hash(b),e.sha256);files.set(e.path,b);
 }
 return files;
}
