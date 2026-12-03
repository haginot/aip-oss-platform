// Post-source calibration is authenticated by the terminal review's
// qualification hash. It is never inserted into its own source inventory.
import assert from 'node:assert/strict';
import {hash} from './evidence.mjs';
import {encode} from './product-transaction.mjs';
import {calibrationSuites,validateArchivedCalibration} from './retention-calibration.mjs';
import {openCalibrationChunks,calibrationChunkLimits} from './calibration-chunks.mjs';

export const calibrationSelector=Object.freeze({purpose:'TERMINAL_REVIEWED_CALIBRATION'});
export function calibrationReference(ref,maxBytes){
 assert.deepEqual(Object.keys(ref).sort(),['bytes','path','sha256']);
 assert(typeof ref.path==='string'&&!ref.path.includes('\\')&&ref.path.split('/').every(p=>p&&p!=='.'&&p!=='..'),'calibration proof path');
 assert(Number.isSafeInteger(ref.bytes)&&ref.bytes>0&&ref.bytes<=maxBytes,'calibration proof reservation');
 assert.match(ref.sha256,/^[a-f0-9]{64}$/,'calibration proof digest');
 return ref;
}
export function calibrationReferences(proof){
 const chunked=Object.hasOwn(proof,'chunks');
 assert.deepEqual(Object.keys(proof).sort(),chunked?['chunks','record','working']:['record','working']);
 const refs=[calibrationReference(proof.record,1024**2),calibrationReference(proof.working,16*1024**2)];
 if(chunked){
  assert(Array.isArray(proof.chunks)&&proof.chunks.length<=calibrationChunkLimits.entries);
  refs.push(...proof.chunks.map(e=>calibrationReference(e,calibrationChunkLimits.chunk+1024)));
  assert.equal(new Set(refs.map(e=>e.path)).size,refs.length,'duplicate calibration proof path');
  assert(refs.reduce((n,e)=>n+e.bytes,0)<=calibrationChunkLimits.stored,'aggregate calibration proof bound');
 }
 return refs;
}
export function validateCalibrationProof(proof,manifest,plan,readProof){
 const refs=calibrationReferences(proof),raws=refs.map(ref=>{
  const raw=readProof(ref.path);assert(Buffer.isBuffer(raw),'calibration object absent');
  assert.equal(raw.length,ref.bytes);assert.equal(hash(raw),ref.sha256,'calibration proof changed');return raw;
 });
 const value=JSON.parse(raws[0]);
 if(value.schemaVersion===3){
  assert(proof.chunks,'chunked calibration references absent');
  const objects=new Map(refs.map((e,n)=>[e.path,raws[n]]));
  const port=openCalibrationChunks(null,value.workingArchive,p=>p===value.workingArchive.path?raws[1]:objects.get(p)).verify();
  assert.deepEqual(proof.chunks.map(e=>({path:e.path,bytes:e.bytes,sha256:e.sha256})).sort((a,b)=>a.path.localeCompare(b.path,'en')),
   port.objects.map(e=>({path:e.path,bytes:e.storedBytes,sha256:e.storedSha256})).sort((a,b)=>a.path.localeCompare(b.path,'en')),'exact complete chunk set');
 }else assert(!proof.chunks,'legacy calibration cannot claim chunked proof');
 assert.equal(hash(encode(plan)),manifest.planSha256,'calibration plan differs from reviewed plan');
 assert.deepEqual(value.executables,manifest.bootstrapExecutables,'calibration executable identity');
 assert.deepEqual(value.toolchain,manifest.gateToolchain,'calibration gate identity');
 assert.equal(value.materialization?.purpose,'ENGINEERING_ONLY_UNREGISTERED_NO_PROGRESS');
 assert.equal(value.materialization.sourceManifestSha256,hash(encode(manifest)),'calibration source manifest changed');
 const sourceDigest=hash(JSON.stringify({entries:manifest.files,runtimeDigest:manifest.runtimeManifestSha256}));
 const measured=validateArchivedCalibration(value,{sourceDigest,runtimeDigest:manifest.runtimeManifestSha256,
  preparedProjection:manifest.preparedProjection,suites:calibrationSuites(plan)},raws[1],p=>readProof(p));
 return {...measured,calibrationSha256:refs[0].sha256,sourceManifestSha256:hash(encode(manifest))};
}
