// Isolated transport fixture. The small actual child below is not B00, a
// provider session, or acceptance evidence for any enterprise requirement.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {hash} from '../../../scripts/enterprise/evidence.mjs';
import {encode} from '../../../scripts/enterprise/product-transaction.mjs';
import {runSuiteProcess} from '../../../scripts/enterprise/suite-process.mjs';
import {recordCalibrationSuite,finalizeCalibration} from '../../../scripts/enterprise/retention-calibration.mjs';

export async function calibrationFixture(t,base={}){
 const free=fs.statfsSync(tmpdir());assert(free.bavail*free.bsize>128*1024**2+1024**2);
 const root=fs.mkdtempSync(join(tmpdir(),'calibration-proof-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const tap='TAP version 13\nok 1 - transport fixture child\n1..1\n# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n';
 const suite={id:'ISOLATED_TRANSPORT_ONLY',command:[process.execPath,'-e',`process.stdout.write(${JSON.stringify(tap)})`],requiredAssertions:['transport fixture child']};
 const plan={batches:[{id:'B00',issueIds:['fixture']}],issues:[{id:'fixture',children:[],suites:[suite]}]};
 const input=Buffer.from('isolated transport source\n');
 const preparedProjection=[{path:'fixture.txt',sha256:hash(input),bytes:input.length}];
 const manifest={files:[],runtimeManifestSha256:hash('isolated runtime'),bootstrapExecutables:{fixture:true},gateToolchain:{fixture:true},...base,
  planSha256:hash(encode(plan)),preparedProjection};
 const sourceDigest=hash(JSON.stringify({entries:manifest.files,runtimeDigest:manifest.runtimeManifestSha256}));
 const directory='working/suite-0';fs.mkdirSync(join(root,directory),{recursive:true});
 fs.writeFileSync(join(root,'working/fixture.txt'),input);
 const st=fs.statSync(join(root,'working'));
 const value={schemaVersion:2,purpose:'ENGINEERING_B00_RETENTION_CALIBRATION',status:'running',sourceDigest,
  runtimeDigest:manifest.runtimeManifestSha256,executionInputsDigest:hash(JSON.stringify({entries:preparedProjection,runtimeDigest:manifest.runtimeManifestSha256})),executables:manifest.bootstrapExecutables,
  toolchain:manifest.gateToolchain,materialization:{purpose:'ENGINEERING_ONLY_UNREGISTERED_NO_PROGRESS',sourceManifestSha256:hash(encode(manifest))},
  suites:[],incompleteSuite:{id:suite.id,directory,supervision:{cleanupConfirmed:false}}};
 const result=await runSuiteProcess({argv:suite.command,cwd:root,env:process.env,stdout:'pipe',stderr:'pipe',captureLimit:4096,timeoutMs:5000,recheck:async()=>{}});
 assert.equal(result.status,0);assert(result.supervision.cleanupConfirmed);
 recordCalibrationSuite(root,value,0,suite,result,()=>({inputsAfter:value.executionInputsDigest,sourceInputsAfter:sourceDigest}));
 finalizeCalibration(root,{dev:st.dev,ino:st.ino},value);assert.equal(value.status,'passed');
 const proofs=new Map(),put=(path,raw)=>{proofs.set(path,raw);return {path,bytes:raw.length,sha256:hash(raw)};};
 const proof={record:put('relocated/calibration.json',fs.readFileSync(join(root,'calibration.json'))),
  working:put('relocated/working.json.gz',fs.readFileSync(join(root,value.workingArchive.path)))};
 // Move exact bytes to another location, then remove only this owned completed
 // fixture. The reader cannot accidentally fall back to the original path.
 const destination=fs.mkdtempSync(join(tmpdir(),'calibration-readback-'));
 t.after(()=>fs.rmSync(destination,{recursive:true,force:true}));
 fs.mkdirSync(join(destination,'relocated'));
 for(const [path,raw] of proofs)fs.writeFileSync(join(destination,path),raw);
 fs.rmSync(root,{recursive:true});
 return {root,destination,manifest,plan,proof,proofs,put,read:path=>fs.readFileSync(join(destination,path))};
}
