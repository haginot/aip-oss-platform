import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {currentContracts} from '../../scripts/enterprise/fresh-plan.mjs';
import {branchIds} from '../../scripts/enterprise/fresh-scope.mjs';
import {validateBranchRequest,branchDependencies,validateDependencyDispositions,projectBranchDecision,branchFrontier,vectorHash} from '../../scripts/enterprise/branch-contract.mjs';
const {plan}=currentContracts(resolve(import.meta.dirname,'../..'));
const core=plan.batches.filter(b=>!branchIds.includes(b.id)&&!['B22','B23'].includes(b.id)).map(b=>b.id);
const request=(branchId='B61')=>({schemaVersion:1,purpose:'BRANCH_DECISION_ONLY',branchId,disposition:'DEFERRED',mode:branchId==='B61'?'UNTRAINED_PERMITTED_MODEL':null,
 conditions:[{path:'evidence/unit-condition.json',sha256:'a'.repeat(64)}],reason:'Isolated contract fixture, no real serving need',reevaluationTriggers:['Need changes'],validUntil:'2027-01-01T00:00:00Z'});
const decisions=()=>branchIds.map(branchId=>({...request(branchId)}));
test('branch request refuses unknown conditions, missing evidence and inferred serving modes',()=>{
 validateBranchRequest(request());
 for(const mutate of [r=>r.mode=null,r=>r.conditions=[],r=>r.disposition='UNKNOWN',r=>r.branchId='B62',r=>r.conditions.push(r.conditions[0]),r=>r.validUntil='unknown',r=>r.reevaluationTriggers=[],r=>r.grantsPaidResources=true]){
  const r=request();mutate(r);assert.throws(()=>validateBranchRequest(r));
 }
});
test('frontier permits independent B61 and B60 while retaining core and trained-artifact dependencies',()=>{
 const d=decisions();d[3].disposition='READY';
 assert.deepEqual(branchFrontier(plan,d,core),{kind:'BRANCH',batchId:'B61'});
 assert.deepEqual(branchFrontier(plan,d,core.slice(1)),{kind:'CORE',batchId:core[0]});
 d[3].mode='ADDITIONALLY_TRAINED_ARTIFACT';assert.equal(branchFrontier(plan,d,core).kind,'INCOMPLETE');
 assert.deepEqual(branchFrontier(plan,d,[...core,'B59','B60']),{kind:'BRANCH',batchId:'B61'});
 d[2].disposition='READY';assert.deepEqual(branchFrontier(plan,d,[...core,'B59']),{kind:'BRANCH',batchId:'B60'});
 assert(!branchDependencies(plan,'B60',null).some(b=>b.id==='B58'));
 assert.deepEqual(branchFrontier(plan,d,[...core,...branchIds]),{kind:'RELEASE',batchId:'B22'});
});
test('unassessed and deferred branches remain explicit incomplete work rather than release permission',()=>{
 assert.deepEqual(branchFrontier(plan,[],core),{kind:'DECISION_REQUIRED',branchIds:[...branchIds]});
 const result=branchFrontier(plan,decisions(),core);assert.equal(result.kind,'INCOMPLETE');assert.equal(result.branches.length,4);
 assert(result.branches.every(b=>b.status==='OPEN'));
 const r=request();r.disposition='READY';assert.throws(()=>validateDependencyDispositions(r,[{status:'MISSING',reason:'not accepted'}]),/accepted dependencies/);
 r.disposition='DEPENDENCY_BLOCKED';assert.throws(()=>validateDependencyDispositions(r,[]),/missing dependencies/);
 validateDependencyDispositions(r,[{status:'MISSING',reason:'not accepted'}]);
});
test('decision projection preserves issues, approvals and prior decisions, and refuses concurrent vector replacement',()=>{
 const progress={schemaVersion:2,entryMode:'fresh-project',activeBatchId:null,issues:{'ENT-000':{status:'OPEN'}},approvals:{},branchDecisions:[]};
 const proposal={branchId:'B61',request:request(),priorVectorHash:vectorHash([])},review={branchId:'B61',report:'evidence/unit-review.md',reportHash:'b'.repeat(64)};
 const next=projectBranchDecision(progress,proposal,review);
 assert.deepEqual(next.issues,progress.issues);assert.deepEqual(next.approvals,{});assert.deepEqual(progress.branchDecisions,[]);
 assert.deepEqual(next.branchDecisions,[review]);assert.equal(next.branchDecisionHistory.length,1);
 assert.throws(()=>projectBranchDecision(next,proposal,review),/vector changed/);
 assert.throws(()=>projectBranchDecision({...progress,activeBatchId:'B60'},proposal,review),/active selection/);
});
