// Lossless storage encoding only. Session, worker and current runtime authority
// must still be checked by the consumer; compression confers no approval.
import assert from 'node:assert/strict';
import {gzipSync,gunzipSync} from 'node:zlib';
import {digest} from './runtime-tree.mjs';
const rawLimit=64*1024**2,compressedLimit=16*1024**2;
const fields=['schemaVersion','purpose','stateId','taskId','generation','executionId','runId','project','global','pid','processIdentity'];
const keys=(value,expected)=>assert.deepEqual(Object.keys(value).sort(),[...expected].sort(),'runtime record fields');
export function encodeRuntimeRecord(record){
 assert.equal(record.schemaVersion,1);assert.equal(record.purpose,'CENTRAL_EXECUTION_RUNTIME');
 keys(record,[...fields,'runtime']);
 const raw=Buffer.from(JSON.stringify(record.runtime));assert(raw.length<=rawLimit,'runtime record raw limit');
 const compressed=gzipSync(raw);assert(compressed.length<=compressedLimit,'runtime record compressed limit');
 const {runtime,...identity}=record;
 return {...identity,schemaVersion:2,runtimeBlob:{encoding:'gzip-base64',bytes:raw.length,sha256:digest(raw),
  compressedSha256:digest(compressed),data:compressed.toString('base64')}};
}
export function decodeRuntimeRecord(record){
 assert.equal(record.purpose,'CENTRAL_EXECUTION_RUNTIME');
 // Existing inline records retain their original representation and validators.
 if(record.schemaVersion===1)return record;
 assert.equal(record.schemaVersion,2,'unsupported runtime record version');
 keys(record,[...fields,'runtimeBlob']);
 const blob=record.runtimeBlob;keys(blob,['encoding','bytes','sha256','compressedSha256','data']);
 assert.equal(blob.encoding,'gzip-base64');
 assert(Number.isSafeInteger(blob.bytes)&&blob.bytes>0&&blob.bytes<=rawLimit,'runtime record raw limit');
 assert(typeof blob.data==='string'&&blob.data.length<=4*Math.ceil(compressedLimit/3),'runtime record compressed limit');
 const compressed=Buffer.from(blob.data,'base64');
 assert.equal(compressed.toString('base64'),blob.data,'noncanonical runtime base64');
 assert.equal(digest(compressed),blob.compressedSha256,'compressed runtime digest');
 const raw=gunzipSync(compressed,{maxOutputLength:blob.bytes});
 assert.equal(raw.length,blob.bytes,'runtime record byte count');assert.equal(digest(raw),blob.sha256,'runtime record digest');
 const runtime=JSON.parse(raw);assert(runtime&&typeof runtime==='object'&&!Array.isArray(runtime),'runtime object required');
 assert.equal(JSON.stringify(runtime),raw.toString(),'noncanonical runtime JSON');
 const {runtimeBlob,...identity}=record;
 return {...identity,schemaVersion:1,runtime};
}
