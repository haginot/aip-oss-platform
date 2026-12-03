// Lossless owner-side payload copies. This does not retire the original domain
// or prove producer quiescence. Partial copies remain charged and readable.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';
import {observePayload,payloadObservationLimits} from './payload-observation.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
export const payloadChunkBytes=8*1024**2;
const name=c=>`payload-object-${c.sha256}-${c.codec}.blob`;
const files=observation=>{
 let offset=0;
 return observation.entries.filter(e=>e.type==='file').map(e=>{
  const row={path:e.path,offset,bytes:e.bytes,sha256:e.sha256};offset+=e.bytes;return row;
 });
};
export function createPayloadArchive({domain,directory,has,read,publish}){
 function decode(c){
  const stored=read(join(directory,name(c)),c);
  assert.equal(stored.length,c.bytes);assert.equal(hash(stored),c.sha256);
  const raw=c.codec==='raw'?stored:gunzipSync(stored,{maxOutputLength:c.rawBytes});
  assert.equal(raw.length,c.rawBytes);assert.equal(hash(raw),c.rawSha256,'payload chunk readback');return raw;
 }
 function verify(manifest,observation){
  assert.deepEqual(Object.keys(manifest).sort(),['bytes','chunks','files','schemaVersion']);
  assert.equal(manifest.schemaVersion,1);assert.equal(manifest.bytes,observation.bytes);
  assert(manifest.bytes<=payloadObservationLimits.bytes,'payload archive bound');
  assert.deepEqual(manifest.files,files(observation),'payload archive file map changed');
  assert.equal(manifest.chunks.length,Math.ceil(manifest.bytes/payloadChunkBytes),'payload chunk count');
  let total=0,index=0,position=0,digest=createHash('sha256');
  const finishEmpty=()=>{
   while(index<manifest.files.length&&position===manifest.files[index].bytes){
    assert.equal(digest.digest('hex'),manifest.files[index].sha256,'payload file readback');
    index++;position=0;digest=createHash('sha256');
   }
  };
  finishEmpty();
  for(const c of manifest.chunks){
   assert.deepEqual(Object.keys(c).sort(),['bytes','codec','rawBytes','rawSha256','sha256']);
   assert(['raw','gzip'].includes(c.codec),'payload codec');
   for(const k of ['sha256','rawSha256'])assert.match(c[k],/^[a-f0-9]{64}$/);
   assert.equal(c.rawBytes,Math.min(payloadChunkBytes,manifest.bytes-total),'payload chunk extent');
   assert(Number.isSafeInteger(c.bytes)&&c.bytes>0&&c.bytes<=c.rawBytes,'payload stored bound');
   const raw=decode(c);
   let offset=0;
   while(offset<raw.length){
    assert(index<manifest.files.length,'payload extent outside file map');
    const n=Math.min(raw.length-offset,manifest.files[index].bytes-position);
    digest.update(raw.subarray(offset,offset+n));position+=n;offset+=n;finishEmpty();
   }
   total+=raw.length;
  }
  assert.equal(total,manifest.bytes);assert.equal(index,manifest.files.length,'payload files incomplete');
  return manifest;
 }
 return {verify,*readFile(manifest,observation,path){
  verify(manifest,observation);
  const file=manifest.files.find(f=>f.path===path);assert(file,'payload file missing');
  let offset=0;
  for(const c of manifest.chunks){
   const start=Math.max(file.offset-offset,0),end=Math.min(file.offset+file.bytes-offset,c.rawBytes);
   if(end>start)yield decode(c).subarray(start,end);
   offset+=c.rawBytes;
  }
 },capture(observation){
  assert.deepEqual(observePayload(domain),observation,'payload changed before archive');
  const manifest={schemaVersion:1,bytes:observation.bytes,files:files(observation),chunks:[]};
  const buffer=Buffer.alloc(payloadChunkBytes);let used=0;
  const flush=()=>{
   if(!used)return;
   const raw=buffer.subarray(0,used),gzip=gzipSync(raw),codec=gzip.length<raw.length?'gzip':'raw',stored=codec==='gzip'?gzip:raw;
   const c={codec,bytes:stored.length,sha256:hash(stored),rawBytes:raw.length,rawSha256:hash(raw)},path=join(directory,name(c));
   if(has(path))assert.deepEqual(read(path,c),stored,'payload reused object changed');
   else publish(path,stored);
   manifest.chunks.push(c);used=0;
  };
  for(const row of manifest.files){
   const fd=fs.openSync(join(domain.path,row.path),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
   try{
    const st=fs.fstatSync(fd),expected=observation.entries.find(e=>e.path===row.path);
    assert(st.isFile()&&st.nlink===1&&st.dev===expected.device&&st.ino===expected.inode&&st.size===row.bytes,'payload archive identity');
    let offset=0;const digest=createHash('sha256');
    while(offset<row.bytes){
     const n=fs.readSync(fd,buffer,used,Math.min(buffer.length-used,row.bytes-offset),offset);
     assert(n>0,'payload archive truncated');digest.update(buffer.subarray(used,used+n));offset+=n;used+=n;
     if(used===buffer.length)flush();
    }
    assert.equal(digest.digest('hex'),row.sha256,'payload changed during archive');
    const after=fs.fstatSync(fd);assert.equal(after.size,st.size);assert.equal(after.mtimeMs,st.mtimeMs);assert.equal(after.ctimeMs,st.ctimeMs);
   }finally{fs.closeSync(fd);}
  }
  flush();verify(manifest,observation);
  assert.deepEqual(observePayload(domain),observation,'payload changed after archive');
  return manifest;
 }};
}
