// A source freeze is an observation, not an engineering or enterprise approval.
// One disposable next-runtime copy is removed by the proven native owner helper.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {runtime,reserveRuntime,identifyCopies} from './helpers.mjs';
import {prepareFreshRuntime} from '../../scripts/native-controls/fresh-runtime.mjs';
import {releaseSource,verifyReleaseSource} from '../../scripts/enterprise/release-source.mjs';
import {encode,publishExclusive} from '../../scripts/enterprise/product-transaction.mjs';
import {hash} from '../../scripts/enterprise/evidence.mjs';
const root=resolve(import.meta.dirname,'../..'),output=process.argv[2];
assert(output&&process.argv.length===3,'usage: node freeze-qualification.mjs NEW_OUTPUT_DIRECTORY');
test('record exact source and independently verified next-runtime identity without approval',()=>{
 assert(!fs.existsSync(output),'new freeze destination required');
 try{prepareFreshRuntime(reserveRuntime(runtime));}finally{identifyCopies();}
 const manifest=releaseSource(root,fs.realpathSync(runtime));verifyReleaseSource(root,fs.realpathSync(runtime),manifest);
 fs.mkdirSync(output,{recursive:true});const raw=encode(manifest);
 publishExclusive(output,'source.json',raw);
 publishExclusive(output,'index.json',encode({purpose:'FROZEN_SOURCE_OBSERVATION_NOT_APPROVAL',sourceRoot:root,
  sourceManifestSha256:hash(raw),sourceFiles:manifest.files.length,sourceBytes:manifest.files.reduce((s,e)=>s+e.bytes,0),
  targetPackageSha256:manifest.runtimePackageSha256,targetRuntimeSha256:manifest.runtimeManifestSha256,
  reviewRuntimeSha256:hash(JSON.stringify(manifest.reviewRuntime)),upstreamSha256:manifest.upstreamManifestSha256,
  targetPath:manifest.executingRuntime.packageRoot,targetIsOwnedDisposable:true,
  relocationVerifier:'scripts/enterprise/runtime-relocation.mjs',
  sourceInventoryExcludesOnlyDeclaredOutputs:true,enterpriseApproval:false}));
 console.log('Frozen source index: '+join(output,'index.json'));
});
