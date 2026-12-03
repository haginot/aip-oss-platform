import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gzipSync,gunzipSync} from 'node:zlib';
import {hash} from '../../scripts/enterprise/evidence.mjs';
import {encode} from '../../scripts/enterprise/product-transaction.mjs';
import {validateCalibrationProof,calibrationSelector} from '../../scripts/enterprise/calibration-proof.mjs';
import {readCapacityCalibration} from '../../scripts/enterprise/capacity-calibration.mjs';
import {entryProofReferences,readEngineeringExport} from '../../scripts/enterprise/engineering-export.mjs';
import {entryQualificationParts} from '../../scripts/enterprise/entry-qualification.mjs';
import {calibrationFixture} from './fixtures/calibration-proof.mjs';

test('actual child calibration survives original removal with exact compressed readback',async t=>{
 const f=await calibrationFixture(t);
 assert(!fs.existsSync(f.root));
 const result=validateCalibrationProof(f.proof,f.manifest,f.plan,f.read);
 assert.equal(result.suites,1);assert(result.measuredRecordUpperBound>0);
 assert.equal(result.calibrationSha256,f.proof.record.sha256);
});
test('portable calibration rejects stale bindings, missing output, incomplete suites and rehashed corrupt archives',async t=>{
 const f=await calibrationFixture(t);
 const check=(proof=f.proof,manifest=f.manifest,plan=f.plan,read=p=>f.proofs.get(p))=>validateCalibrationProof(proof,manifest,plan,read);
 for(const field of ['planSha256','runtimeManifestSha256'])assert.throws(()=>check(f.proof,{...f.manifest,[field]:hash('wrong')}));
 assert.throws(()=>check(f.proof,f.manifest,{...f.plan,issues:[]}));
 assert.throws(()=>check(f.proof,f.manifest,f.plan,()=>undefined));
 for(const mutate of [v=>v.status='failed',v=>v.suites=[],v=>v.suites[0].exitCode=1,
  v=>v.suites[0].capture.complete=false,v=>v.suites[0].supervision.cleanupConfirmed=false,
  v=>v.suites[0].sourceInputsAfter='changed',v=>v.materialization.sourceManifestSha256=hash('stale'),
  v=>v.executables={},v=>v.toolchain={}]){
  const value=JSON.parse(f.proofs.get(f.proof.record.path));mutate(value);
  const raw=encode(value),record={...f.proof.record,sha256:hash(raw),bytes:raw.length};
  assert.throws(()=>check({...f.proof,record},f.manifest,f.plan,p=>p===record.path?raw:f.proofs.get(p)));
 }
 const record=JSON.parse(f.proofs.get(f.proof.record.path)),archive=JSON.parse(gunzipSync(f.proofs.get(f.proof.working.path)));
 archive.files=archive.files.filter(e=>!e.path.endsWith('stdout.tap'));
 const raw=encode(archive),packed=gzipSync(raw);
 Object.assign(record.workingArchive,{sha256:hash(raw),bytes:raw.length,compressedSha256:hash(packed),compressedBytes:packed.length});
 const r=encode(record),proof={record:{...f.proof.record,sha256:hash(r),bytes:r.length},working:{...f.proof.working,sha256:hash(packed),bytes:packed.length}};
 assert.throws(()=>check(proof,f.manifest,f.plan,p=>p===proof.record.path?r:packed),/file set changed/);
});
test('terminal manifest includes both calibration objects, rejects conflicting names and has no authority override',async t=>{
 const f=await calibrationFixture(t),e=f.proof.record;
 const value={schemaVersion:1,purpose:'FRESH_ENTRY_QUALIFICATION',calibration:f.proof,
  native:{history:[e],original:{stdout:e,stderr:e,result:e},supplemental:[]}};
 assert.deepEqual(entryProofReferences(value),[e,f.proof.working]);
 value.native.history=[{...e,sha256:hash('conflict')}];assert.throws(()=>entryProofReferences(value),/ambiguous proof/);
 assert.throws(()=>entryQualificationParts({schemaVersion:1,purpose:'FRESH_NATIVE_QUALIFICATION'}),/must include calibration/);
 assert.throws(()=>readCapacityCalibration(encode(f.manifest),{path:'local.json',sha256:e.sha256},f.plan),/terminal reviewed export/);
 assert.throws(()=>readCapacityCalibration(encode(f.manifest),calibrationSelector,f.plan,{}),/overrides forbidden/);
 assert.throws(()=>readCapacityCalibration(encode(f.manifest),calibrationSelector,f.plan));
 assert.throws(()=>readEngineeringExport('/absent','0'.repeat(64),true),/overrides forbidden/);
});
