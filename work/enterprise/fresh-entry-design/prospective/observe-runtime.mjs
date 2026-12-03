// Read-only observation of THIS engineering occurrence, not launch authority.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {currentContext} from '../../../../scripts/enterprise/context.mjs';
import {describeRuntime} from '../../../../scripts/native-controls/describe-runtime.mjs';
import {decodeRuntimeRecord} from '../../../../scripts/native-controls/runtime-record.mjs';
import {verifyFreshRuntime} from '../../../../scripts/native-controls/fresh-runtime.mjs';
const hash=raw=>createHash('sha256').update(raw).digest('hex');
const context=await currentContext(process.cwd(),{requireSession:false});
assert.equal(context.identity.stateId,'85920131-5bc4-47a5-90b1-b0b81e87e72d');
assert.equal(context.identity.runSlug,'20261113045321-0d46232f');
const path='/private/tmp/aip-fresh-WknXrH/v/write/global/state/projects/85920131-5bc4-47a5-90b1-b0b81e87e72d/events/runtime-d4647aa7-2732-43cd-8d10-5935c18eeea9.json';
const raw=fs.readFileSync(path),record=decodeRuntimeRecord(JSON.parse(raw));
const runtime=fs.realpathSync('node_modules/takt'),actual=describeRuntime(runtime);
assert.deepEqual(actual,record.runtime);
const full=verifyFreshRuntime(runtime);
console.log(JSON.stringify({purpose:'READ_ONLY_DESIGN_RUNTIME_OBSERVATION_NOT_APPROVAL',
 observedAt:new Date().toISOString(),record:{path,sha256:hash(raw)},
 stateId:context.identity.stateId,runSlug:context.identity.runSlug,
 workflowRef:context.identity.workflowRef,bundleDigest:context.identity.bundleDigest,
 step:context.step,iteration:context.iteration,executionId:record.executionId,
 provider:context.start.provider,model:context.start.model,providerOptions:context.start.providerOptions.codex,
 sessionPresent:!!context.providerSessionId,completedPhaseResponses:context.phaseResponses?.length??0,
 home:process.env.HOME,global:fs.realpathSync(process.env.HOME+'/.takt'),
 runtimePackage:runtime,runtimeDigest:full.digest,runtimeEntries:full.entries.length,
 workerRuntimeEqualsActual:true,declaredDependencyCount:actual.dependencies.length,
 runtimeIdentitySha256:hash(JSON.stringify(actual)),node:actual.node,
 managedCodex:{directory:actual.managedCodex.directory,digest:actual.managedCodex.manifest.digest},
 limitation:'Declared dependency walker does not yet bind all actual command/dynamic dependency closure; PE-06 remains.'},null,2));
