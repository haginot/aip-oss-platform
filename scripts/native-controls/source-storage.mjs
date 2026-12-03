// Storage encoding only. All authority compares the decoded original bytes;
// the envelope never supplies a review, runtime identity or trusted digest.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gzipSync,gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
const hash=b=>createHash('sha256').update(b).digest('hex');
const purpose='LOSSLESS_RELEASE_SOURCE_STORAGE';
export const sourceStorageLimits=Object.freeze({raw:64*1024**2,packed:8*1024**2,envelope:12*1024**2});
export function decodeSourceStorage(bytes){
 assert(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=sourceStorageLimits.raw,'source storage bound');
 const value=JSON.parse(bytes);
 if(value.purpose!==purpose)return bytes; // strict legacy readers keep their own schemas
 assert(bytes.length<=sourceStorageLimits.envelope,'source envelope bound');
 assert.deepEqual(Object.keys(value).sort(),['codec','data','packedBytes','packedSha256','purpose','rawBytes','rawSha256','schemaVersion']);
 assert.equal(value.schemaVersion,1);assert.equal(value.codec,'gzip-base64');
 assert(Number.isSafeInteger(value.rawBytes)&&value.rawBytes>0&&value.rawBytes<=sourceStorageLimits.raw,'source raw bound');
 assert(Number.isSafeInteger(value.packedBytes)&&value.packedBytes>0&&value.packedBytes<=sourceStorageLimits.packed,'source packed bound');
 assert(typeof value.data==='string'&&value.data.length<=Math.ceil(sourceStorageLimits.packed/3)*4,'source base64 bound');
 const packed=Buffer.from(value.data,'base64');
 assert.equal(packed.toString('base64'),value.data,'source encoding');assert.equal(packed.length,value.packedBytes);
 assert.equal(hash(packed),value.packedSha256,'source packed hash');
 const raw=gunzipSync(packed,{maxOutputLength:value.rawBytes});assert.equal(raw.length,value.rawBytes);
 assert.equal(hash(raw),value.rawSha256,'source raw hash');
 assert.notEqual(JSON.parse(raw).purpose,purpose,'nested source envelope');
 return raw;
}
export function encodeSourceStorage(raw){
 assert(Buffer.isBuffer(raw)&&raw.length>0&&raw.length<=sourceStorageLimits.raw,'source raw bound');
 assert.notEqual(JSON.parse(raw).purpose,purpose,'nested source envelope');
 const packed=gzipSync(raw,{level:9});assert(packed.length<=sourceStorageLimits.packed,'source packed bound');
 const bytes=Buffer.from(JSON.stringify({schemaVersion:1,purpose,codec:'gzip-base64',rawBytes:raw.length,
  rawSha256:hash(raw),packedBytes:packed.length,packedSha256:hash(packed),data:packed.toString('base64')})+'\n');
 assert(bytes.length<=sourceStorageLimits.envelope,'source envelope bound');
 assert.deepEqual(decodeSourceStorage(bytes),raw,'source exact readback');return bytes;
}
export function readSourceStorage(path){
 const before=fs.lstatSync(path);
 assert(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1&&before.size<=sourceStorageLimits.raw,'source storage file');
 assert.equal(fs.realpathSync(path),path,'source storage alias');
 const fd=fs.openSync(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  const s=fs.fstatSync(fd);assert.equal(s.dev,before.dev);assert.equal(s.ino,before.ino);
  const bytes=fs.readFileSync(fd),after=fs.fstatSync(fd);
  assert.equal(bytes.length,before.size);assert.equal(after.size,before.size);assert.equal(after.mtimeMs,before.mtimeMs);assert.equal(after.ctimeMs,before.ctimeMs);
  return decodeSourceStorage(bytes);
 }finally{fs.closeSync(fd);}
}
