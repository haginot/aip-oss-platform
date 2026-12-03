import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {hash,confined} from './evidence.mjs';
import {freshInputs} from './fresh-inputs.mjs';
import {currentContracts} from './fresh-plan.mjs';
import {verifyFreshRuntime} from '../native-controls/fresh-runtime.mjs';
import {describeRuntime} from '../native-controls/describe-runtime.mjs';
import {originalUpstream} from '../native-controls/patch.mjs';
import {runtimeTree} from '../native-controls/runtime-tree.mjs';
import {encode} from './product-transaction.mjs';
import {preparedDependencies} from './prepared-dependencies.mjs';
import {bootstrapExecutables} from './bootstrap-executables.mjs';
import {systemDirectoryRuntime} from './system-directory-runtime.mjs';
import {gateToolchain} from './gate-toolchain.mjs';
import {providerToolchain} from './provider-toolchain.mjs';
import {encodeSourceStorage} from '../native-controls/source-storage.mjs';
export const sourceManifestPath='evidence/fresh-release/source.json';
export const preparationRecipe=Object.freeze({schemaVersion:2,purpose:'FRESH_DETERMINISTIC_PREPARATION',sourceStorage:'gzip-base64-v1',
 workflow:'work/enterprise/fresh/enterprise-lifecycle.yaml',
 runtimeConfig:'work/enterprise/fresh-entry-design/runtime.proposed.yaml',
 scopeRevision:7,issues:231,inheritProgress:false,inheritApprovals:false,inheritQueue:false,
 requiredDescriptors:['provider.json','execution-envelope.json','capacity.json']});
export function releaseSource(root,runtime){
 const tree=verifyFreshRuntime(runtime),executing=describeRuntime(runtime),runtimeDigest=hash(JSON.stringify(executing));
 const source=freshInputs(root,{verified:true,digest:runtimeDigest}),contracts=currentContracts(root);
 const executables=bootstrapExecutables();
 const manifest={schemaVersion:1,purpose:'FRESH_ENTRY_RELEASE_SOURCE',sourceProject:fs.realpathSync(root),files:source.entries,
  planSha256:hash(encode(contracts.plan)),catalogSha256:hash(encode(contracts.catalog)),coverageSha256:hash(encode(contracts.coverage)),
  managementManifestSha256:hash(fs.readFileSync(join(root,'work/enterprise/management-input-20261113/manifest.json'))),
  githubCaptureSha256:hash(fs.readFileSync(join(root,'work/enterprise/github-open-20261113.json'))),
  preparationRecipe,preparationRecipeSha256:hash(encode(preparationRecipe)),
  runtimeManifestSha256:runtimeDigest,runtimePackageSha256:tree.digest,executingRuntime:executing,
  reviewRuntime:describeRuntime(fs.realpathSync(join(root,'node_modules/takt'))),
  upstreamManifestSha256:runtimeTree(originalUpstream()).digest,
  preparedDependencies:preparedDependencies(root,runtime),bootstrapExecutables:executables,directoryRuntime:systemDirectoryRuntime(),gateToolchain:gateToolchain(root,executables),
  providerToolchain:providerToolchain(executing),protectedFiles:contracts.plan.protectedFiles};
 manifest.preparedProjection=projectionInventory(projectionFiles(root,manifest));
 return manifest;
}
export function verifyReleaseSource(root,runtime,manifest){
 assert.deepEqual(manifest,releaseSource(root,runtime),'release source changed, including unknown authored files');return manifest;
}
// Pure recipe used by both staging and verification. No destination identity or
// review report is part of its own source hash.
export function projectionInventory(files){
 return [...files].map(([path,raw])=>({path,sha256:hash(raw),bytes:raw.length})).sort((a,b)=>a.path.localeCompare(b.path,'en'));
}
function projectionFiles(root,manifest){
 assert.equal(manifest.schemaVersion,1);assert.equal(manifest.purpose,'FRESH_ENTRY_RELEASE_SOURCE');
 assert.deepEqual(manifest.preparationRecipe,preparationRecipe);
 const files=new Map();
 for(const e of manifest.files){
  if(e.path==='.takt/tasks.yaml'||e.path==='work/enterprise/progress.json')continue;
  const raw=fs.readFileSync(confined(root,e.path));assert.equal(hash(raw),e.sha256);assert.equal(raw.length,e.bytes);files.set(e.path,raw);
 }
 const contracts=currentContracts(root);
 for(const [key,name] of [['plan','plan'],['catalog','backlog'],['coverage','coverage']])files.set(`work/enterprise/${name}.json`,encode(contracts[key]));
 const snapshot='work/enterprise/management-input-20261113/work/enterprise/';
 for(const name of ['scope-revision.json',...contracts.catalog.items.map(i=>'issues/'+i.id+'.md')])
  files.set('work/enterprise/'+name,fs.readFileSync(join(root,snapshot,name)));
 files.set('.takt/workflows/enterprise-lifecycle.yaml',fs.readFileSync(join(root,preparationRecipe.workflow)));
 files.set('.takt/runtime.yaml',fs.readFileSync(join(root,preparationRecipe.runtimeConfig)));
 files.set('.takt/tasks.yaml',Buffer.from('tasks: []\n'));
 const header='> FRESH PROJECT REVISION 7: 231 issues, 133 business use cases, 70 batches. '+
  'The current prospective contract and this regular run\'s independent review govern execution. '+
  '152 nominal + 80 repair + 4 handoff = 236 bounded steps. Astra/high; ordinary speed, fast=false, Ultrafast=false, concurrency=1. '+
  'GitHub destination: haginot/aip-oss-platform. Historical run IDs, proposed statuses and approvals below confer no current authority.\n\n';
 for(const name of ['DELIVERY.md','BATCH_REVIEW.md','FINALIZATION.md']){
  const from=name==='DELIVERY.md'?snapshot+name:'work/enterprise/fresh-entry-design/historical/work/enterprise/'+name;
  files.set('work/enterprise/'+name,Buffer.from(header+fs.readFileSync(join(root,from),'utf8')));
 }
 for(const e of manifest.protectedFiles)files.set(e.path,fs.readFileSync(confined(root,e.path)));
 return files;
}
export function preparedFiles(root,manifest){
 const files=projectionFiles(root,manifest);
 if(manifest.preparedProjection)assert.deepEqual(projectionInventory(files),manifest.preparedProjection,'reviewed preparation projection changed');
 files.set(sourceManifestPath,encodeSourceStorage(encode(manifest)));
 return files;
}
