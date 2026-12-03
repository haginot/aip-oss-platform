import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {currentContext} from './context.mjs';
import {hash,confined} from './evidence.mjs';
import {validateReadonlyDefinition} from './approval.mjs';
import {getGlobalConfigDir} from '../../node_modules/takt/dist/infra/config/paths.js';
import {resolveRegisteredProject,projectIdForCanonicalDirectory} from '../../node_modules/takt/dist/infra/config/global/projectRegistry.js';
import {resolveStatePaths} from '../../node_modules/takt/dist/core/execution/locations.js';
import {parseCentralTasks} from '../../node_modules/takt/dist/infra/task/centralStateRepository.js';
import {getProcessIdentity,sameProcessIdentity} from '../../node_modules/takt/dist/infra/task/process.js';
import {buildSessionKey} from '../../node_modules/takt/dist/core/workflow/session-key.js';
import {parse} from 'yaml';
import {verifyFreshRuntime} from '../native-controls/fresh-runtime.mjs';
import {decodeRuntimeRecord} from '../native-controls/runtime-record.mjs';
import {freshInputs} from './fresh-inputs.mjs';
import {validateCurrentPlan} from './fresh-plan.mjs';
import {verifyProviderToolchain} from './provider-toolchain.mjs';
import {validateWorkerQuota} from './quota-binding.mjs';
import {readSourceStorage} from '../native-controls/source-storage.mjs';
const read=p=>JSON.parse(fs.readFileSync(p));
export function block(content,label){
 const matches=[...content.matchAll(new RegExp('^```'+label+'\\r?\\n([\\s\\S]*?)^```\\s*$','gm'))];
 assert.equal(matches.length,1,`single ${label} required`);return JSON.parse(matches[0][1]);
}
export function completedOccurrence(context,step,iteration,label){
 const indices=context.records.flatMap((r,n)=>r.type==='step_start'&&r.step===step&&r.iteration===iteration?[n]:[]);
 assert.equal(indices.length,1,'exact review occurrence required');const index=indices[0],start=context.records[index];
 let end=context.records.findIndex((r,n)=>n>index&&r.type==='step_start');if(end<0)end=context.records.length;
 const rows=context.records.slice(index+1,end), relevant=r=>r.step===step&&r.iteration===iteration&&r.workflow===start.workflow&&JSON.stringify(r.stack)===JSON.stringify(start.stack);
 const phases=[1,2].map(p=>rows.flatMap((r,n)=>r.type==='phase_complete'&&r.phase===p&&r.status==='done'&&relevant(r)?[n]:[]));
 const complete=rows.flatMap((r,n)=>r.type==='step_complete'&&r.status==='done'&&relevant(r)?[n]:[]);
 assert(phases.every(p=>p.length===1)&&complete.length===1&&phases[0][0]<phases[1][0]&&phases[1][0]<complete[0],'complete two-phase occurrence required');
 const raw=rows[phases[1][0]].content,att=block(raw,label);
 assert.deepEqual(block(rows[phases[0][0]].content,label),att,'phase attestation mismatch');
 assert.equal(start.workflow,context.identity.workflow);assert.equal(start.stack?.[0]?.workflow_ref,context.identity.workflowRef);
 return {start,att,raw,index,end};
}
// step_complete is emitted BEFORE command gates in TAKT 0.71. A later consumer
// must also see the selected successful transition, never just that event.
export function completedTransition(context,start,expectedNext){
 const indices=context.records.flatMap((r,n)=>r.type==='step_start'&&r.step===start.step&&r.iteration===start.iteration?[n]:[]);
 assert.equal(indices.length,1,'ambiguous transition occurrence');
 const begin=indices[0],end=context.records.findIndex((r,n)=>n>begin&&r.type==='step_start');
 const rows=context.records.slice(begin+1,end<0?undefined:end);
 const complete=rows.filter(r=>r.type==='step_complete'&&r.step===start.step&&r.iteration===start.iteration);
 assert.equal(complete.length,1,'transition completion absent');
 const result=complete[0];assert.equal(result.status,'done');assert.equal(result.workflow,start.workflow);assert.deepEqual(result.stack,start.stack);
 const definition=context.steps.find(s=>s.name===start.step);
 assert(Number.isSafeInteger(result.matchedRuleIndex)&&result.matchedRuleIndex>=0,'selected rule absent');
 const rule=definition?.rules?.[result.matchedRuleIndex];assert.equal(rule?.next,expectedNext,'selected transition differs');
 if(expectedNext==='COMPLETE'){
  assert.equal(end,-1,'later occurrence supersedes terminal review');
  assert.equal(context.terminal?.runStatus,'completed');assert.equal(context.terminal?.taskStatus,'completed');
  assert.equal(rows.filter(r=>r.type==='workflow_complete').length,1,'successful terminal transition absent');
 }else{
  assert(end>=0,'successful subsequent transition absent');
  assert.equal(context.records[end].step,expectedNext,'gate did not advance to approved step');
  assert.equal(context.records[end].iteration,start.iteration+1,'transition chronology gap');
 }
 assert(!rows.some(r=>['workflow_abort','workflow_error','quality_gate_failed'].includes(r.type)),'failed transition');
 return {next:expectedNext,ruleIndex:result.matchedRuleIndex};
}
export function actualSession(context,start,definition){
 const execution=context.execution;
 assert(execution&&typeof execution.executionId==='string'&&execution.executionId.length,'independent engine execution required');
 assert.equal(execution.stateId,context.identity.stateId);assert.equal(execution.runSlug,context.identity.runSlug);
 const proofs=context.phaseResponses?.filter(p=>p.step===start.step&&p.iteration===start.iteration)??[];
 assert.equal(proofs.length,2,'exact engine phase/session provenance required');
 const first=proofs.find(p=>p.phase===1),second=proofs.find(p=>p.phase===2);
 assert(first&&second,'both engine response phases required');
 for(const p of proofs){
  assert.equal(p.schemaVersion,1);assert.equal(p.purpose,'ENGINE_PHASE_RESPONSE');assert.equal(p.status,'done');
  assert.equal(p.stateId,context.identity.stateId);assert.equal(p.runSlug,context.identity.runSlug);
  assert.equal(p.executionId,execution.executionId,'phase response execution differs from worker');
  assert.equal(p.workflow,start.workflow);assert.deepEqual(p.stack,start.stack);
  assert.equal(typeof p.providerSessionId,'string');assert(p.providerSessionId.length>0,'empty provider response session');
  const rows=context.records.filter(r=>r.type==='phase_complete'&&r.step===start.step&&r.iteration===start.iteration&&r.phase===p.phase&&r.status==='done');
  assert.equal(rows.length,1,'ambiguous engine phase');assert.equal(p.contentSha256,hash(rows[0].content),'engine response differs from phase');
  assert.equal(rows[0].workflow,start.workflow,'phase workflow changed');assert.deepEqual(rows[0].stack,start.stack,'phase stack changed');
 }
 assert.equal(first.providerSessionId,second.providerSessionId,'provider reset between phases');
 assert.equal(second.resumedFrom,first.providerSessionId,'report did not resume phase 1');
 assert.equal(first.sessionKey,second.sessionKey,'effective session key changed');
 const expectedKey=buildSessionKey(definition,{provider:start.provider,model:start.model,mcpServerIdentity:start.mcpServerIdentity});
 assert.equal(first.sessionKey,expectedKey,'effective provider/session key mismatch');
 const key=first.sessionKey;
 const candidates=[context.sessions[key],context.sessions[key+':'+start.provider]].filter(Boolean);
 assert(candidates.length&&new Set(candidates).size===1,'actual session missing or ambiguous');
 assert.equal(candidates[0],first.providerSessionId,'mutable session store differs from engine response');
 return candidates[0];
}
export async function freshContext(root,{bootstrap=false}={}){
 root=fs.realpathSync(root);
 const context=await currentContext(root,{requireSession:!bootstrap});
 assert.equal(context.identity.workflow,'enterprise-lifecycle','fresh entry requires regular enterprise lifecycle');
 const global=fs.realpathSync(getGlobalConfigDir());assert.equal(fs.realpathSync(join(process.env.HOME,'.takt')),global,'owned HOME registry mismatch');
 const reg=await resolveRegisteredProject(global,projectIdForCanonicalDirectory(root));
 const paths=resolveStatePaths(global,reg.stateId),tasks=parseCentralTasks(parse(fs.readFileSync(paths.tasksFile,'utf8')));
 assert.equal(tasks.length,1,'fresh project contains other central tasks');const task=tasks[0];
 assert.equal(task.status,'running');assert.equal(task.runIds.length,1,'imported or previous run');assert.equal(task.runIds[0],context.identity.runSlug);
 assert.equal(task.runId,task.activeExecution.runId);assert.equal(task.worktree,false,'fresh project must execute in its registered checkout');
 assert.deepEqual(fs.readdirSync(paths.runsDirectory).sort(),[context.identity.runSlug],'other run history');
 const runtimeRoot=fs.realpathSync(join(root,'node_modules/takt')),tree=verifyFreshRuntime(runtimeRoot);
 const runtimePath=confined(paths.eventsDirectory,`runtime-${task.activeExecution.executionId}.json`),runtimeRaw=fs.readFileSync(runtimePath),engine=decodeRuntimeRecord(JSON.parse(runtimeRaw));
 for(const [k,v] of Object.entries({purpose:'CENTRAL_EXECUTION_RUNTIME',stateId:reg.stateId,taskId:task.taskId,generation:task.generation,executionId:task.activeExecution.executionId,runId:task.runId,project:root,global}))assert.equal(engine[k],v,`engine runtime ${k}`);
 assert.equal(engine.pid,task.activeExecution.pid,'runtime worker PID');assert(sameProcessIdentity(engine.processIdentity,getProcessIdentity(engine.pid)),'runtime worker identity changed');
 for(const proof of context.phaseResponses??[])assert.equal(proof.executionId,task.activeExecution.executionId,'phase response belongs to another execution');
 assert.equal(engine.runtime.packageRoot,runtimeRoot,'imported package differs from worker');
 const {describeRuntime}=await import(pathToFileURL(join(runtimeRoot,'dist/features/web-ui/native-execution-runtime.mjs')));
 assert.deepEqual(engine.runtime,describeRuntime(runtimeRoot),'executing runtime or dependency changed');
 validateWorkerQuota(root,global,paths,task,engine);
 assert(engine.runtime.managedCodex,'actual managed Codex SDK runtime is not bound');
 const releaseRaw=readSourceStorage(join(root,'evidence/fresh-release/source.json'));
 const {readOperatorAuthority}=await import('./operator-authority.mjs');
 const launchAuthority=readOperatorAuthority(hash(releaseRaw));
 assert.deepEqual(launchAuthority.source.manifestRaw,releaseRaw,'provider release differs from anchored source');
 verifyProviderToolchain(launchAuthority.source.manifest.providerToolchain,engine.runtime);
 const runtime={verified:true,digest:hash(JSON.stringify(engine.runtime)),packageDigest:tree.digest,record:engine};
 // Unlike the SDK convenience loader, corrupt or foreign stores cannot mean first use.
 let sessionState;
 try{sessionState=read(context.identity.sessionPath);assert.equal(sessionState.provider,context.start.provider);assert(sessionState.personaSessions&&typeof sessionState.personaSessions==='object');}
 catch(e){if(e.code!=='ENOENT')throw e;assert(bootstrap,'session store missing');}
 if(!context.providerSessionId){
  assert(bootstrap,'actual provider session required');
  assert.equal(context.records.filter(r=>r.type==='step_start'&&r.step===context.step).length,1,'session disappeared after first occurrence');
 }else if(!bootstrap)assert.equal(context.providerSessionId,actualSession(context,context.start,context.stepDefinition));
 const plan=read(join(root,'work/enterprise/plan.json')),coverage=read(join(root,'work/enterprise/coverage.json'));
 validateCurrentPlan(root,plan,coverage);
 return {...context,registration:{projectId:reg.id??projectIdForCanonicalDirectory(root),stateId:reg.stateId,locationId:reg.locationId},runtime,
  currentInputs:freshInputs(root,runtime),plan,paths,task};
}
export async function architectureAuthority(root,context){
 const definition=context.steps.find(s=>s.name==='review-architecture');validateReadonlyDefinition(definition,'architecture reviewer');
 const latest=context.records.filter(r=>r.type==='step_start'&&r.step==='review-architecture').at(-1);assert(latest,'independent architecture review absent');
 const occurrence=completedOccurrence(context,latest.step,latest.iteration,'enterprise-architecture-attestation'),{att,start}=occurrence;
 assert.equal(start.provider,'codex');assert.equal(start.model,'gpt-6-astra');assert.equal(start.providerOptions?.codex?.reasoningEffort,'high');
 const session=actualSession(context,start,definition);assert(!context.builderSessions.includes(session),'architecture reviewer shares builder session');
 const architect=context.steps.find(s=>s.name==='design-architecture'),design=context.records.filter(r=>r.type==='step_start'&&r.step==='design-architecture').at(-1);
 assert(design&&design.iteration<latest.iteration,'architecture changed after review');assert.notEqual(session,actualSession(context,design,architect),'architect self-review');
 assert(latest.iteration<context.iteration,'builder must follow architecture review');
 completedTransition(context,latest,'build-foundation');
 const contract=definition.outputContracts;assert.equal(contract?.length,1,'canonical architecture report');
 const report=confined(context.identity.runRoot,relative(context.identity.runRoot,context.identity.reportDirectory)+'/'+contract[0].name),raw=fs.readFileSync(report);
 assert(raw.toString()===occurrence.raw||raw.toString()===occurrence.raw+'\n','canonical report does not match phase 2');
 const expected={schemaVersion:1,purpose:'FRESH_ENTERPRISE_ARCHITECTURE',verdict:'APPROVE',...context.registration,
  runSlug:context.identity.runSlug,workflowRef:context.identity.workflowRef,bundleDigest:context.identity.bundleDigest,
  step:'review-architecture',iteration:latest.iteration,sessionKey:'enterprise-architecture-reviewer',providerSessionId:session,
  sourceDigest:context.currentInputs.digest,planSha256:hash(fs.readFileSync(join(root,'work/enterprise/plan.json'))),
  coverageSha256:hash(fs.readFileSync(join(root,'work/enterprise/coverage.json'))),runtimeManifestSha256:context.runtime.digest,
  managementManifestSha256:hash(fs.readFileSync(join(root,'work/enterprise/management-input-20261113/manifest.json'))),
  githubCaptureSha256:hash(fs.readFileSync(join(root,'work/enterprise/github-open-20261113.json')))};
 for(const [k,v] of Object.entries(expected))assert.deepEqual(att[k],v,`architecture ${k}`);
 assert.deepEqual(att.unresolvedFindings,[]);assert.deepEqual(att.stepBudget,context.plan.budget);
 const again=await currentContext(root);for(const key of ['identity','authority','start'])assert.deepEqual(again[key],context[key],'authority changed during review read');
 return {att,report,reportSha256:hash(raw)};
}
