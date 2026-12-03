import assert from 'node:assert/strict';
import fs from 'node:fs';
import {confined} from './evidence.mjs';

// Readiness is not acceptance. Keep missing obligations in the plan and refuse
// before publishing a selection; presence alone never grants an approval.
export function operationReadiness(root,plan,batch){
 assert.equal(plan.entryMode,'fresh-project');
 assert.deepEqual(batch,plan.batches.find(b=>b.id===batch.id),'unknown batch');
 const remaining=[];
 const guarded=['B58','B59','B60','B61','B22','B23'].includes(batch.id);
 for(const id of batch.issueIds){
  const issue=plan.issues.find(i=>i.id===id);assert(issue,'unknown issue '+id);
  const reasons=[];
  if(guarded)reasons.push('qualified conditional/release importer not implemented');
  if(!issue.suites?.some(s=>s.id!=='complete-machine-gate'))reasons.push('no implementation suites');
  for(const suite of issue.suites??[]){
   if(suite.id==='complete-machine-gate')continue;
   if(!suite.command?.length||!suite.requiredAssertions?.length)reasons.push('empty suite '+suite.id);
   try{if(!fs.lstatSync(confined(root,suite.path)).isFile())reasons.push('non-file suite '+suite.path);}
   catch(e){if(e.code==='ENOENT')reasons.push('missing suite '+suite.path);else throw e;}
  }
  if(reasons.length)remaining.push({issueId:id,reasons});
 }
 return {status:remaining.length?'BLOCKED_NOT_IMPLEMENTED':'IMPLEMENTATION_PATHS_PRESENT_NOT_ACCEPTANCE',batchId:batch.id,remaining};
}
export function requireOperationReady(root,plan,batch){
 const result=operationReadiness(root,plan,batch);
 if(result.remaining.length){const error=new Error(JSON.stringify(result));error.code=result.status;error.details=result;throw error;}
 return result;
}
