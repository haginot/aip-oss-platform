// Exact target-engine observation. This never grants enterprise approval.
import assert from 'node:assert/strict';
import {hash} from './evidence.mjs';
import {encode} from './product-transaction.mjs';
import {actualSession,completedTransition} from './fresh-authority.mjs';
import {decodeRuntimeRecord} from '../native-controls/runtime-record.mjs';
import {compareRuntimeRelocation} from './runtime-relocation.mjs';
export function targetExecutionReferences(p){
 assert.equal(p.schemaVersion,1);assert.equal(p.purpose,'ACTUAL_TARGET_ENGINE_OBSERVATION');
 assert.deepEqual(Object.keys(p).sort(),['schemaVersion','purpose','runtime','registration','tasks','meta','sessions','log','phases'].sort());
 assert(Array.isArray(p.phases)&&p.phases.length===2,'exact target response pair');
 const refs=[p.runtime,p.registration,p.tasks,p.meta,p.sessions,p.log,...p.phases];
 assert.equal(new Set(refs.map(e=>e.path)).size,refs.length,'duplicate target evidence');
 for(const e of refs){
  assert.deepEqual(Object.keys(e).sort(),['bytes','path','sha256']);
  assert(typeof e.path==='string'&&!e.path.includes('\\')&&e.path.split('/').every(p=>p&&p!=='.'&&p!=='..'));
  assert(Number.isSafeInteger(e.bytes)&&e.bytes>0&&e.bytes<=16*1024**2);assert.match(e.sha256,/^[a-f0-9]{64}$/);
 }
 return refs;
}
export function validateTargetExecution(proof,manifest,readProof){
 const refs=targetExecutionReferences(proof),raws=new Map();
 for(const r of refs){const b=readProof(r.path);assert.equal(b.length,r.bytes);assert.equal(hash(b),r.sha256,'target proof changed');raws.set(r.path,b);}
 const read=r=>JSON.parse(raws.get(r.path)),worker=decodeRuntimeRecord(read(proof.runtime));
 assert.equal(worker.purpose,'CENTRAL_EXECUTION_RUNTIME');
 assert.equal(hash(JSON.stringify(manifest.executingRuntime)),manifest.runtimeManifestSha256,'target manifest digest');
 compareRuntimeRelocation(manifest.executingRuntime,worker.runtime);
 const registration=read(proof.registration),tasks=read(proof.tasks),meta=read(proof.meta),sessionStore=read(proof.sessions);
 assert.equal(registration.version,2);assert.equal(registration.stateId,worker.stateId);
 assert.equal(registration.canonicalDirectory,worker.project);assert.equal(registration.locationId,hash(worker.project));
 assert.equal(tasks.version,1);assert.equal(tasks.tasks.length,1,'target fixture must contain exactly one task');
 const task=tasks.tasks[0];assert.equal(task.taskId,worker.taskId);assert.equal(task.generation,worker.generation);
 assert.deepEqual(task.runIds,[worker.runId]);assert.equal(task.status,'completed');assert.equal(task.worktree,false);
 assert.equal(task.workflow,'provider-control-smoke');assert.equal(meta.workflow,task.workflow);assert.equal(meta.runSlug,worker.runId);assert.equal(meta.status,'completed');
 const records=raws.get(proof.log.path).toString().trim().split('\n').map(JSON.parse),starts=records.filter(r=>r.type==='step_start');
 assert.equal(starts.length,1);const start=starts[0];assert.equal(start.step,'inspect');assert.equal(start.provider,'codex');assert.equal(start.model,'gpt-6-astra');
 assert.equal(start.providerOptions?.codex?.reasoningEffort,'high');assert.equal(start.providerOptions?.codex?.fastMode,false);
 assert.equal(sessionStore.provider,'codex');
 const definition={name:'inspect',sessionKey:'actual-smoke-reviewer',rules:[{next:'COMPLETE'}]};
 const context={identity:{stateId:worker.stateId,runSlug:worker.runId},records,sessions:sessionStore.personaSessions,
  execution:{stateId:worker.stateId,runSlug:worker.runId,executionId:worker.executionId},phaseResponses:proof.phases.map(read),steps:[definition],terminal:{runStatus:meta.status,taskStatus:task.status}};
 const session=actualSession(context,start,definition);completedTransition(context,start,'COMPLETE');
 return {status:'ACTUAL_TARGET_EXECUTION_VERIFIED',runtimeManifestSha256:manifest.runtimeManifestSha256,
  actualRuntimeSha256:hash(JSON.stringify(worker.runtime)),runtimeRecordSha256:proof.runtime.sha256,
  upstreamManifestSha256:manifest.upstreamManifestSha256,managedSdkSha256:hash(encode(manifest.executingRuntime.managedCodex)),
  proofManifestSha256:hash(encode(proof)),stateId:worker.stateId,taskId:worker.taskId,runSlug:worker.runId,executionId:worker.executionId,providerSessionId:session};
}
