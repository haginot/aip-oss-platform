// Fresh core closure approval. Conditional decision refresh remains explicitly
// fenced until its current-rights and failure-history importer is qualified.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {relative} from 'node:path';
import {hash,confined,inputs} from './evidence.mjs';
import {validateCandidate} from './closure.mjs';
import {currentContext} from './context.mjs';
import {freshContext} from './fresh-authority.mjs';
import {validateFreshOrigin} from './fresh-entry.mjs';
import {parseFreshReview,authenticateFreshReview,assertFreshReviewNotSuperseded} from './fresh-review.mjs';
import {encode,productTransaction} from './product-transaction.mjs';
import {admitLiveCapacity} from './retention.mjs';
const bytes=(root,path)=>fs.readFileSync(confined(root,path));
const read=(root,path)=>JSON.parse(bytes(root,path));
const progressPath='work/enterprise/progress.json';

export function validateFreshMemberDecisions(att,candidate,runs,reviewStart){
 assert.deepEqual(att.members.map(m=>m.batchId),candidate.members.map(m=>m.batchId),'fresh closure member scope');
 const plan=JSON.parse(candidate.planText);
 for(const [n,m] of att.members.entries()){
  const expected=candidate.members[n],run=runs[n];
  for(const key of ['batchId','runId','receiptHash','receiptSha256','outputsDigest'])assert.equal(m[key],expected[key],'fresh closure member '+key);
  assert.deepEqual([...m.approvedIssueIds].sort(),[...expected.issueIds].sort(),'fresh closure issue scope');
  assert.notEqual(run.implementationSession,att.providerSessionId,'fresh closure self-review');
  assert(Number.isFinite(Date.parse(reviewStart))&&Date.parse(reviewStart)>=Date.parse(run.finishedAt),'fresh review precedes evidence');
  assert.deepEqual(m.issueEvidence.map(e=>e.issueId).sort(),[...expected.issueIds].sort(),'fresh original issue decisions');
  const artifacts=new Set(run.suites.flatMap(s=>s.outputs.entries.map(e=>e.path)));
  for(const decision of m.issueEvidence){
   const issue=plan.issues.find(i=>i.id===decision.issueId);
   assert.deepEqual(decision.decisions.map(d=>d.id).sort(),issue.acceptanceTests.map(a=>a.id).sort(),'fresh original AC decisions');
   for(const d of decision.decisions){
    assert.equal(d.verdict,'APPROVE','fresh AC decision rejected');assert(d.artifacts?.length,'fresh AC artifact missing');
    for(const path of d.artifacts)assert(artifacts.has(path),'fresh AC unknown artifact');
   }
  }
 }
}

export async function validateFreshClosure(root,approval,{current=false,reportRaw}={}){
 const raw=reportRaw??bytes(root,approval.report);assert.equal(hash(raw),approval.reportHash,'changed fresh review report');
 const parsed=parseFreshReview(raw.toString());assert.equal(parsed.kind,'product','fresh product review required');
 const att=parsed.blocks['enterprise-closure-attestation'],refresh=parsed.blocks['enterprise-decision-refresh-attestation'];
 const context=await freshContext(root,{bootstrap:true});
 const start=context.records.find(r=>r.type==='step_start'&&r.step==='review-foundation'&&r.iteration===att.iteration);
 assert(start,'fresh review occurrence missing');const occurrence=authenticateFreshReview(context,start);
 assert(raw.toString()===occurrence.raw||raw.toString()===occurrence.raw+'\n','fresh report differs from phase 2');
 assert.equal(att.providerSessionId,approval.session);assert.equal(att.verdict,'APPROVE');
 for(const block of Object.values(parsed.blocks))assert.deepEqual(block.unresolvedFindings,[],'fresh unresolved findings');
 const ref={candidatePath:att.candidatePath,candidateSha256:att.candidateSha256};
 const {candidate,plan,runs}=validateCandidate(root,ref,{current});
 assert.equal(plan.entryMode,'fresh-project');assert.equal(candidate.schemaVersion,2);
 assert.equal(candidate.decisionVector.length,0,'conditional refresh importer is not qualified');
 assert.deepEqual(refresh.decisions,[],'core closure cannot invent branch decisions');
 assert.equal(att.newVectorSha256,hash(JSON.stringify([])),'core decision vector hash');
 for(const [key,value] of Object.entries({activeBatchId:candidate.activeBatchId,inputsDigest:candidate.inputs.digest,
  entrySha256:candidate.entrySha256,entryInputsDigest:candidate.entryInputsDigest,oldPlanSha256:candidate.oldPlanSha256,
  planSha256:candidate.planSha256,oldVectorSha256:candidate.oldVectorSha256}))assert.equal(att[key],value,'fresh closure '+key);
 const progress=read(root,progressPath);validateFreshOrigin(root,progress);
 const entry=read(root,candidate.entryPath);assert.deepEqual(entry.runBinding,progress.runBinding,'fresh closure run binding');
 for(const key of ['project','stateId','runSlug','workflowRef','bundleDigest'])assert.equal(progress.runBinding[key],context.identity[key],'fresh closure origin '+key);
 validateFreshMemberDecisions(att,candidate,runs,start.timestamp);
 assertFreshReviewNotSuperseded(context,occurrence.end,{batchIds:approval.closure?[approval.closure.batchId]:candidate.members.map(m=>m.batchId)});
 assert.deepEqual(await freshContext(root,{bootstrap:true}),context,'concurrent fresh review authority');
 if(!reportRaw)assert.deepEqual(bytes(root,approval.report),raw,'concurrent fresh review report');
 assert.deepEqual(validateCandidate(root,ref,{current}).candidate,candidate,'concurrent fresh closure evidence');
 return {att,candidate,ref,runs,context};
}

export async function validateFreshClosureApproval(root,approval,run,issueIds){
 const result=await validateFreshClosure(root,approval);
 assert.equal(approval.closure.schemaVersion,2);
 assert.deepEqual({candidatePath:approval.closure.candidatePath,candidateSha256:approval.closure.candidateSha256},result.ref,'fresh closure pointer');
 const member=result.att.members.find(m=>m.batchId===approval.closure.batchId);assert(member,'fresh approval member absent');
 assert.equal(member.batchId,run.batchId);assert.equal(member.runId,run.id);assert.equal(member.receiptHash,hash(JSON.stringify(run)));
 assert.deepEqual([...member.approvedIssueIds].sort(),[...issueIds].sort());return true;
}

export async function importFreshClosure(root){
 const context=await freshContext(root);assert.equal(context.step,'build-foundation');assert.equal(context.sessionKey,'enterprise-builder');assert.equal(context.stepDefinition.edit,true);
 assert(context.iteration<context.plan.budget.proposedMaxSteps-context.plan.budget.handoffReserve,'fresh import budget exhausted');
 const definition=context.steps.find(s=>s.name==='review-foundation');assert.equal(definition.outputContracts?.length,1);
 const canonical=confined(context.identity.runRoot,relative(context.identity.runRoot,context.identity.reportDirectory)+'/'+definition.outputContracts[0].name);
 const raw=fs.readFileSync(canonical),parsed=parseFreshReview(raw.toString());assert.equal(parsed.kind,'product');
 const att=parsed.blocks['enterprise-closure-attestation'];assert(att.iteration<context.iteration,'fresh import requires later builder');
 const reportHash=hash(raw),report=`evidence/enterprise/reviews/closure-${reportHash}.md`;
 const approval={report,reportHash,session:att.providerSessionId};
 const before=bytes(root,progressPath),progress=JSON.parse(before);
 const result=await validateFreshClosure(root,approval,{current:true,reportRaw:raw});
 assert.equal(progress.entrySelection,result.candidate.entryPath,'fresh import fixed entry');
 assert.equal(progress.entrySelectionHash,result.candidate.entrySha256);
 assert.deepEqual(progress.branchDecisions??[],[],'core import cannot replace branch decisions');
 const next=structuredClone(progress);
 for(const m of att.members){
  next.approvals[m.batchId]={...approval,verdict:'APPROVE',issueIds:m.approvedIssueIds,inputsDigest:att.inputsDigest,receiptHash:m.receiptHash,
   closure:{schemaVersion:2,...result.ref,batchId:m.batchId}};
  for(const id of m.approvedIssueIds)next.issues[id]={status:'VERIFIED',batchId:m.batchId,runId:m.runId,report,reportHash};
 }
 next.activeBatchId=null;
 if(progress.activeBatchId===null){assert.deepEqual(progress,next,'fresh import projection mismatch');return {status:'EXACT_CLOSURE_APPROVAL_ALREADY_IMPORTED',report,reportHash};}
 assert.equal(progress.activeBatchId,result.candidate.activeBatchId,'fresh import active batch changed');
 const capacity=read(root,'work/enterprise/fresh/capacity.json');admitLiveCapacity(root,capacity);
 const binding={stateId:context.identity.stateId,runSlug:context.identity.runSlug,inputsDigest:context.currentInputs.digest};
 const recheck=async()=>{
  assert.deepEqual(await freshContext(root),context,'fresh import authority changed');
  assert.deepEqual(bytes(root,progressPath),before,'fresh import progress changed');
  assert.deepEqual(fs.readFileSync(canonical),raw,'fresh canonical review changed');
  assert.equal(inputs(root).digest,result.candidate.inputs.digest,'fresh import inputs changed');
  admitLiveCapacity(root,capacity);await validateFreshClosure(root,approval,{current:true,reportRaw:raw});
 };
 await recheck();
 return productTransaction(root,binding,async lease=>{
  await recheck();await lease.publish(report,raw);await recheck();
  const directory=`evidence/enterprise/closure-imports/${reportHash}-${hash(before)}`;
  await lease.publish(directory+'/before.json',before);await recheck();
  const projection=encode(next);await lease.publish(directory+'/projection.json',projection);await recheck();
  await lease.publish(directory+'/checkpoint.json',encode({schemaVersion:2,purpose:'FRESH_CORE_CLOSURE_IMPORT',report,reportHash,
   beforeSha256:hash(before),projectionSha256:hash(projection),...result.ref}));await recheck();
  // One projection contains all issue approvals. No independently current half.
  await lease.replace(progressPath,before,projection);
  assert.deepEqual(bytes(root,progressPath),projection,'fresh import publication changed');
  assert.deepEqual(fs.readFileSync(canonical),raw,'fresh review changed after publication');
  assert.deepEqual(await freshContext(root),context,'fresh import authority changed after publication');
  admitLiveCapacity(root,capacity);
  await validateFreshClosure(root,approval,{current:true});
  return {status:'EXACT_CLOSURE_APPROVAL_IMPORTED',members:att.members.map(m=>m.batchId),report,reportHash};
 });
}

// Ordinary post-report batch gates can finish the reviewed handoff. The model's
// first phase cannot authenticate its own not-yet-completed phase response.
export async function importPendingFreshClosure(root){
 const progress=read(root,progressPath),ref=progress.lastGate?.closureCandidate;
 if(!progress.activeBatchId||!ref)return null;
 const context=await currentContext(root,{requireSession:false});
 const start=context.records.filter(r=>r.type==='step_start'&&r.step==='review-foundation').at(-1);
 if(!start)return null;
 const {candidate,runs}=validateCandidate(root,ref);
 const finished=Math.max(...runs.map(r=>Date.parse(r.finishedAt)));
 assert(Number.isFinite(finished)&&Number.isFinite(Date.parse(start.timestamp)),'review/candidate chronology missing');
 if(Date.parse(start.timestamp)<finished)return null;
 const review=authenticateFreshReview(context,start);
 if(review.kind==='branch')return null;
 assert.equal(review.kind,'product','pending substantive product review required');
 const att=review.blocks['enterprise-closure-attestation'];
 assert.equal(att.verdict,'APPROVE','latest fresh review requires repair');
 assert.equal(att.candidatePath,ref.candidatePath,'pending review candidate differs');
 assert.equal(att.candidateSha256,ref.candidateSha256,'pending review candidate differs');
 assert.equal(candidate.activeBatchId,progress.activeBatchId);
 for(const block of Object.values(review.blocks))assert.deepEqual(block.unresolvedFindings,[],'fresh unresolved findings');
 if(candidate.inputs.digest!==inputs(root).digest)return null;
 return importFreshClosure(root);
}
