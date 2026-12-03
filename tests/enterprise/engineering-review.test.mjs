import test from 'node:test';
import assert from 'node:assert/strict';
import {hash} from '../../scripts/enterprise/evidence.mjs';
import {engineeringReviewBindings,validateEngineeringReview} from '../../scripts/enterprise/engineering-review.mjs';
import {buildSessionKey} from '../../node_modules/takt/dist/core/workflow/session-key.js';
import {encode} from '../../scripts/enterprise/product-transaction.mjs';
import {capacityPolicyDigest} from '../../scripts/enterprise/capacity-policy.mjs';

// Synthetic protocol fixtures only; none is written as actual run authority.
function fixture(){
 const manifest={runtimeManifestSha256:'a'.repeat(64),upstreamManifestSha256:'b'.repeat(64),preparationRecipeSha256:'c'.repeat(64),bootstrapExecutables:{fixture:true},gateToolchain:{fixture:true},providerToolchain:{fixture:true},preparedDependencies:{fixture:true},executingRuntime:{fixture:true}};
 const qualification='d'.repeat(64),stack=[{workflow_ref:'fixture:fresh-entry'}];
 const context={identity:{workflow:'fresh-enterprise-entry-repair',stateId:'fixture-state',project:'/fixture/project',runSlug:'fixture-run',workflowRef:stack[0].workflow_ref,bundleDigest:'e'.repeat(64)},
  execution:{executionId:'fixture-execution',stateId:'fixture-state',runSlug:'fixture-run',runtimeDigest:manifest.runtimeManifestSha256},records:[],phaseResponses:[],sessions:{},steps:[],terminal:{runStatus:'completed',taskStatus:'completed'}};
 let report;
 for(const [n,name] of ['review-entry-scope','implement-entry','review-entry'].entries()){
  const definition={name,kind:'agent',edit:name==='implement-entry',allowGitCommit:false,sessionKey:'fixture-'+name,rules:[{next:n===0?'implement-entry':n===1?'review-entry':'COMPLETE'}],outputContracts:[{name:'review.md'}],
   capabilityProviderOptions:{claude:{allowedTools:['Read','Glob','Grep','Bash','WebSearch','WebFetch']},codex:{networkAccess:true},opencode:{allowedTools:['read','glob','grep','bash','websearch','webfetch'],networkAccess:true}}};
  const start={type:'step_start',step:name,iteration:n+2,workflow:context.identity.workflow,stack,provider:'codex',model:'gpt-6-astra',providerOptions:{codex:{reasoningEffort:'high'}}};
  const session='synthetic-'+name,key=buildSessionKey(definition,{provider:start.provider,model:start.model});context.sessions[key]=session;
  let content='synthetic phase content';
  if(name==='review-entry'){
   const att={schemaVersion:3,purpose:'FRESH_ENTRY_IMPLEMENTATION_REVIEW',scope:'ENTRY_RUNTIME_RETENTION_MILESTONE',verdict:'APPROVE',stateId:context.identity.stateId,project:context.identity.project,runSlug:context.identity.runSlug,workflowRef:context.identity.workflowRef,bundleDigest:context.identity.bundleDigest,executionId:context.execution.executionId,step:name,iteration:start.iteration,sessionKey:definition.sessionKey,providerSessionId:session,stack,...engineeringReviewBindings(manifest,qualification),unresolvedFindings:[]};
   content='```fresh-launch-attestation\n'+JSON.stringify(att)+'\n```';report=Buffer.from(content+'\n');
  }
  context.steps.push(definition);context.records.push(start);
  for(const phase of [1,2]){
   context.records.push({...start,type:'phase_complete',phase,status:'done',content});
   context.phaseResponses.push({...start,schemaVersion:1,purpose:'ENGINE_PHASE_RESPONSE',phase,status:'done',stateId:context.identity.stateId,runSlug:context.identity.runSlug,executionId:context.execution.executionId,providerSessionId:session,resumedFrom:phase===2?session:null,sessionKey:key,contentSha256:hash(content)});
  }
  context.records.push({...start,type:'step_complete',status:'done',matchedRuleIndex:0});
 }
 context.records.push({type:'workflow_complete'});
 return {context,manifest,qualification,report};
}
const validate=f=>validateEngineeringReview(f.context,f.manifest,f.qualification,()=>f.report,f.targetEvidence);
test('engineering review requires the complete independent terminal two-phase protocol',()=>{
 assert.equal(validate(fixture()).att.scope,'ENTRY_RUNTIME_RETENTION_MILESTONE');
});
function twoRuntimes(){
 const f=fixture();f.manifest.reviewRuntime={packageRoot:'/sealed-review',managedCodex:{fixture:'review SDK'},node:{sha256:'7'.repeat(64)}};
 Object.assign(f.context.execution,{runtimeDigest:hash(JSON.stringify(f.manifest.reviewRuntime)),recordSha256:'8'.repeat(64),taskId:'review-task',generation:0});
 f.targetEvidence={status:'ACTUAL_TARGET_EXECUTION_VERIFIED',runtimeManifestSha256:f.manifest.runtimeManifestSha256,proofManifestSha256:'9'.repeat(64)};
 const att=JSON.parse(f.report.toString().split('\n')[1]);
 Object.assign(att,{schemaVersion:4,...engineeringReviewBindings(f.manifest,f.qualification),currentCapacityPolicySha256:capacityPolicyDigest(2),
  reviewExecution:{runtimeManifestSha256:f.context.execution.runtimeDigest,runtimeRecordSha256:f.context.execution.recordSha256,
   managedSdkSha256:hash(encode(f.manifest.reviewRuntime.managedCodex)),executionId:f.context.execution.executionId,taskId:'review-task',generation:0},targetExecution:f.targetEvidence});
 const content='```fresh-launch-attestation\n'+JSON.stringify(att)+'\n```';f.report=Buffer.from(content+'\n');
 for(const r of f.context.records)if(r.step==='review-entry'&&r.type==='phase_complete')r.content=content;
 for(const p of f.context.phaseResponses)if(p.step==='review-entry')p.contentSha256=hash(content);
 return f;
}
test('schema 4 independently binds sealed reviewer and prospectively qualified target runtime',()=>{
 const f=twoRuntimes();assert.notEqual(f.context.execution.runtimeDigest,f.manifest.runtimeManifestSha256);
 assert.equal(validate(f).att.schemaVersion,4);
 for(const change of [f=>f.targetEvidence=undefined,f=>f.targetEvidence={...f.targetEvidence,runtimeManifestSha256:'0'.repeat(64)},
  f=>f.manifest.reviewRuntime.managedCodex={changed:true},f=>f.context.execution.recordSha256='0'.repeat(64),
  f=>f.context.execution.runtimeDigest=f.manifest.runtimeManifestSha256,f=>f.manifest.upstreamManifestSha256='0'.repeat(64),
  f=>f.manifest.providerToolchain={changed:true},f=>f.context.phaseResponses.pop(),f=>f.context.terminal.taskStatus='failed']){
  const bad=twoRuntimes();change(bad);assert.throws(()=>validate(bad));
 }
});
test('engineering review refuses foreign execution, stale inputs, failed gates and noncanonical reports',()=>{
 const mutations=[
  f=>f.context.phaseResponses.forEach(p=>p.executionId='forged'),
  f=>f.context.phaseResponses.pop(),
  f=>f.context.terminal.taskStatus='failed',
  f=>f.context.records.pop(),
  f=>f.context.records.push({type:'quality_gate_failed'}),
  f=>f.manifest.gateToolchain.changed=true,
  f=>f.manifest.providerToolchain.changed=true,
  f=>f.qualification='f'.repeat(64),
  f=>f.report=Buffer.from('different canonical report'),
  f=>f.context.steps.at(-1).edit=true,
  f=>f.context.execution.runtimeDigest='f'.repeat(64),
  f=>f.context.records.push({...f.context.records.find(r=>r.step==='implement-entry'&&r.type==='step_start'),iteration:5}),
 ];
 for(const mutate of mutations){const f=fixture();mutate(f);assert.throws(()=>validate(f));}
});
