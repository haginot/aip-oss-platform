import assert from 'node:assert/strict';
import fs from 'node:fs';
import {hash,confined,inputs,validateLatest,validateApproval,validateReviewedRun} from './evidence.mjs';
import {validateFreshOrigin} from './fresh-entry.mjs';
import {closureBatches,fixedClosureBatches,classifyRegenerationInputs,envelopePath} from './fresh-scope.mjs';
import {requireOperationReady} from './operation-readiness.mjs';
export {closureBatches} from './fresh-scope.mjs';
const branches=['B58','B59','B60','B61'];
const read=(root,p)=>JSON.parse(fs.readFileSync(confined(root,p)));
export async function validateDecision(root,decision,{current=true}={}){
 return (await import('./fresh-branch.mjs')).validateBranchDecision(root,decision,{current});
}
export async function createFreshSelection(root,plan,batch,suitesFor,approvals,progress){
 requireOperationReady(root,plan,batch);
 validateFreshOrigin(root,progress);
 const decisions=[];for(const d of progress.branchDecisions??[])decisions.push(await validateDecision(root,d));
 const accepted=Object.keys(approvals).filter(id=>branches.includes(id));
 const closure=closureBatches(plan,batch.id,decisions,accepted),before=inputs(root),predecessors=[];
 for(const b of closure.filter(b=>b.id!==batch.id)){
  const run=validateLatest(root,b.id,suitesFor(plan,b.issueIds));await validateApproval(root,approvals[b.id],run,b.issueIds);
  predecessors.push({batchId:b.id,runId:run.id,approval:approvals[b.id]});
 }
 return {schemaVersion:2,entryMode:'fresh-project',batchId:batch.id,runBinding:progress.runBinding,
  inputs:before,inputsDigest:before.digest,planText:fs.readFileSync(confined(root,'work/enterprise/plan.json'),'utf8'),
  closure:closure.map(b=>b.id),predecessors,decisionVector:progress.branchDecisions??[]};
}
export async function validateFreshSelection(root,plan,batch,progress,suitesFor,{regenerate=false}={}){
 validateFreshOrigin(root,progress);
 const raw=fs.readFileSync(confined(root,progress.entrySelection));assert.equal(hash(raw),progress.entrySelectionHash,'changed fixed entry');
 const e=JSON.parse(raw);assert.equal(e.schemaVersion,2);assert.equal(e.batchId,batch.id);assert.equal(e.inputsDigest,progress.entryInputs);
 assert.equal(e.inputs?.digest,e.inputsDigest,'fixed entry input binding');
 assert.deepEqual(e.runBinding,progress.runBinding);const oldPlan=JSON.parse(e.planText);
 const topology=p=>p.batches.map(({id,issueIds,dependsOnBatches,stage,reviewStage})=>({id,issueIds,dependsOnBatches,stage,reviewStage}));
 assert.deepEqual(topology(oldPlan),topology(plan),'changed entry topology');
 const decisions=[];for(const d of e.decisionVector)decisions.push(await validateDecision(root,d,{current:!regenerate}));
 const required=fixedClosureBatches(oldPlan,e,decisions);
 for(const p of e.predecessors){
  const b=oldPlan.batches.find(b=>b.id===p.batchId),run=read(root,`evidence/enterprise/runs/${p.runId}/receipt.json`);
  assert.equal(run.inputs.digest,e.inputsDigest);assert.equal(run.inputs.entries.find(x=>x.path==='work/enterprise/plan.json')?.sha256,hash(e.planText));
  await validateReviewedRun(root,run,suitesFor(oldPlan,b.issueIds),p.approval,b.issueIds);
 }
 const current=inputs(root);
 if(!regenerate)assert.equal(current.digest,e.inputsDigest,'current acceptance required');
 else if(current.digest!==e.inputsDigest){
  const planText=fs.readFileSync(confined(root,'work/enterprise/plan.json'),'utf8');assert.deepEqual(JSON.parse(planText),plan,'concurrent selection plan');
  classifyRegenerationInputs(e.inputs,current,fs.readFileSync(confined(root,envelopePath)),{before:e.planText,after:planText});
  const index=read(root,'evidence/enterprise/runs/index.json');
  for(const id of e.closure){const last=index.runs.filter(r=>r.batchId===id).at(-1);if(last)assert.equal(read(root,last.path).status,'passed','latest failure/running blocks ordinary regeneration');}
 }
 return {entry:e,batches:required};
}
