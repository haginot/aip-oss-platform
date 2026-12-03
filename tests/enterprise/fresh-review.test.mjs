import test from 'node:test';
import assert from 'node:assert/strict';
import {parseFreshReview,authenticateFreshReview,authenticateBranchRejection,assertFreshReviewNotSuperseded} from '../../scripts/enterprise/fresh-review.mjs';
import {hash} from '../../scripts/enterprise/evidence.mjs';
const names=['enterprise-batch-attestation','enterprise-closure-attestation','enterprise-decision-refresh-attestation'];
const render=blocks=>Object.entries(blocks).map(([k,v])=>'```'+k+'\n'+JSON.stringify(v)+'\n```').join('\n');
function product(){
 const common={verdict:'APPROVE',project:'unit-project',stateId:'unit-state',runSlug:'unit-run',workflowRef:'unit-ref',bundleDigest:hash('bundle'),step:'review-foundation',iteration:2,sessionKey:'enterprise-batch-reviewer',providerSessionId:'unit-reviewer'};
 const member={batchId:'B60',runId:'unit-receipt',receiptHash:hash('parsed'),receiptSha256:hash('raw'),outputsDigest:hash('output'),approvedIssueIds:['unit-issue']};
 const cross={candidatePath:'evidence/unit-candidate.json',...Object.fromEntries(['candidateSha256','entrySha256','entryInputsDigest','inputsDigest','oldPlanSha256','planSha256','oldVectorSha256','newVectorSha256'].map(k=>[k,hash(k)]))};
 return {[names[0]]:{schemaVersion:1,...common,...member,inputsDigest:cross.inputsDigest},[names[1]]:{schemaVersion:2,purpose:'FRESH_REGENERATION_REVIEW',...common,...cross,activeBatchId:'B60',members:[member,{...member,batchId:'B61'}]},[names[2]]:{schemaVersion:1,purpose:'FRESH_DECISION_REFRESH',...common,...cross}};
}
function fixture(blocks=product()){
 const definition={name:'review-foundation',kind:'agent',edit:false,allowGitCommit:false,sessionKey:'enterprise-batch-reviewer',capabilityProviderOptions:{claude:{allowedTools:['Read','Glob','Grep','Bash','WebSearch','WebFetch']},codex:{networkAccess:true},opencode:{allowedTools:['read','glob','grep','bash','websearch','webfetch'],networkAccess:true}}};
 const key=JSON.stringify(['enterprise-batch-reviewer','codex','gpt-6-astra']);
 const start={type:'step_start',step:definition.name,iteration:2,workflow:'enterprise-lifecycle',stack:[{workflow_ref:'unit-ref'}],provider:'codex',model:'gpt-6-astra',providerOptions:{codex:{reasoningEffort:'high'}}};
 const content=render(blocks),phases=[1,2].map(phase=>({...start,type:'phase_complete',status:'done',phase,content}));
 const context={execution:{executionId:"unit-execution",stateId:"unit-state",runSlug:"unit-run"},identity:{project:'unit-project',stateId:'unit-state',runSlug:'unit-run',workflow:'enterprise-lifecycle',workflowRef:'unit-ref',bundleDigest:hash('bundle')},steps:[definition],sessions:{[key]:'unit-reviewer'},builderSessions:['unit-builder'],records:[start,...phases,{...start,type:'step_complete',status:'done'}],phaseResponses:phases.map(r=>({...start,executionId:"unit-execution",schemaVersion:1,purpose:'ENGINE_PHASE_RESPONSE',status:'done',phase:r.phase,stateId:'unit-state',runSlug:'unit-run',providerSessionId:'unit-reviewer',resumedFrom:r.phase===2?'unit-reviewer':null,sessionKey:key,contentSha256:hash(content)}))};
 return {context,start};
}
test('compound scope identifies the explicit active member even with a later accepted sibling',()=>{
 const blocks=product();assert.equal(parseFreshReview(render(blocks)).kind,'product');
 const {context,start}=fixture(blocks);assert.equal(authenticateFreshReview(context,start).session,'unit-reviewer');
});
test('half imports, mixed scopes, duplicate blocks and missing cross bindings are refused',()=>{
 for(const name of names){const b=product();delete b[name];assert.throws(()=>parseFreshReview(render(b)),/incomplete/);}
 const b=product();assert.throws(()=>parseFreshReview(render(b)+'\n'+render({[names[0]]:b[names[0]]})),/duplicate/);
 assert.throws(()=>parseFreshReview(render({...b,'enterprise-branch-attestation':{}})),/incomplete/);
 for(const mutate of [b=>delete b[names[2]].entrySha256,b=>b[names[2]].candidateSha256=hash('foreign'),b=>b[names[1]].activeBatchId='B59',b=>b[names[1]].members.push(b[names[1]].members[0]),b=>b[names[0]].providerSessionId='builder']){
  const b=product();mutate(b);assert.throws(()=>parseFreshReview(render(b)));
 }
});
test('typed later branch scopes need both completed phases and exact session before they can spare core approval',()=>{
 const b=product()[names[0]],proposalSha256=hash('proposal'),branch={'enterprise-branch-attestation':{...b,schemaVersion:1,purpose:'FRESH_BRANCH_ACTIVATION',verdict:'APPROVE_DECISION',branchId:'B58',issueId:'ENT-2808',
  proposalSha256,proposalPath:`evidence/enterprise/branch-proposals/${proposalSha256}/proposal.json`,planSha256:hash('plan'),runtimeManifestSha256:hash('runtime'),priorVectorHash:hash('vector'),historySha256:hash('history'),
  disposition:'DEFERRED',mode:null,conditions:[{path:'evidence/enterprise/conditions/unit.json',sha256:hash('condition')}],reason:'Unit fixture only',reevaluationTriggers:['Need changes'],validUntil:'2027-01-01T00:00:00Z',dependencies:[],unresolvedFindings:[]}};
 const {context,start}=fixture(branch);
 assert.doesNotThrow(()=>assertFreshReviewNotSuperseded(context,0,{batchIds:['B00']}));
 assert.throws(()=>assertFreshReviewNotSuperseded(context,0,{branchIds:['B58']}),/superseded/);
 assert.throws(()=>assertFreshReviewNotSuperseded(context,0,{batchIds:['B58']}),/accepted branch requires review/);
 for(const key of ['proposalSha256','conditions','historySha256','dependencies','issueId']){
  const incomplete=structuredClone(branch);delete incomplete['enterprise-branch-attestation'][key];
  const f=fixture(incomplete);assert.throws(()=>assertFreshReviewNotSuperseded(f.context,0,{batchIds:['B00']}));
 }
 for(const mutate of [c=>c.records.splice(1,1),c=>c.records.pop(),c=>c.phaseResponses.pop(),c=>c.sessions[Object.keys(c.sessions)[0]]='foreign',c=>c.builderSessions.push('unit-reviewer')]){
  const c=structuredClone(context);mutate(c);assert.throws(()=>assertFreshReviewNotSuperseded(c,0,{batchIds:['B00']}));
 }
 const p=fixture();assert.throws(()=>assertFreshReviewNotSuperseded(p.context,0,{batchIds:['B61']}),/superseded/);
});
test('replacement proposal requires the exact latest completed negative branch review',()=>{
 const proposalSha256=hash('rejected fixture proposal'),path=`evidence/enterprise/branch-proposals/${proposalSha256}/proposal.json`;
 const att={...product()[names[0]],purpose:'FRESH_BRANCH_ACTIVATION',verdict:'REQUEST_CHANGES',branchId:'B58',issueId:'ENT-2808',
  proposalSha256,proposalPath:path,planSha256:hash('plan'),runtimeManifestSha256:hash('runtime'),priorVectorHash:hash('vector'),historySha256:hash('history'),
  disposition:'DEFERRED',mode:null,conditions:[{path:'evidence/enterprise/conditions/unit.json',sha256:hash('condition')}],reason:'Fixture only',reevaluationTriggers:['Need changes'],validUntil:'2027-01-01T00:00:00Z',dependencies:[],unresolvedFindings:['Condition observation is insufficient']};
 const blocks={'enterprise-branch-attestation':att},raw=render(blocks),{context}=fixture(blocks);
 const request={pending:{path,sha256:proposalSha256},branchId:'B58',beforeIteration:3};
 assert.equal(authenticateBranchRejection(context,raw,request).att.verdict,'REQUEST_CHANGES');
 for(const mutate of [r=>r.pending.sha256=hash('other'),r=>r.pending.path='evidence/other.json',r=>r.branchId='B59',r=>r.beforeIteration=2]){
  const r=structuredClone(request);mutate(r);assert.throws(()=>authenticateBranchRejection(context,raw,r));
 }
 for(const mutate of [c=>c.phaseResponses.pop(),c=>c.records.splice(1,1),c=>c.builderSessions.push('unit-reviewer'),c=>c.records.push({...c.records[0],iteration:3})]){
  const c=structuredClone(context);mutate(c);assert.throws(()=>authenticateBranchRejection(c,raw,{...request,beforeIteration:4}));
 }
 const later=structuredClone(context);later.records.push({...context.records[0],iteration:4});
 assert.doesNotThrow(()=>authenticateBranchRejection(later,raw,request),'historical rejection is bounded by its replacement iteration');
 for(const patch of [{unresolvedFindings:[]},{verdict:'APPROVE_DECISION'}]){
  const b={'enterprise-branch-attestation':{...att,...patch}},f=fixture(b);
  assert.throws(()=>authenticateBranchRejection(f.context,render(b),request));
 }
 assert.throws(()=>authenticateBranchRejection(context,'changed narrative\n'+raw,request),/differs from engine/);
});
