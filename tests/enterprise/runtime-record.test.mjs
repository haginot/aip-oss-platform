import test from 'node:test';
import assert from 'node:assert/strict';
import {gzipSync} from 'node:zlib';
import {encodeRuntimeRecord,decodeRuntimeRecord} from '../../scripts/native-controls/runtime-record.mjs';
import {digest} from '../../scripts/native-controls/runtime-tree.mjs';
const record=()=>({schemaVersion:1,purpose:'CENTRAL_EXECUTION_RUNTIME',stateId:'fixture',taskId:'task',generation:1,
 executionId:'execution',runId:'run',project:'/fixture/project',global:'/fixture/global',pid:123,
 processIdentity:{startTime:'fixture'},runtime:{packageRoot:'/fixture/runtime',node:{sha256:'a'.repeat(64)},
 dependencies:Array.from({length:200},(_,n)=>({path:'pkg/file-'+n,sha256:'b'.repeat(64)}))}});
test('compressed runtime retains every identity field and complete runtime bytes; legacy remains unchanged',()=>{
 const value=record(),raw=JSON.stringify(value),encoded=encodeRuntimeRecord(value);
 assert.equal(encoded.schemaVersion,2);assert(!('runtime' in encoded));
 assert.deepEqual(decodeRuntimeRecord(encoded),value);assert.equal(JSON.stringify(value),raw);
 assert.equal(decodeRuntimeRecord(value),value);
 assert(Buffer.byteLength(JSON.stringify(encoded))<Buffer.byteLength(raw)/2);
});
test('corrupt, ambiguous, oversized and differently encoded runtime records are rejected',async t=>{
 const cases={hash:r=>r.runtimeBlob.sha256='0'.repeat(64),compressedHash:r=>r.runtimeBlob.compressedSha256='0'.repeat(64),
  bytes:r=>r.runtimeBlob.bytes++,bomb:r=>r.runtimeBlob.bytes=16,oversized:r=>r.runtimeBlob.bytes=65*1024**2,
  fractional:r=>r.runtimeBlob.bytes=1.5,base64:r=>r.runtimeBlob.data+='!',version:r=>r.schemaVersion=3,
  inline:r=>r.runtime={},extra:r=>r.runtimeBlob.unreviewed=true,encoding:r=>r.runtimeBlob.encoding='plain'};
 for(const [name,mutate] of Object.entries(cases))await t.test(name,()=>{const r=encodeRuntimeRecord(record());mutate(r);assert.throws(()=>decodeRuntimeRecord(r));});
});
test('truncated gzip and non-object runtime cannot be promoted to valid identity',()=>{
 const r=encodeRuntimeRecord(record()),truncated=Buffer.from(r.runtimeBlob.data,'base64').subarray(0,10);
 r.runtimeBlob.data=truncated.toString('base64');r.runtimeBlob.compressedSha256=digest(truncated);
 assert.throws(()=>decodeRuntimeRecord(r));
 const raw=Buffer.from('null'),compressed=gzipSync(raw);
 r.runtimeBlob={encoding:'gzip-base64',bytes:raw.length,sha256:digest(raw),compressedSha256:digest(compressed),data:compressed.toString('base64')};
 assert.throws(()=>decodeRuntimeRecord(r),/runtime object/);
});
