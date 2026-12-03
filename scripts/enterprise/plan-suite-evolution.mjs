// A fixed execution envelope may authorize exact additional test definitions.
// This checks scope only; it does not authenticate the envelope or grant approval.
import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
const withoutSuites=plan=>({...plan,issues:plan.issues.map(({suites,...issue})=>issue)});
function strings(value,label){
 assert(Array.isArray(value)&&value.length&&value.every(x=>typeof x==='string'&&x.length&&!x.includes('\0')),label);
}
function suites(issue){
 assert(Array.isArray(issue.suites),'suite definitions required');
 const ids=new Set();
 for(const s of issue.suites){
  assert(typeof s.id==='string'&&s.id.length&&!ids.has(s.id),'duplicate or invalid suite id');ids.add(s.id);
  strings(s.command,'nonempty exact runner argv required');strings(s.requiredAssertions,'nonempty assertions required');
  assert.equal(new Set(s.requiredAssertions).size,s.requiredAssertions.length,'duplicate assertion');
 }
 return issue.suites;
}
export function validatePlanSuiteEvolution(before,after,capabilities){
 assert.equal(before.entryMode,'fresh-project');assert.equal(after.entryMode,'fresh-project');
 assert(Array.isArray(before.issues)&&Array.isArray(after.issues),'plan issues required');
 assert.deepEqual(withoutSuites(after),withoutSuites(before),'changed plan outside suite definitions');
 assert.equal(new Set(before.issues.map(i=>i.id)).size,before.issues.length,'duplicate plan issue');
 assert(capabilities,'plan suite evolution requires fixed runner capabilities');
 assert.deepEqual(Object.keys(capabilities).sort(),['schemaVersion','suiteDefinitions']);
 assert.equal(capabilities.schemaVersion,1);assert(Array.isArray(capabilities.suiteDefinitions));
 const allowed=new Map();
 for(const record of capabilities.suiteDefinitions){
  assert.deepEqual(Object.keys(record).sort(),['issueId','suite']);
  assert(before.issues.some(i=>i.id===record.issueId),'unknown capability issue');suites({suites:[record.suite]});
  const key=JSON.stringify([record.issueId,record.suite.id]);assert(!allowed.has(key),'duplicate runner capability');allowed.set(key,record.suite);
 }
 const definitions=new Map(),changes=[];
 for(const [n,issue] of after.issues.entries()){
  const old=suites(before.issues[n]),next=suites(issue);
  assert.deepEqual(next.slice(0,old.length).map(s=>s.id),old.map(s=>s.id),'removed or reordered original suite');
  for(const [index,suite] of next.entries()){
   const prior=old[index];
   if(definitions.has(suite.id))assert.deepEqual(suite,definitions.get(suite.id),'conflicting shared suite definition');
   definitions.set(suite.id,suite);
   if(prior&&isDeepStrictEqual(prior,suite))continue;
   assert.notEqual(suite.id,'complete-machine-gate','machine gate is immutable');
   if(prior){
    const {requiredAssertions:oldAssertions,...oldFields}=prior,{requiredAssertions:newAssertions,...newFields}=suite;
    assert.deepEqual(newFields,oldFields,'changed original runner or suite contract');
    assert(oldAssertions.every(a=>newAssertions.includes(a)),'removed original assertion');
   }
   assert.deepEqual(suite,allowed.get(JSON.stringify([issue.id,suite.id])),'suite outside exact fixed runner capabilities');
   changes.push({issueId:issue.id,suiteId:suite.id,kind:prior?'ASSERTIONS_EXTENDED':'ADDED'});
  }
 }
 return changes;
}
