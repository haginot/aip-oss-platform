// Lossless bounded storage, not a reduced source inventory or a trust label.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gunzipSync,gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
const hash=b=>createHash('sha256').update(b).digest('hex');
export const frozenSourceLimits=Object.freeze({raw:64*1024**2,stored:8*1024**2});
export function packFrozenSource(raw){
 assert(raw.length<=frozenSourceLimits.raw,'frozen source raw bound');
 const packed=gzipSync(raw,{level:9});assert(packed.length<=frozenSourceLimits.stored,'frozen source stored bound');
 assert.deepEqual(gunzipSync(packed,{maxOutputLength:frozenSourceLimits.raw}),raw,'frozen source exact readback');
 return {packed,identity:{codec:'gzip',rawBytes:raw.length,sha256:hash(raw),storedBytes:packed.length,storedSha256:hash(packed)}};
}
export function readFrozenSource(path,identity){
 assert.equal(identity.codec,'gzip','frozen source codec');
 for(const [key,max] of [['rawBytes',frozenSourceLimits.raw],['storedBytes',frozenSourceLimits.stored]])
  assert(Number.isSafeInteger(identity[key])&&identity[key]>0&&identity[key]<=max,'frozen source bound');
 const s=fs.lstatSync(path);assert(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size===identity.storedBytes,'frozen source file');
 const packed=fs.readFileSync(path);assert.equal(hash(packed),identity.storedSha256,'frozen source packed hash');
 const raw=gunzipSync(packed,{maxOutputLength:identity.rawBytes});
 assert.equal(raw.length,identity.rawBytes);assert.equal(hash(raw),identity.sha256,'frozen source raw hash');return raw;
}
