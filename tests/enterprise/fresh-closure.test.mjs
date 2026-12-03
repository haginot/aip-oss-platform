import test from 'node:test';
import assert from 'node:assert/strict';
import {validateFreshMemberDecisions} from '../../scripts/enterprise/fresh-closure.mjs';
import {fixedClosureBatches} from '../../scripts/enterprise/fresh-scope.mjs';
import {currentContracts} from '../../scripts/enterprise/fresh-plan.mjs';
import {resolve} from 'node:path';
function decisionsFixture(){
 const members=['B60','B61'].map(batchId=>({batchId,runId:batchId+'-unit-run',receiptHash:'unit-parsed',receiptSha256:'unit-raw',outputsDigest:'unit-outputs',issueIds:[batchId+'-unit-issue']}));
 const candidate={members,planText:JSON.stringify({issues:members.map(m=>({id:m.issueIds[0],acceptanceTests:[{id:'AC-01'},{id:'AC-02'}]}))})};
 const runs=members.map(()=>({implementationSession:'unit-builder',finishedAt:'2026-01-01T01:00:00Z',suites:[{outputs:{entries:[{path:'unit-output'}]}}]}));
 const att={providerSessionId:'unit-reviewer',members:members.map(m=>({...m,approvedIssueIds:m.issueIds,issueEvidence:[{issueId:m.issueIds[0],decisions:['AC-01','AC-02'].map(id=>({id,verdict:'APPROVE',artifacts:['unit-output']}))}]}))};
 return {candidate,runs,att};
}
test('fresh per-member decisions preserve every original AC, artifact, completion time and independent builder boundary',()=>{
 const check=f=>validateFreshMemberDecisions(f.att,f.candidate,f.runs,'2026-01-01T02:00:00Z');
 check(decisionsFixture());
 const mutations=[f=>f.att.members.pop(),f=>f.att.members[0].issueEvidence[0].decisions.pop(),f=>f.att.members[0].issueEvidence[0].decisions[0].verdict='REQUEST_CHANGES',f=>f.att.members[0].issueEvidence[0].decisions[0].artifacts=['foreign'],f=>f.att.members[0].approvedIssueIds=[],f=>f.att.members[0].receiptSha256='substitute',f=>f.runs[0].implementationSession='unit-reviewer',f=>f.runs[0].finishedAt='2026-01-01T03:00:00Z'];
 for(const mutate of mutations){const f=decisionsFixture();mutate(f);assert.throws(()=>check(f));}
});
test('fixed branch closure keeps an accepted later sibling and refuses omitted or reordered entry members',()=>{
 const {plan}=currentContracts(resolve(import.meta.dirname,'../..'));
 const decisions=['B58','B59','B60','B61'].map(branchId=>({branchId,disposition:branchId==='B58'?'DEFERRED':'READY',mode:'UNTRAINED_PERMITTED_MODEL'}));
 const target=plan.batches.find(b=>b.id==='B60');
 const closure=plan.batches.filter(b=>new Set([...target.requiredCorePrefix,...target.dependsOnBatches,'B60','B61']).has(b.id)).map(b=>b.id);
 const entry={schemaVersion:2,entryMode:'fresh-project',batchId:'B60',closure,predecessors:closure.filter(id=>id!=='B60').map(batchId=>({batchId}))};
 assert.deepEqual(fixedClosureBatches(plan,entry,decisions).map(b=>b.id),closure);
 assert.equal(closure.at(-1),'B61');
 for(const mutate of [e=>e.closure.pop(),e=>e.predecessors.pop(),e=>e.closure.reverse(),e=>e.predecessors.push({batchId:'B61'})]){
  const bad=structuredClone(entry);mutate(bad);assert.throws(()=>fixedClosureBatches(plan,bad,decisions));
 }
});
