// A new named control suite, not a fourth supplemental mapping and not an
// approval. Relocate only imports/fixture location so the same assertions run
// outside an enclosing disk image. Requires an explicit bounded host request.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {hash,parseTap} from '../../scripts/enterprise/evidence.mjs';
import {runSuiteProcess} from '../../scripts/enterprise/suite-process.mjs';
import {encode,publishExclusive} from '../../scripts/enterprise/product-transaction.mjs';
import {executableIdentity} from '../../scripts/enterprise/bootstrap-executables.mjs';
import {dynamicLibraryClosure} from '../../scripts/enterprise/executable-closure.mjs';
import {freshInputs} from '../../scripts/enterprise/fresh-inputs.mjs';
import {describeRuntime} from '../../scripts/native-controls/describe-runtime.mjs';
import {allocation as allocatedBytes,observeExportBudget} from '../../scripts/native-controls/export-budget.mjs';
import {readFrozenSource} from '../../scripts/native-controls/frozen-source.mjs';
const root=resolve(import.meta.dirname,'../..');
const [requestPath]=process.argv.slice(2);assert(requestPath&&process.argv.length===3,'quota-host.mjs REQUEST_JSON');
const requestRaw=fs.readFileSync(requestPath),request=JSON.parse(requestRaw);
assert.equal(request.purpose,'FROZEN_QUOTA_HOST_TEST_NOT_APPROVAL');
const readyRaw=fs.readFileSync(request.readyPath),ready=JSON.parse(readyRaw);
assert.equal(ready.purpose,'READY_FOR_QUOTA_DIAGNOSTIC_NOT_FINAL_QUALIFICATION');
assert.equal(ready.requestSha256,hash(requestRaw));
assert([undefined,'gzip'].includes(request.sourceManifestCodec),'unsupported frozen source codec');
const manifestRaw=request.sourceManifestCodec==='gzip'?readFrozenSource(request.sourceManifestPath,ready.sourceManifestStorage):fs.readFileSync(request.sourceManifestPath),manifest=JSON.parse(manifestRaw);
assert.equal(hash(manifestRaw),ready.sourceManifestSha256);
assert.equal(manifest.sourceProject,root,'host source directory changed');
assert.equal(request.sourceFiles,'sourceManifestPath.files','complete external source inventory required');
const commandPaths=[process.execPath,'/usr/bin/sandbox-exec','/usr/bin/hdiutil','/usr/bin/plutil','/bin/ps'];
const checkExecutables=()=>{
 assert.deepEqual(request.executables,commandPaths.map(executableIdentity),'host executable changed');
 assert.deepEqual(request.dynamicLibraries,dynamicLibraryClosure(commandPaths),'host executable dependency changed');
};
const checkSource=()=>{
 assert.deepEqual(describeRuntime(fs.realpathSync(join(root,'node_modules/takt'))),manifest.reviewRuntime,'sealed review runtime changed');
 assert.deepEqual(freshInputs(root,{verified:true,digest:manifest.runtimeManifestSha256}).entries,manifest.files,'frozen authored input set changed');
};
checkExecutables();checkSource();
const output=resolve(request.output),exportRoot=fs.realpathSync(request.exportRoot),domain=fs.realpathSync(request.domain);
assert(output.startsWith(exportRoot+'/')&&!output.startsWith(root+'/')&&!fs.existsSync(output),'new external quota output required');
assert(!exportRoot.startsWith(domain+'/'),'quota fixture must be outside engineering image');
assert.equal(request.exportBytes,128*1024**2);assert.equal(request.domainBytes,640*1024**2);
assert.equal(request.temporaryHostSubreservationBytes,72*1024**2);
assert.equal(request.minimumEngineeringFreeBytes,128*1024**2);
const recheck=async()=>{
 assert.deepEqual(fs.readFileSync(requestPath),requestRaw,'request changed');
 assert.deepEqual(fs.readFileSync(request.readyPath),readyRaw,'readiness changed');
 assert(fs.statfsSync(domain).blocks*fs.statfsSync(domain).bsize<=request.domainBytes);
 assert(fs.statfsSync(domain).bavail*fs.statfsSync(domain).bsize>=128*1024**2,'engineering reserve');
 assert(allocatedBytes(request.retainedPaths)+request.domainBytes+request.exportBytes<=20*1024**3,'aggregate capacity');
 observeExportBudget({exportRoot,output,backingImage:request.backingImage,domain,domainBytes:request.domainBytes,
  exportBytes:request.exportBytes,temporaryBytes:request.temporaryHostSubreservationBytes});
 for(const e of manifest.files){const raw=fs.readFileSync(join(root,e.path));assert.equal(raw.length,e.bytes);assert.equal(hash(raw),e.sha256,'frozen input changed '+e.path);}
};
await recheck();fs.mkdirSync(output);
const source=fs.readFileSync(join(root,'tests/native-controls/quota.test.mjs'),'utf8');
const relocated=source.replace(/from (['"])([^'"]+)\1/g,(whole,q,spec)=>{
 if(spec.startsWith('node:'))return whole;
 const target=spec==='./volume.mjs'?join(output,'volume.mjs'):resolve(root,'tests/native-controls',spec);
 return 'from '+JSON.stringify(pathToFileURL(target).href);
});
const volume=fs.readFileSync(join(root,'tests/native-controls/volume.mjs'),'utf8');
const anchor="import { fixture } from './helpers.mjs';";assert.equal(volume.split(anchor).length,2);
publishExclusive(output,'quota.test.mjs',Buffer.from(relocated));
publishExclusive(output,'volume.mjs',Buffer.from(volume.replace(anchor,"import {fixture} from './fixture.mjs';")));
publishExclusive(output,'fixture.mjs',Buffer.from("import fs from 'node:fs';import {join} from 'node:path';export const fixture=n=>fs.mkdtempSync(join("+JSON.stringify(output)+",n+'-'));\n"));
const result=await runSuiteProcess({argv:[process.execPath,'--test','--test-concurrency=1',join(output,'quota.test.mjs')],cwd:root,
 env:{PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR},stdout:'pipe',stderr:'pipe',captureLimit:4*1024**2,timeoutMs:180000,recheck});
publishExclusive(output,'stdout.tap',Buffer.from(result.stdoutBase64,'base64'));
publishExclusive(output,'stderr.log',Buffer.from(result.stderrBase64,'base64'));
let error=result.error?.message??null;try{await recheck();checkExecutables();checkSource();const tap=parseTap(result.stdout,[
 'hard quota covers detached direct writers, small files, sparse and incompressible data',
 'quota rejects inherited writable descriptors and a false mount before execution',
 'readonly gate replay validates current bytes and denies writes by detached descendants',
 'reserved diagnostic extent preserves the actual failure after APFS ENOSPC',
 'raw gate output hits real APFS ENOSPC and cannot seal as successful evidence']);assert.equal(tap.tests,5);}catch(e){error??=e.message;}
publishExclusive(output,'result.json',encode({purpose:request.purpose,requestSha256:hash(requestRaw),sourceSha256:hash(source),
 relocatedSha256:hash(relocated),originalAssertionsUnchanged:true,exitCode:result.status,signal:result.signal,supervision:result.supervision,capture:result.capture,error}));
if(result.status!==0||error||!result.supervision.cleanupConfirmed)process.exitCode=1;
