import assert from 'node:assert/strict';
import {hash} from './evidence.mjs';
import {validatePlanSuiteEvolution} from './plan-suite-evolution.mjs';
export const branchIds=Object.freeze(['B58','B59','B60','B61']);

// This computes scope only. Callers must separately authenticate each decision,
// prerequisite receipt and approval; this function grants no execution authority.
export function closureBatches(plan,target,decisions=[],accepted=[]){
 const n=plan.batches.findIndex(b=>b.id===target);assert(n>=0,'unknown batch');
 assert.equal(new Set(plan.batches.map(b=>b.id)).size,plan.batches.length,'duplicate plan batch');
 assert.equal(new Set(accepted).size,accepted.length,'duplicate accepted branch');
 assert(accepted.every(id=>branchIds.includes(id)),'unknown accepted branch');
 if(!branchIds.includes(target))return plan.batches.slice(0,n+1);
 assert.deepEqual(decisions.map(d=>d.branchId).sort(),[...branchIds].sort(),'complete branch vector required');
 assert(decisions.every(d=>['READY','DEFERRED','DEPENDENCY_BLOCKED'].includes(d.disposition)),'unknown branch disposition');
 const decision=decisions.find(d=>d.branchId===target);assert.equal(decision.disposition,'READY','branch not ready');
 const batch=plan.batches[n];
 const required=new Set([...batch.requiredCorePrefix,...batch.dependsOnBatches,...accepted,target]);
 if(target==='B61'){
  assert(['UNTRAINED_PERMITTED_MODEL','ADDITIONALLY_TRAINED_ARTIFACT'].includes(decision.mode),'unknown artifact mode');
  if(decision.mode==='ADDITIONALLY_TRAINED_ARTIFACT'){required.add('B59');required.add('B60');}
 }
 assert([...required].every(id=>plan.batches.some(b=>b.id===id)),'unknown closure dependency');
 return plan.batches.filter(b=>required.has(b.id));
}

export function fixedClosureBatches(plan,entry,decisions){
 assert.equal(entry.schemaVersion,2);assert.equal(entry.entryMode,'fresh-project');
 const accepted=entry.predecessors.map(p=>p.batchId).filter(id=>branchIds.includes(id));
 const result=closureBatches(plan,entry.batchId,decisions,accepted);
 assert.deepEqual(entry.closure,result.map(b=>b.id),'entry closure changed');
 assert.deepEqual(entry.predecessors.map(p=>p.batchId),result.filter(b=>b.id!==entry.batchId).map(b=>b.id),'missing fixed prerequisite');
 return result;
}

// Classification only: a successful result is neither current acceptance nor
// permission to execute. The caller must authenticate the fixed entry and writer.
export const envelopePath='work/enterprise/fresh/execution-envelope.json';
const fixedTrees=['.takt','scripts/enterprise','scripts/native-controls','scripts/release','verification','work/enterprise','config'];
const fixedFiles=['package.json','package-lock.json','npm-shrinkwrap.json','pnpm-lock.yaml','yarn.lock','ENTERPRISE_MISSION_ORDER.md','AGENTS.md','mise.toml','.mise.toml',
 'scripts/platform-control.mjs','evidence/FAILURES.md','evidence/ACCEPTANCE_MATRIX.md'];
const within=(path,root)=>path===root||path.startsWith(root+'/');
function logical(path){
 assert(typeof path==='string'&&path.length&&!path.includes('\\')&&!path.includes('\0')&&path.split('/').every(p=>p&&p!=='.'&&p!=='..'),'noncanonical regeneration path');
 return path;
}
function manifest(value){
 assert.match(value.runtimeDigest,/^[a-f0-9]{64}$/,'regeneration runtime digest required');
 assert(Array.isArray(value.entries),'regeneration input inventory required');
 const map=new Map();
 for(const e of value.entries){
  assert.deepEqual(Object.keys(e).sort(),['bytes','path','sha256'],'regeneration input fields');
  logical(e.path);assert(!map.has(e.path),'duplicate regeneration input');
  assert.match(e.sha256,/^[a-f0-9]{64}$/);assert(Number.isSafeInteger(e.bytes)&&e.bytes>=0,'regeneration input size');map.set(e.path,e);
 }
 assert.equal(value.digest,hash(JSON.stringify({entries:value.entries,runtimeDigest:value.runtimeDigest})),'regeneration input digest mismatch');
 return map;
}
export function classifyRegenerationInputs(before,after,envelopeRaw,plans){
 const old=manifest(before),current=manifest(after);
 assert.equal(after.runtimeDigest,before.runtimeDigest,'changed regeneration runtime');
 const envelopeHash=hash(envelopeRaw);
 for(const m of [old,current]){
  assert.equal(m.get(envelopePath)?.sha256,envelopeHash,'changed or missing execution envelope');
  assert.equal(m.get(envelopePath)?.bytes,Buffer.byteLength(envelopeRaw),'execution envelope length');
 }
 const envelope=JSON.parse(envelopeRaw);
 assert(Array.isArray(envelope.editablePrefixes),'editable surfaces required');
 const surfaces=envelope.editablePrefixes.map(p=>{assert.equal(typeof p,'string','editable surface must be a string');return logical(p.endsWith('/')?p.slice(0,-1):p);});
 assert.equal(new Set(surfaces).size,surfaces.length,'duplicate editable surface');
 const changes=[];let planSuiteChanges;
 for(const path of [...new Set([...old.keys(),...current.keys()])].sort()){
  const a=old.get(path),b=current.get(path);
  if(a?.sha256===b?.sha256&&a?.bytes===b?.bytes)continue;
  if(path==='work/enterprise/plan.json'){
   assert(plans&&envelope.planSuiteEvolution,'changed plan boundary requires fixed runner capabilities and exact plan bytes');
   for(const [entry,raw] of [[a,plans.before],[b,plans.after]]){
    assert(entry&&typeof raw==='string','both exact plan versions required');
    assert.equal(hash(raw),entry.sha256,'plan bytes not bound to inputs');assert.equal(Buffer.byteLength(raw),entry.bytes,'plan byte length mismatch');
   }
   planSuiteChanges=validatePlanSuiteEvolution(JSON.parse(plans.before),JSON.parse(plans.after),envelope.planSuiteEvolution);
   changes.push({path,kind:'MODIFIED',before:a,after:b});continue;
  }
  assert(!fixedTrees.some(p=>within(path,p))&&!fixedFiles.includes(path)&&!path.endsWith('/AGENTS.md'),'changed control, authority or requirement boundary: '+path);
  assert(surfaces.some(p=>within(path,p)),'change outside execution envelope: '+path);
  changes.push({path,kind:!a?'ADDED':!b?'REMOVED':'MODIFIED',before:a??null,after:b??null});
 }
 return {schemaVersion:1,purpose:'REGENERATION_INPUT_CLASSIFICATION_NOT_APPROVAL',
  entryInputsDigest:before.digest,inputsDigest:after.digest,envelopeSha256:envelopeHash,changes,...(planSuiteChanges?{planSuiteChanges}:{})};
}
