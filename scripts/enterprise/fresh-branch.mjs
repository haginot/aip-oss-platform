// Branch decisions are control evidence, never product acceptance or permission
// to perform an external effect. Conditional execution remains separately gated.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {relative} from 'node:path';
import {hash,confined,validateLatest,validateReviewedRun} from './evidence.mjs';
import {freshContext,completedOccurrence,actualSession} from './fresh-authority.mjs';
import {parseFreshReview,authenticateFreshReview,authenticateBranchRejection,assertFreshReviewNotSuperseded} from './fresh-review.mjs';
import {validateFreshOrigin} from './fresh-entry.mjs';
import {branchIds} from './fresh-scope.mjs';
import {validateBranchRequest,branchDependencies,validateDependencyDispositions,projectBranchDecision,vectorHash,branchFrontier} from './branch-contract.mjs';
import {productTransaction,encode} from './product-transaction.mjs';
import {admitLiveCapacity} from './retention.mjs';
import {readExpectedEvidence,verifyEvidenceTree} from './evidence-read-port.mjs';
const progressPath='work/enterprise/progress.json';
const bytes=(root,path)=>fs.readFileSync(confined(root,path));
const read=(root,path)=>JSON.parse(bytes(root,path));
const suites=(plan,ids)=>[...new Map(ids.flatMap(id=>plan.issues.find(i=>i.id===id).suites).filter(s=>s.id!=='complete-machine-gate').map(s=>[s.id,s])).values()];
const binding=c=>({project:c.identity.project,stateId:c.identity.stateId,runSlug:c.identity.runSlug,workflowRef:c.identity.workflowRef,bundleDigest:c.identity.bundleDigest});
export function verifyBranchHistoryPayloads(root,receipt){
 assert(['passed','failed'].includes(receipt.status),'running or unknown branch history requires explicit recovery');
 assert(Array.isArray(receipt.suites),'branch history suite inventory required');
 if(receipt.status==='failed')assert(typeof receipt.error==='string'&&receipt.error.length,'branch failure diagnosis missing');
 for(const suite of receipt.suites){
  readExpectedEvidence(root,suite.stdout,suite.stdoutHash);readExpectedEvidence(root,suite.stderr,suite.stderrHash);
  verifyEvidenceTree(root,[suite.outputDirectory],suite.outputs);
 }
}
export function readBranchHistory(root,branchId){
 assert(branchIds.includes(branchId));
 const directory='evidence/enterprise/runs',index=read(root,directory+'/index.json');assert.equal(index.schemaVersion,1);
 assert.equal(new Set(index.runs.map(r=>r.id)).size,index.runs.length,'duplicate indexed run');
 for(const r of index.runs){
  assert.equal(r.path,`${directory}/${r.id}/receipt.json`,'noncanonical indexed receipt');
  const receipt=read(root,r.path);assert.equal(receipt.id,r.id,'indexed run ID changed');assert.equal(receipt.batchId,r.batchId,'indexed run batch changed');
 }
 const names=fs.readdirSync(confined(root,directory)).filter(n=>n!=='index.json');
 for(const name of names)assert(fs.lstatSync(confined(root,`${directory}/${name}`)).isDirectory(),'unknown run entry');
 assert.deepEqual(names.sort(),index.runs.map(r=>r.id).sort(),'unindexed or missing run history');
 return index.runs.filter(r=>r.batchId===branchId).map(r=>{
  const raw=bytes(root,r.path),receipt=JSON.parse(raw);assert.equal(receipt.id,r.id);assert.equal(receipt.batchId,branchId);
  verifyBranchHistoryPayloads(root,receipt);
  return {...r,sha256:hash(raw),status:receipt.status};
 });
}
const history=readBranchHistory;
function snapshots(root,request){
 let total=0;
 return request.conditions.map(e=>{
  assert(e.path.startsWith('evidence/enterprise/conditions/'),'branch facts require the condition-observation namespace');
  const raw=bytes(root,e.path);total+=raw.length;assert(total<=1024*1024,'condition observations exceed bounded snapshot size');
  assert.equal(hash(raw),e.sha256,'changed branch condition');return {...e,base64:raw.toString('base64')};
 });
}
function assertBuilder(c){
 assert.equal(c.step,'build-foundation');assert.equal(c.sessionKey,'enterprise-builder');assert.equal(c.stepDefinition.edit,true);
 assert(c.iteration<c.plan.budget.proposedMaxSteps-c.plan.budget.handoffReserve,'branch operation budget exhausted');
}
function canonicalReview(c){
 const def=c.steps.find(s=>s.name==='review-foundation');assert.equal(def.outputContracts?.length,1);
 return confined(c.identity.runRoot,relative(c.identity.runRoot,c.identity.reportDirectory)+'/'+def.outputContracts[0].name);
}
function rejectedProposal(root,c,raw,pending,branchId,beforeIteration){
 const {att}=authenticateBranchRejection(c,raw.toString(),{pending,branchId,beforeIteration});
 const oldRaw=bytes(root,pending.path);assert.equal(hash(oldRaw),pending.sha256);const old=JSON.parse(oldRaw);
 assert.equal(old.schemaVersion,1);assert.equal(old.purpose,'FRESH_BRANCH_PROPOSAL');proposer(c,old);
 for(const [key,value] of Object.entries(binding(c)))assert.equal(old[key],value);
 assert.equal(old.branchId,branchId);assert(old.iteration<att.iteration);assert.notEqual(old.proposerSessionId,att.providerSessionId);
 return {kind:'REJECTED',proposal:pending,review:{report:`evidence/enterprise/reviews/branch-rejected-${hash(raw)}.md`,reportHash:hash(raw)}};
}
async function dependencies(root,c,progress,request){
 const result=[];
 for(const b of branchDependencies(c.plan,request.branchId,request.mode)){
  const approval=progress.approvals[b.id];
  if(!approval){result.push({batchId:b.id,status:'MISSING',reason:'No imported product approval'});continue;}
  const run=validateLatest(root,b.id,suites(c.plan,b.issueIds));
  await validateReviewedRun(root,run,suites(c.plan,b.issueIds),approval,b.issueIds);
  result.push({batchId:b.id,status:'ACCEPTED',runId:run.id,receiptSha256:hash(bytes(root,`evidence/enterprise/runs/${run.id}/receipt.json`)),approval});
 }
 validateDependencyDispositions(request,result);return result;
}
async function validateCore(root,c,progress){
 for(const b of c.plan.batches.filter(b=>!branchIds.includes(b.id)&&!['B22','B23'].includes(b.id))){
  const run=validateLatest(root,b.id,suites(c.plan,b.issueIds));
  await validateReviewedRun(root,run,suites(c.plan,b.issueIds),progress.approvals[b.id],b.issueIds);
 }
}
function proposer(c,proposal){
 const o=completedOccurrence(c,'build-foundation',proposal.iteration,'enterprise-branch-request');
 for(const r of c.records.slice(o.index,o.end).filter(r=>r.type==='phase_complete'&&[1,2].includes(r.phase))){
  assert.deepEqual([...r.content.matchAll(/^```(enterprise-[^\s]+)\r?\n/gm)].map(m=>m[1]),['enterprise-branch-request'],'branch proposal cannot mix operations');
 }
 assert.deepEqual(o.att,proposal.request,'proposal differs from both builder phases');
 const definition=c.steps.find(s=>s.name==='build-foundation');assert.equal(definition.edit,true);
 assert.equal(o.start.provider,'codex');assert.equal(o.start.model,'gpt-6-astra');assert.equal(o.start.providerOptions?.codex?.reasoningEffort,'high');
 assert.equal(proposal.proposerSessionId,actualSession(c,o.start,definition),'proposal session changed');
 return o;
}

export async function proposeFreshBranch(root){
 const c=await freshContext(root);assertBuilder(c);
 const o=completedOccurrence(c,c.step,c.iteration,'enterprise-branch-request'),request=validateBranchRequest(o.att);
 assert(Date.parse(request.validUntil)>Date.now(),'expired branch conditions');
 const before=bytes(root,progressPath),progress=JSON.parse(before);validateFreshOrigin(root,progress);assert.equal(progress.activeBatchId,null);
 let rejection,rejectionRaw;
 if(progress.pendingBranchProposal){
  const pending=read(root,progress.pendingBranchProposal.path);
  const latest=c.records.filter(r=>r.type==='step_start'&&r.step==='review-foundation').at(-1);
  if((!latest||latest.iteration<pending.iteration)&&JSON.stringify(pending.request)===JSON.stringify(request)){
   await validateProposal(root,c,pending,{current:true});assert.equal(hash(bytes(root,progress.pendingBranchProposal.path)),progress.pendingBranchProposal.sha256);
   assert.deepEqual(bytes(root,progressPath),before);assert.deepEqual(await freshContext(root),c);
   return {status:'EXACT_BRANCH_PROPOSAL_ALREADY_PUBLISHED',...progress.pendingBranchProposal};
  }
  rejectionRaw=fs.readFileSync(canonicalReview(c));rejection=rejectedProposal(root,c,rejectionRaw,progress.pendingBranchProposal,request.branchId,c.iteration);
  assert.equal(pending.priorVectorHash,vectorHash(progress.branchDecisions??[]),'decision vector changed while proposal was pending');
 }
 await validateCore(root,c,progress);
 const planRaw=bytes(root,'work/enterprise/plan.json'),planSha256=hash(planRaw),planPath=`evidence/enterprise/branch-plans/${planSha256}.json`;
 const proposal={schemaVersion:1,purpose:'FRESH_BRANCH_PROPOSAL',...binding(c),iteration:c.iteration,createdAt:o.start.timestamp,
  proposerSessionId:c.providerSessionId,branchId:request.branchId,issueId:c.plan.batches.find(b=>b.id===request.branchId).issueIds[0],request,
  inputsDigest:c.currentInputs.digest,planSha256,planPath,runtimeManifestSha256:c.runtime.digest,
  priorVector:progress.branchDecisions??[],priorVectorHash:vectorHash(progress.branchDecisions??[]),
  conditionSnapshots:snapshots(root,request),dependencies:await dependencies(root,c,progress,request),history:history(root,request.branchId),...(rejection?{replacesRejected:rejection}:{})};
 proposer(c,proposal);
 const raw=encode(proposal),path=`evidence/enterprise/branch-proposals/${hash(raw)}/proposal.json`;
 const next={...progress,pendingBranchProposal:{path,sha256:hash(raw)}};
 if(rejection)next.branchProposalHistory=[...(progress.branchProposalHistory??[]),rejection];
 const capacity=read(root,'work/enterprise/fresh/capacity.json');
 const recheck=async()=>{assert.deepEqual(await freshContext(root),c);assert.deepEqual(bytes(root,progressPath),before);assert(Date.parse(request.validUntil)>Date.now());assert.deepEqual(snapshots(root,request),proposal.conditionSnapshots);assert.deepEqual(history(root,request.branchId),proposal.history);await validateCore(root,c,progress);assert.deepEqual(await dependencies(root,c,progress,request),proposal.dependencies);if(rejection)assert.deepEqual(rejectedProposal(root,c,fs.readFileSync(canonicalReview(c)),progress.pendingBranchProposal,request.branchId,c.iteration),rejection);admitLiveCapacity(root,capacity);};
 await recheck();
 return productTransaction(root,{stateId:c.identity.stateId,runSlug:c.identity.runSlug,inputsDigest:c.currentInputs.digest,operation:'branch-proposal',proposalSha256:hash(raw)},async lease=>{
  await recheck();if(rejection){await lease.publish(rejection.review.report,rejectionRaw);await recheck();}
  await lease.publish(planPath,planRaw);await recheck();await lease.publish(path,raw);await recheck();await lease.replace(progressPath,before,encode(next));
  assert.deepEqual(bytes(root,progressPath),encode(next));assert.deepEqual(await freshContext(root),c);
  assert.deepEqual(snapshots(root,request),proposal.conditionSnapshots);assert.deepEqual(history(root,request.branchId),proposal.history);admitLiveCapacity(root,capacity);
  return {status:'BRANCH_PROPOSAL_NOT_APPROVAL',...next.pendingBranchProposal};
 });
}

async function validateProposal(root,c,proposal,{current}){
 assert.equal(proposal.schemaVersion,1);assert.equal(proposal.purpose,'FRESH_BRANCH_PROPOSAL');
 validateBranchRequest(proposal.request);assert.equal(proposal.branchId,proposal.request.branchId);
 for(const [k,v] of Object.entries(binding(c)))assert.equal(proposal[k],v,'branch proposal '+k);
 assert.equal(proposal.planPath,`evidence/enterprise/branch-plans/${proposal.planSha256}.json`);
 const planRaw=bytes(root,proposal.planPath);assert.equal(hash(planRaw),proposal.planSha256);const plan=JSON.parse(planRaw);
 const occurrence=proposer(c,proposal);assert.equal(proposal.createdAt,occurrence.start.timestamp);
 if(proposal.replacesRejected){
  const r=proposal.replacesRejected,raw=bytes(root,r.review.report);assert.equal(hash(raw),r.review.reportHash);
  assert.deepEqual(rejectedProposal(root,c,raw,r.proposal,proposal.branchId,proposal.iteration),r,'rejected proposal history changed');
 }
 assert(Date.parse(proposal.request.validUntil)>Date.parse(proposal.createdAt),'proposal conditions already expired');
 assert.equal(proposal.issueId,plan.batches.find(b=>b.id===proposal.branchId)?.issueIds[0]);
 assert.equal(proposal.priorVectorHash,vectorHash(proposal.priorVector));
 assert.deepEqual(proposal.conditionSnapshots.map(({path,sha256})=>({path,sha256})),proposal.request.conditions);
 for(const e of proposal.conditionSnapshots)assert.equal(hash(Buffer.from(e.base64,'base64')),e.sha256,'changed archived condition');
 assert.deepEqual(proposal.dependencies.map(d=>d.batchId),branchDependencies(plan,proposal.branchId,proposal.request.mode).map(b=>b.id));
 validateDependencyDispositions(proposal.request,proposal.dependencies);
 for(const d of proposal.dependencies)if(d.status==='ACCEPTED'){
  const raw=bytes(root,`evidence/enterprise/runs/${d.runId}/receipt.json`);assert.equal(hash(raw),d.receiptSha256);
  const b=plan.batches.find(b=>b.id===d.batchId),run=JSON.parse(raw);assert.equal(run.id,d.runId);assert.equal(run.batchId,b.id);
  assert.equal(run.inputs.entries.find(e=>e.path==='work/enterprise/plan.json')?.sha256,proposal.planSha256,'branch dependency plan mismatch');
  await validateReviewedRun(root,run,suites(plan,b.issueIds),d.approval,b.issueIds);
 }
 // Failed attempts are retained; unfinished attempts require explicit recovery.
 for(const h of proposal.history){const raw=bytes(root,h.path);assert.equal(hash(raw),h.sha256);const r=JSON.parse(raw);assert.equal(r.id,h.id);assert.equal(r.batchId,proposal.branchId);assert.equal(r.status,h.status);verifyBranchHistoryPayloads(root,r);}
 if(current){
  assert.equal(proposal.inputsDigest,c.currentInputs.digest,'stale branch source');assert.equal(proposal.planSha256,hash(bytes(root,'work/enterprise/plan.json')));
  assert.equal(proposal.runtimeManifestSha256,c.runtime.digest,'stale branch runtime');assert(Date.parse(proposal.request.validUntil)>Date.now(),'expired branch condition');
  assert.deepEqual(snapshots(root,proposal.request),proposal.conditionSnapshots);assert.deepEqual(history(root,proposal.branchId),proposal.history,'branch history changed since proposal');
  assert.deepEqual(await dependencies(root,c,read(root,progressPath),proposal.request),proposal.dependencies,'branch dependencies changed');
 }
}

async function validateDecisionRecord(root,ref,{current=true,reportRaw}={},c){
 const raw=reportRaw??bytes(root,ref.report);assert.equal(hash(raw),ref.reportHash);
 const parsed=(await import('./fresh-review.mjs')).parseFreshReview(raw.toString());assert.equal(parsed.kind,'branch');
 const att=parsed.blocks['enterprise-branch-attestation'];
 const o=authenticateFreshReview(c,completedOccurrence(c,'review-foundation',att.iteration,'enterprise-branch-attestation').start);
 assert(raw.toString()===o.raw||raw.toString()===o.raw+'\n');assert.equal(att.verdict,'APPROVE_DECISION');assert.deepEqual(att.unresolvedFindings,[]);
 assert.equal(att.branchId,ref.branchId);const proposalRaw=bytes(root,att.proposalPath);assert.equal(hash(proposalRaw),att.proposalSha256);const proposal=JSON.parse(proposalRaw);
 await validateProposal(root,c,proposal,{current});assert(proposal.iteration<att.iteration,'review must follow proposal');assert.notEqual(proposal.proposerSessionId,att.providerSessionId);
 assert(Date.parse(proposal.request.validUntil)>Date.parse(o.start.timestamp),'conditions expired before review');
 for(const k of ['branchId','issueId','inputsDigest','planSha256','runtimeManifestSha256','priorVectorHash'])assert.deepEqual(att[k],proposal[k],'branch review '+k);
 for(const k of ['disposition','mode','conditions','reason','reevaluationTriggers','validUntil'])assert.deepEqual(att[k],proposal.request[k],'branch review '+k);
 assert.deepEqual(att.dependencies,proposal.dependencies);assert.equal(att.historySha256,hash(JSON.stringify(proposal.history)));
 assertFreshReviewNotSuperseded(c,o.end,{branchIds:[ref.branchId]});
 return {att,proposal,context:c};
}
export async function validateBranchDecision(root,ref,{current=true}={}){
 const c=await freshContext(root,{bootstrap:true});
 const result=await validateDecisionRecord(root,ref,{current},c);
 assert.deepEqual(await freshContext(root,{bootstrap:true}),c,'branch authority changed');
 assert.equal(hash(bytes(root,ref.report)),ref.reportHash,'branch review changed');return result.att;
}

export async function importFreshBranch(root){
 const c=await freshContext(root);assertBuilder(c);
 const def=c.steps.find(s=>s.name==='review-foundation');assert.equal(def.outputContracts?.length,1);
 const canonical=confined(c.identity.runRoot,relative(c.identity.runRoot,c.identity.reportDirectory)+'/'+def.outputContracts[0].name),raw=fs.readFileSync(canonical);
 const parsed=(await import('./fresh-review.mjs')).parseFreshReview(raw.toString());assert.equal(parsed.kind,'branch');const att=parsed.blocks['enterprise-branch-attestation'];
 assert(att.iteration<c.iteration,'branch import requires later builder');
 const ref={branchId:att.branchId,report:`evidence/enterprise/reviews/branch-${hash(raw)}.md`,reportHash:hash(raw)};
 const observed=bytes(root,progressPath);validateFreshOrigin(root,JSON.parse(observed));
 const directory=`evidence/enterprise/branch-imports/${ref.reportHash}`,checkpointPath=directory+'/checkpoint.json';
 const stored=fs.existsSync(confined(root,checkpointPath))?read(root,checkpointPath):null;
 const before=stored?bytes(root,directory+'/before.json'):observed,progress=JSON.parse(before);validateFreshOrigin(root,progress);
 const {proposal}=await validateDecisionRecord(root,ref,{reportRaw:raw},c);
 assert.deepEqual(progress.pendingBranchProposal,{path:att.proposalPath,sha256:att.proposalSha256},'branch proposal is not pending');
 const next=projectBranchDecision(progress,proposal,ref);delete next.pendingBranchProposal;
 const projection=encode(next),checkpoint={schemaVersion:1,purpose:'FRESH_BRANCH_IMPORT',reportHash:ref.reportHash,proposalSha256:att.proposalSha256,
  inputsDigest:c.currentInputs.digest,beforeSha256:hash(before),projectionSha256:hash(projection)};
 if(stored){assert.deepEqual(stored,checkpoint,'changed branch import checkpoint');assert.deepEqual(bytes(root,directory+'/projection.json'),projection);}
 assert(observed.equals(before)||observed.equals(projection),'branch import progress changed beyond exact projection');
 const capacity=read(root,'work/enterprise/fresh/capacity.json');
 const recheck=async()=>{assert.deepEqual(await freshContext(root),c);assert.deepEqual(bytes(root,progressPath),observed);assert.deepEqual(fs.readFileSync(canonical),raw);admitLiveCapacity(root,capacity);await validateDecisionRecord(root,ref,{reportRaw:raw},c);};
 await recheck();return productTransaction(root,{stateId:c.identity.stateId,runSlug:c.identity.runSlug,inputsDigest:c.currentInputs.digest,operation:'branch-import',reviewSha256:ref.reportHash},async lease=>{
  await recheck();await lease.publish(ref.report,raw);await recheck();
  await lease.publish(directory+'/before.json',before);await recheck();await lease.publish(directory+'/projection.json',projection);await recheck();
  await lease.publish(checkpointPath,encode(checkpoint));await recheck();await lease.replace(progressPath,before,projection);
  assert.deepEqual(bytes(root,progressPath),projection);assert.deepEqual(await freshContext(root),c);admitLiveCapacity(root,capacity);
  await validateDecisionRecord(root,ref,{},c);
  return {status:'BRANCH_DECISION_IMPORTED_NOT_PRODUCT_APPROVAL',...ref};
 });
}

export async function dispatchPendingBranch(root){
 const progress=read(root,progressPath),c=await freshContext(root);
 const phase=c.records.find(r=>r.type==='phase_complete'&&r.step===c.step&&r.iteration===c.iteration&&r.phase===2);
 if(progress.pendingBranchProposal){
  const pending=read(root,progress.pendingBranchProposal.path),latest=c.records.filter(r=>r.type==='step_start'&&r.step==='review-foundation').at(-1);
  if(!latest||latest.iteration<pending.iteration){
   assert(phase?.content.includes('```enterprise-branch-request'),'pending proposal still requires independent review');return proposeFreshBranch(root);
  }
  const review=parseFreshReview(fs.readFileSync(canonicalReview(c),'utf8'));
  if(phase?.content.includes('```enterprise-branch-request')&&review.kind==='branch'&&review.blocks['enterprise-branch-attestation'].verdict==='REQUEST_CHANGES')return proposeFreshBranch(root);
  await importFreshBranch(root);
 }
 if(phase?.content.includes('```enterprise-branch-request'))return proposeFreshBranch(root);
 return null;
}

export async function inspectFreshFrontier(root){
 const c=await freshContext(root,{bootstrap:true}),raw=bytes(root,progressPath),progress=JSON.parse(raw);validateFreshOrigin(root,progress);
 const decisions=[];for(const ref of progress.branchDecisions??[])decisions.push(await validateBranchDecision(root,ref));
 const accepted=[];
 for(const b of c.plan.batches)if(progress.approvals[b.id]){
  const run=validateLatest(root,b.id,suites(c.plan,b.issueIds));
  await validateReviewedRun(root,run,suites(c.plan,b.issueIds),progress.approvals[b.id],b.issueIds);accepted.push(b.id);
 }
 const result=branchFrontier(c.plan,decisions,accepted);
 assert.deepEqual(bytes(root,progressPath),raw);assert.deepEqual(await freshContext(root,{bootstrap:true}),c);
 return {purpose:'FRONTIER_INSPECTION_NOT_EXECUTION_AUTHORITY',activeBatchId:progress.activeBatchId,...result};
}
