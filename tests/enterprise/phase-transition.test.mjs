import test from 'node:test';
import assert from 'node:assert/strict';
import {completedTransition} from '../../scripts/enterprise/fresh-authority.mjs';
function fixture(){
 const start={type:'step_start',step:'review',iteration:2,workflow:'fixture',stack:[{workflow_ref:'fixture'}]};
 return {start,context:{steps:[{name:'review',rules:[{next:'build'},{next:'review'},{next:'COMPLETE'}]}],
  records:[start,{...start,type:'step_complete',status:'done',matchedRuleIndex:0},{...start,step:'build',iteration:3}]}};
}
test('step_complete alone is not gate success; exact selected subsequent transition required',()=>{
 const {start,context}=fixture();assert.equal(completedTransition(context,start,'build').next,'build');
 for(const change of [c=>c.records.pop(),c=>c.records[1].matchedRuleIndex=1,c=>c.records[2].step='review',c=>c.records[2].iteration=4,c=>c.records.splice(2,0,{type:'workflow_abort'})]){
  const c=structuredClone(context);change(c);assert.throws(()=>completedTransition(c,start,'build'));
 }
});
test('terminal review needs both actual terminal state and event, with no subsequent occurrence',()=>{
 const {start,context}=fixture();context.records.pop();context.records[1].matchedRuleIndex=2;
 context.terminal={runStatus:'completed',taskStatus:'completed'};
 assert.throws(()=>completedTransition(context,start,'COMPLETE'),/terminal transition absent/);
 context.records.push({type:'workflow_complete'});assert.equal(completedTransition(context,start,'COMPLETE').next,'COMPLETE');
 context.terminal.taskStatus='failed';assert.throws(()=>completedTransition(context,start,'COMPLETE'));
});
