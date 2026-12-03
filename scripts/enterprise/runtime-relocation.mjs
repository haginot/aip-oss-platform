import assert from 'node:assert/strict';
import fs from 'node:fs';
import {describeRuntime} from '../native-controls/describe-runtime.mjs';
import {verifyFreshRuntime} from '../native-controls/fresh-runtime.mjs';
import {hash} from './evidence.mjs';
import {verifyProviderToolchain} from './provider-toolchain.mjs';

// Only the package root and the exact managed SDK generation may move. The
// original worker identity remains unchanged; this verifies a *new* runtime.
export function compareRuntimeRelocation(expected,actual){
 assert(expected.managedCodex&&actual.managedCodex,'managed SDK identity required');
 assert.equal(typeof expected.packageRoot,'string');assert.equal(typeof actual.packageRoot,'string');
 const normalized=structuredClone(actual);
 normalized.packageRoot=expected.packageRoot;
 assert.equal(actual.dependencies.filter(d=>d.root===actual.packageRoot).length,1,'single executing package required');
 normalized.dependencies=normalized.dependencies.map(d=>({...d,root:d.root===actual.packageRoot?expected.packageRoot:d.root})).sort((a,b)=>a.root.localeCompare(b.root,'en'));
 normalized.managedCodex.directory=expected.managedCodex.directory;
 assert.deepEqual(normalized,expected,'runtime bytes or unreviewed dependency location changed');
 return {originalRuntimeSha256:hash(JSON.stringify(expected)),executingRuntimeSha256:hash(JSON.stringify(actual)),
  package:{from:expected.packageRoot,to:actual.packageRoot},managedSdk:{from:expected.managedCodex.directory,to:actual.managedCodex.directory}};
}
export function verifyRelocatedRuntime(runtime,manifest){
 runtime=fs.realpathSync(runtime);
 assert.equal(hash(JSON.stringify(manifest.executingRuntime)),manifest.runtimeManifestSha256,'original runtime manifest changed');
 assert.equal(verifyFreshRuntime(runtime).digest,manifest.runtimePackageSha256,'executing package differs from reviewed bytes');
 const actual=describeRuntime(runtime);
 const result=compareRuntimeRelocation(manifest.executingRuntime,actual);
 verifyProviderToolchain(manifest.providerToolchain,actual);
 return result;
}
