// Preparation selects an independently anchored terminal export by digest.
// The selector grants no authority and never supplies a context or session.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {resolve} from 'node:path';
import {readOperatorAuthority} from './operator-authority.mjs';
import {verifyRelocatedRuntime} from './runtime-relocation.mjs';
import {verifyDependencyTargets} from './prepared-dependencies.mjs';
import {preparationRecipe,sourceManifestPath} from './release-source.mjs';
import {hash} from './evidence.mjs';
import {freshInputs} from './fresh-inputs.mjs';
import {decodeSourceStorage} from '../native-controls/source-storage.mjs';

export function verifyPreparationSource(root,manifest){
 const current=freshInputs(root,{verified:true,digest:manifest.runtimeManifestSha256});
 assert.deepEqual(current.entries,manifest.files,'executing bootstrap source differs from reviewed source');
}

export function readPreparationAuthority(runtime,sourceManifestSha256){
 assert.equal(arguments.length,2,'preparation authority overrides forbidden');
 assert.match(sourceManifestSha256??'',/^[a-f0-9]{64}$/,'explicit reviewed source digest required');
 runtime=fs.realpathSync(runtime);
 const authority=readOperatorAuthority(sourceManifestSha256);
 const {manifest,manifestRaw,preparedFiles:files}=authority.source;
 assert.equal(hash(manifestRaw),sourceManifestSha256,'preparation source differs from anchor');
 assert.deepEqual(decodeSourceStorage(files.get(sourceManifestPath)),manifestRaw,'prepared source manifest differs');
 assert.deepEqual(manifest.preparationRecipe,preparationRecipe,'unrecognized preparation recipe');
 verifyRelocatedRuntime(runtime,manifest);
 verifyPreparationSource(resolve(import.meta.dirname,'../..'),manifest);
 const links=verifyDependencyTargets(runtime,manifest.preparedDependencies);
 for(const name of preparationRecipe.requiredDescriptors)
  assert(files.has('work/enterprise/fresh/'+name),'missing reviewed deployment descriptor '+name);
 const att=authority.review.att;
 assert.equal(att.upstreamManifestSha256,manifest.upstreamManifestSha256);
 const launch={schemaVersion:3,purpose:'FRESH_REGULAR_ENTERPRISE_LAUNCH',runtime,sourceManifestSha256,
  review:{project:att.project,runSlug:att.runSlug,iteration:att.iteration,reportSha256:authority.review.reportSha256}};
 return {authority,manifest,sourceRaw:manifestRaw,files,links,launch};
}
