import assert from 'node:assert/strict';
import {hash} from './evidence.mjs';
import {encode} from './product-transaction.mjs';
import {actualSession,completedOccurrence,completedTransition} from './fresh-authority.mjs';
import {validateReadonlyDefinition} from './approval.mjs';
import {capacityPolicy} from './retention.mjs';
import {capacityPolicyDigest} from './capacity-policy.mjs';

export function engineeringReviewBindings(manifest,qualificationManifestSha256){
 assert.match(qualificationManifestSha256,/^[a-f0-9]{64}$/);
 return {releaseSourceManifestSha256:hash(encode(manifest)),runtimeManifestSha256:manifest.runtimeManifestSha256,
  upstreamManifestSha256:manifest.upstreamManifestSha256,preparationRecipeSha256:manifest.preparationRecipeSha256,
  executableManifestSha256:hash(encode({bootstrap:manifest.bootstrapExecutables,gate:manifest.gateToolchain,provider:manifest.providerToolchain,
   dependencies:manifest.preparedDependencies,runtime:manifest.executingRuntime})),
  capacityPolicySha256:hash(encode(capacityPolicy)),qualificationManifestSha256};
}

// Accept only the terminal engineering milestone; the regular run still needs
// its own independent architecture and batch reviews. An archive consistency
// check alone cannot call this function an authenticated approval.
export function validateEngineeringReview(context,manifest,qualificationManifestSha256,readReport,targetEvidence){
 assert.equal(context.identity.workflow,'fresh-enterprise-entry-repair','wrong engineering workflow');
 const latest=context.records.filter(r=>r.type==='step_start'&&r.step==='review-entry').at(-1);
 assert(latest,'independent implementation review absent');
 const definition=context.steps.find(s=>s.name==='review-entry');validateReadonlyDefinition(definition,'engineering implementation reviewer');
 const occurrence=completedOccurrence(context,latest.step,latest.iteration,'fresh-launch-attestation');
 const {att,start}=occurrence;
 assert.equal(start.provider,'codex');assert.equal(start.model,'gpt-6-astra');assert.equal(start.providerOptions?.codex?.reasoningEffort,'high');
 const session=actualSession(context,start,definition);
 const builder=context.records.filter(r=>r.type==='step_start'&&r.step==='implement-entry'&&r.iteration<start.iteration).at(-1);
 assert(builder,'engineering implementation occurrence absent');
 assert.notEqual(session,actualSession(context,builder,context.steps.find(s=>s.name==='implement-entry')),'engineering self-review');
 const designReview=context.records.filter(r=>r.type==='step_start'&&r.step==='review-entry-scope'&&r.iteration<builder.iteration).at(-1);
 assert(designReview,'independent design review absent');
 const designSession=actualSession(context,designReview,context.steps.find(s=>s.name==='review-entry-scope'));
 assert.notEqual(designSession,actualSession(context,builder,context.steps.find(s=>s.name==='implement-entry')),'design review shares builder session');
 completedTransition(context,designReview,'implement-entry');
 completedTransition(context,start,'COMPLETE');
 assert.equal(definition.outputContracts?.length,1,'single canonical engineering report required');
 const raw=readReport(definition.outputContracts[0].name);
 assert(raw.toString()===occurrence.raw||raw.toString()===occurrence.raw+'\n','engineering report differs from phase 2');
 assert([3,4].includes(att.schemaVersion),'unsupported engineering review schema');
 const expected={schemaVersion:att.schemaVersion,purpose:'FRESH_ENTRY_IMPLEMENTATION_REVIEW',scope:'ENTRY_RUNTIME_RETENTION_MILESTONE',verdict:'APPROVE',
  stateId:context.identity.stateId,project:context.identity.project,runSlug:context.identity.runSlug,workflowRef:context.identity.workflowRef,
  bundleDigest:context.identity.bundleDigest,executionId:context.execution.executionId,step:start.step,iteration:start.iteration,
  sessionKey:definition.sessionKey,providerSessionId:session,stack:start.stack,...engineeringReviewBindings(manifest,qualificationManifestSha256)};
 for(const [key,value] of Object.entries(expected))assert.deepEqual(att[key],value,'engineering review '+key);
 assert.deepEqual(att.unresolvedFindings,[],'unresolved launch blockers');
 if(att.schemaVersion===3){
  assert.equal(context.execution.runtimeDigest,manifest.runtimeManifestSha256,'review worker differs from the reviewed executing runtime');
 }else{
  assert(manifest.reviewRuntime?.managedCodex,'review engine full identity absent');
  const digest=hash(JSON.stringify(manifest.reviewRuntime));
  assert.equal(context.execution.runtimeDigest,digest,'review engine differs from actual worker');
  assert.match(context.execution.recordSha256??'',/^[a-f0-9]{64}$/,'review worker record absent');
  assert.deepEqual(att.reviewExecution,{runtimeManifestSha256:digest,runtimeRecordSha256:context.execution.recordSha256,
   managedSdkSha256:hash(encode(manifest.reviewRuntime.managedCodex)),executionId:context.execution.executionId,
   taskId:context.execution.taskId,generation:context.execution.generation},'review execution binding');
  assert(targetEvidence?.status==='ACTUAL_TARGET_EXECUTION_VERIFIED','actual target execution qualification absent');
  assert.equal(targetEvidence.runtimeManifestSha256,manifest.runtimeManifestSha256,'qualified target differs');
  assert.deepEqual(att.targetExecution,targetEvidence,'target execution binding');
  assert.equal(att.currentCapacityPolicySha256,capacityPolicyDigest(2),'v7 capacity policy differs');
 }
 return {att,reportSha256:hash(raw),manifestSha256:expected.releaseSourceManifestSha256};
}
