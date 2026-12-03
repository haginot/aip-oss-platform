import test from 'node:test';
import assert from 'node:assert/strict';
import {validatePlanSuiteEvolution} from '../../scripts/enterprise/plan-suite-evolution.mjs';
import {classifyRegenerationInputs,envelopePath} from '../../scripts/enterprise/fresh-scope.mjs';
import {hash} from '../../scripts/enterprise/evidence.mjs';
const suite={id:'domain',path:'tests/domain.mjs',command:['node','--test','tests/domain.mjs'],requiredAssertions:['AC-01','negative']};
function fixture(){
 const before={entryMode:'fresh-project',budget:236,batches:[{id:'B00',issueIds:['ENT-test']}],issues:[{id:'ENT-test',originalAcceptance:['retain'],acceptanceTests:[{id:'AC-01',suiteIds:['domain']}],suites:[structuredClone(suite)]}]};
 const after=structuredClone(before);after.issues[0].suites[0].requiredAssertions.push('persistence');
 after.issues[0].suites.push({...structuredClone(suite),id:'browser',path:'tests/browser.mjs',command:['node','--test','tests/browser.mjs']});
 const capabilities={schemaVersion:1,suiteDefinitions:after.issues[0].suites.map(s=>({issueId:'ENT-test',suite:structuredClone(s)}))};
 return {before,after,capabilities};
}
test('exact runner capabilities permit assertion extension and additional suites while preserving the entire original plan',()=>{
 const f=fixture(),saved=JSON.stringify(f);
 assert.deepEqual(validatePlanSuiteEvolution(f.before,f.after,f.capabilities),[
  {issueId:'ENT-test',suiteId:'domain',kind:'ASSERTIONS_EXTENDED'},{issueId:'ENT-test',suiteId:'browser',kind:'ADDED'}]);
 assert.equal(JSON.stringify(f),saved);
});
test('reviewed capabilities cannot weaken existing requirements or enlarge the ordinary plan edit surface',async t=>{
 const cases={
  'original AC':f=>{f.after.issues[0].originalAcceptance=[];},
  'AC mapping':f=>{f.after.issues[0].acceptanceTests[0].suiteIds=['browser'];},
  topology:f=>{f.after.batches[0].issueIds=[];},
  budget:f=>{f.after.budget++;},
  'original command':f=>{f.after.issues[0].suites[0].command=['node','-e','process.exit(0)'];},
  'original path':f=>{f.after.issues[0].suites[0].path='tests/other.mjs';},
  'original assertion':f=>{f.after.issues[0].suites[0].requiredAssertions.shift();},
  'removed suite':f=>{f.after.issues[0].suites.shift();},
  'reordered suite':f=>{f.after.issues[0].suites.reverse();},
  'duplicate suite':f=>{f.after.issues[0].suites.push(f.after.issues[0].suites[0]);},
  'duplicate assertion':f=>{f.after.issues[0].suites[0].requiredAssertions.push('AC-01');},
  'empty command':f=>{f.after.issues[0].suites[1].command=[];},
  'empty assertion':f=>{f.after.issues[0].suites[1].requiredAssertions=[];},
  'machine gate':f=>{f.after.issues[0].suites[1].id='complete-machine-gate';},
 };
 for(const [name,mutate] of Object.entries(cases))await t.test(name,()=>{
  const f=fixture();mutate(f);
  // Even exact authorization of the weakened definition cannot override invariants.
  f.capabilities.suiteDefinitions=f.after.issues[0].suites.map(s=>({issueId:'ENT-test',suite:s}));
  assert.throws(()=>validatePlanSuiteEvolution(f.before,f.after,f.capabilities));
 });
});
test('missing, ambiguous, mismatched and cross-issue runner capabilities fail closed',async t=>{
 const cases={
  missing:f=>{f.capabilities=undefined;},
  'no matching runner':f=>{f.capabilities.suiteDefinitions=[];},
  'argv mismatch':f=>{f.capabilities.suiteDefinitions[1].suite.command.push('--other');},
  'unknown issue':f=>{f.capabilities.suiteDefinitions[0].issueId='other';},
  'duplicate runner':f=>{f.capabilities.suiteDefinitions.push(f.capabilities.suiteDefinitions[0]);},
  'unknown capability field':f=>{f.capabilities.allowAll=true;},
  'unknown capability version':f=>{f.capabilities.schemaVersion=2;},
  'conflicting shared definition':f=>{
   const other=structuredClone(f.before.issues[0]);other.id='ENT-other';f.before.issues.push(other);f.after.issues.push(structuredClone(other));
  }
 };
 for(const [name,mutate] of Object.entries(cases))await t.test(name,()=>{const f=fixture();mutate(f);assert.throws(()=>validatePlanSuiteEvolution(f.before,f.after,f.capabilities));});
});
test('plan evolution requires both exact archived plan bytes and unchanged envelope in the input inventories',()=>{
 const {before,after,capabilities}=fixture(),plans={before:JSON.stringify(before),after:JSON.stringify(after)};
 const envelope=JSON.stringify({editablePrefixes:['src'],planSuiteEvolution:capabilities}),path='work/enterprise/plan.json';
 const manifest=raw=>{
  const entries=Object.entries({[path]:raw,[envelopePath]:envelope}).map(([path,raw])=>({path,sha256:hash(raw),bytes:Buffer.byteLength(raw)}));
  const value={entries,runtimeDigest:hash('fixture')};return {...value,digest:hash(JSON.stringify(value))};
 };
 const a=manifest(plans.before),b=manifest(plans.after);
 assert.equal(classifyRegenerationInputs(a,b,envelope,plans).planSuiteChanges.length,2);
 assert.throws(()=>classifyRegenerationInputs(a,b,envelope),/plan boundary/);
 assert.throws(()=>classifyRegenerationInputs(a,b,envelope,{...plans,after:plans.before}),/plan bytes/);
 assert.throws(()=>classifyRegenerationInputs(a,b,envelope+' ',plans),/envelope/);
 const changed=structuredClone(b);changed.entries[0].bytes++;changed.digest=hash(JSON.stringify({entries:changed.entries,runtimeDigest:changed.runtimeDigest}));
 assert.throws(()=>classifyRegenerationInputs(a,changed,envelope,plans),/length/);
});
