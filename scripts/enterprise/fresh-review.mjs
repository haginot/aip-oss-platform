// Typed fresh review scopes. A label alone never exempts a later occurrence
// from supersession: both completed phases and the engine session are checked.
import assert from 'node:assert/strict';
import {completedOccurrence,actualSession} from './fresh-authority.mjs';
import {validateReadonlyDefinition} from './approval.mjs';
import {validateBranchRequest} from './branch-contract.mjs';

const product=['enterprise-batch-attestation','enterprise-closure-attestation','enterprise-decision-refresh-attestation'];
export function parseFreshReview(content){
 const blocks=[...content.matchAll(/^```(enterprise-[^\s]+)\r?\n([\s\S]*?)^```\s*$/gm)];
 const names=blocks.map(b=>b[1]);
 assert.equal(new Set(names).size,names.length,'duplicate fresh review block');
 let kind;
 if(names.length===1&&names[0]==='enterprise-branch-attestation')kind='branch';
 else if(names.length===1&&names[0]==='enterprise-session-bootstrap')kind='bootstrap';
 else if(names.length===3&&product.every(n=>names.includes(n)))kind='product';
 else assert.fail('unknown or incomplete fresh review scope');
 const values=Object.fromEntries(blocks.map(b=>[b[1],JSON.parse(b[2])]));
 if(kind==='bootstrap'){
  const a=values[names[0]];assert.equal(a.schemaVersion,1);assert.equal(a.purpose,'SESSION_BOOTSTRAP_ONLY');
  assert.equal(a.verdict,'NOT_REVIEWED');assert.equal(a.reason,'FIRST_SESSION_NOT_PERSISTED');
  assert(!Object.hasOwn(a,'providerSessionId'),'bootstrap cannot assert a session');
 }
 if(kind==='branch'){
  const a=values[names[0]];assert.equal(a.schemaVersion,1);assert.equal(a.purpose,'FRESH_BRANCH_ACTIVATION');
  assert(['APPROVE_DECISION','REQUEST_CHANGES'].includes(a.verdict));
  assert(['B58','B59','B60','B61'].includes(a.branchId),'unknown branch scope');
  assert.equal(a.issueId,({B58:'ENT-2808',B59:'ENT-2809',B60:'ENT-2810',B61:'ENT-2811'})[a.branchId],'branch issue scope');
  for(const key of ['proposalSha256','inputsDigest','planSha256','runtimeManifestSha256','priorVectorHash','historySha256'])assert.match(a[key],/^[a-f0-9]{64}$/,'branch hash '+key);
  assert.equal(a.proposalPath,`evidence/enterprise/branch-proposals/${a.proposalSha256}/proposal.json`,'branch proposal path');
  validateBranchRequest({schemaVersion:1,purpose:'BRANCH_DECISION_ONLY',...Object.fromEntries(['branchId','disposition','mode','conditions','reason','reevaluationTriggers','validUntil'].map(k=>[k,a[k]]))});
  assert(Array.isArray(a.dependencies)&&Array.isArray(a.unresolvedFindings),'complete branch review required');
  assert.equal(new Set(a.dependencies.map(d=>d.batchId)).size,a.dependencies.length,'duplicate branch dependency');
  assert(a.dependencies.every(d=>typeof d.batchId==='string'&&['ACCEPTED','MISSING'].includes(d.status)),'unknown branch dependency');
 }
 if(kind==='product'){
  const [b,c,r]=product.map(n=>values[n]);
  assert.equal(c.schemaVersion,2);assert.equal(c.purpose,'FRESH_REGENERATION_REVIEW');
  assert.equal(b.schemaVersion,1);assert.equal(r.schemaVersion,1);assert.equal(r.purpose,'FRESH_DECISION_REFRESH');
  for(const a of [c,r]){
   for(const k of ['candidateSha256','entrySha256','entryInputsDigest','inputsDigest','oldPlanSha256','planSha256','oldVectorSha256','newVectorSha256'])assert.match(a[k],/^[a-f0-9]{64}$/,'compound hash '+k);
   assert.equal(typeof a.candidatePath,'string');assert(a.candidatePath.length);
  }
  assert(Array.isArray(c.members)&&c.members.length>0,'empty fresh closure');
  assert.equal(new Set(c.members.map(m=>m.batchId)).size,c.members.length,'duplicate fresh closure member');
  for(const m of c.members){
   assert.match(m.batchId,/^B\d{2}[A-Z]?$/,'invalid member batch ID');
   assert.equal(typeof m.runId,'string');assert(m.runId.length);
   for(const k of ['receiptHash','receiptSha256','outputsDigest'])assert.match(m[k],/^[a-f0-9]{64}$/,'member hash '+k);
   assert(Array.isArray(m.approvedIssueIds)&&m.approvedIssueIds.every(id=>typeof id==='string'),'member issue scope');
  }
  assert.equal(b.batchId,c.activeBatchId,'fresh active member mismatch');
  const active=c.members.find(m=>m.batchId===c.activeBatchId);assert(active,'active member absent');
  for(const k of ['batchId','runId','receiptHash','receiptSha256','outputsDigest','approvedIssueIds'])assert.deepEqual(b[k],active[k],'fresh active '+k);
  for(const k of ['candidatePath','candidateSha256','entrySha256','entryInputsDigest','inputsDigest','oldPlanSha256','planSha256','oldVectorSha256','newVectorSha256'])assert.deepEqual(r[k],c[k],'compound cross-binding '+k);
  for(const k of ['verdict','project','stateId','runSlug','workflowRef','bundleDigest','step','iteration','sessionKey','providerSessionId','inputsDigest']){
   assert.deepEqual(b[k],c[k],'compound occurrence '+k);assert.deepEqual(r[k],c[k],'compound occurrence '+k);
  }
  assert(['APPROVE','REQUEST_CHANGES'].includes(c.verdict));
 }
 return {kind,blocks:values};
}
export function authenticateFreshReview(context,start){
 const definition=context.steps.find(s=>s.name==='review-foundation');
 validateReadonlyDefinition(definition,'fresh reviewer');
 assert.equal(start.step,'review-foundation');assert.equal(start.provider,'codex');assert.equal(start.model,'gpt-6-astra');
 assert.equal(start.providerOptions?.codex?.reasoningEffort,'high');
 const occurrences=context.records.filter(r=>r.type==='phase_complete'&&r.step===start.step&&r.iteration===start.iteration&&r.phase===2);
 assert.equal(occurrences.length,1,'complete typed review required');
 const scope=parseFreshReview(occurrences[0].content),label=Object.keys(scope.blocks)[0];
 const o=completedOccurrence(context,start.step,start.iteration,label);
 const first=context.records.find(r=>r.type==='phase_complete'&&r.step===start.step&&r.iteration===start.iteration&&r.phase===1);
 assert.deepEqual(parseFreshReview(first.content),scope,'fresh review phase scope mismatch');
 for(const name of Object.keys(scope.blocks))completedOccurrence(context,start.step,start.iteration,name);
 // The engine records the session even for a non-authorizing bootstrap report.
 const session=actualSession(context,start,definition);
 assert(!context.builderSessions.includes(session),'fresh reviewer shares builder session');
 for(const a of Object.values(scope.blocks)){
  for(const [k,v] of Object.entries({project:context.identity.project,stateId:context.identity.stateId,runSlug:context.identity.runSlug,workflowRef:context.identity.workflowRef,
   bundleDigest:context.identity.bundleDigest,step:start.step,iteration:start.iteration,sessionKey:'enterprise-batch-reviewer'}))assert.deepEqual(a[k],v,'fresh review '+k);
  if(scope.kind!=='bootstrap')assert.equal(a.providerSessionId,session);
 }
 return {...scope,...o,session};
}
// Read-only proof check. Entry points must obtain context from the real engine;
// this helper cannot publish a proposal, decision or product approval.
export function authenticateBranchRejection(context,raw,{pending,branchId,beforeIteration}){
 const parsed=parseFreshReview(raw);assert.equal(parsed.kind,'branch');
 const att=parsed.blocks['enterprise-branch-attestation'];
 assert.equal(att.verdict,'REQUEST_CHANGES','pending proposal requires import or an authentic rejection');
 assert(att.unresolvedFindings.length,'rejection findings required');
 const latest=context.records.filter(r=>r.type==='step_start'&&r.step==='review-foundation'&&r.iteration<beforeIteration).at(-1);
 assert(latest&&latest.iteration===att.iteration,'rejection is not the latest review before the replacement proposal');
 const o=authenticateFreshReview(context,latest);
 assert(raw===o.raw||raw===o.raw+'\n','rejection report differs from engine phase 2');
 assert.equal(att.proposalPath,pending.path);assert.equal(att.proposalSha256,pending.sha256);assert.equal(att.branchId,branchId);
 return o;
}
export function assertFreshReviewNotSuperseded(context,end,{batchIds=[],branchIds=[]}={}){
 for(const start of context.records.slice(end).filter(r=>r.type==='step_start'&&r.step==='review-foundation')){
  const later=authenticateFreshReview(context,start);
  assert.notEqual(later.kind,'bootstrap','later bootstrap requires substantive re-review');
  if(later.kind==='product'){
   const c=later.blocks['enterprise-closure-attestation'];
   assert(!c.members.some(m=>batchIds.includes(m.batchId)),'closure member superseded');
   assert(!branchIds.length,'branch decision superseded by compound refresh');
  }else {
   assert(!branchIds.includes(later.att.branchId),'branch decision superseded');
   assert(!batchIds.includes(later.att.branchId),'accepted branch requires review after a later activation decision');
  }
 }
}
