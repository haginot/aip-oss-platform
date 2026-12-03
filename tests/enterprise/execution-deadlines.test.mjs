import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {freshBaselineDeadlines,resolveExecutionSuiteDeadline,enclosingCalibrationDeadline,verificationSuiteTimeoutLimit,FULL_REGRESSION_CHILD_TIMEOUT_MS,FULL_REGRESSION_CONTROLLER_TIMEOUT_MS,RELEASE_STAGES} from '../../scripts/enterprise/execution-deadlines.mjs';
import {calibrationSuites,calibrationDeadline} from '../../scripts/enterprise/retention-calibration.mjs';
const verification=JSON.parse(readFileSync('verification/plan.json'));
const enterprise=JSON.parse(readFileSync('work/enterprise/plan.json'));
const suites=calibrationSuites(enterprise),baseline=suites.find(s=>s.id==='fresh-store-baseline');

test('actual current plans enclose every release command, final, baseline and all eight calibration suites',()=>{
 const selected=verification.suites.filter(s=>RELEASE_STAGES.includes(s.stage));
 assert.deepEqual([...new Set(selected.map(s=>s.stage))].sort(),[...RELEASE_STAGES].sort());
 const commandSum=selected.reduce((n,s)=>n+s.timeoutMs*s.commands.length,0);
 assert(selected.some(s=>s.commands.length>1));
 const budgets=freshBaselineDeadlines(verification);
 assert.equal(budgets.releaseMs,commandSum+120_000);
 assert.deepEqual(budgets,{releaseMs:23_500_000,finalMs:600_000,baselineMs:24_220_000});
 assert.equal(FULL_REGRESSION_CHILD_TIMEOUT_MS,14_400_000);
 assert.equal(FULL_REGRESSION_CONTROLLER_TIMEOUT_MS-FULL_REGRESSION_CHILD_TIMEOUT_MS,50_000);
 assert.equal(selected.find(s=>s.id==='full-release-regression').timeoutMs,FULL_REGRESSION_CONTROLLER_TIMEOUT_MS);
 assert.equal(resolveExecutionSuiteDeadline(baseline,verification),budgets.baselineMs);
 assert.equal(resolveExecutionSuiteDeadline(baseline,process.cwd()),budgets.baselineMs);
 assert.equal(suites.length,8);
 assert.equal(calibrationDeadline(enterprise,verification),suites.reduce((n,s)=>n+resolveExecutionSuiteDeadline(s,verification),600_000));
 assert.equal(calibrationDeadline(enterprise,verification),50_020_000);
});

test('command counts affect release and enclosing budgets exactly once per command',()=>{
 const changed=structuredClone(verification),suite=changed.suites.find(s=>s.id==='supervision-mechanism');
 suite.commands.push([...suite.commands[0]]);
 for(const key of ['releaseMs','baselineMs'])assert.equal(freshBaselineDeadlines(changed)[key]-freshBaselineDeadlines(verification)[key],suite.timeoutMs);
 assert.equal(freshBaselineDeadlines(changed).finalMs,600_000);
});

test('every suite explicit short deadline remains exact, including the baseline negative fixture',()=>{
 for(const suite of suites)for(const timeoutMs of [1,400,5000])assert.equal(resolveExecutionSuiteDeadline({...suite,timeoutMs}),timeoutMs);
 assert.equal(enclosingCalibrationDeadline(suites.map(s=>({...s,timeoutMs:400}))),603_200);
 assert.equal(resolveExecutionSuiteDeadline({id:'ordinary'}),3_600_000);
});

test('baseline identity, path and original command must all match for a derived default',()=>{
 for(const change of [{id:'other'},{path:'./scripts/enterprise/baseline.mjs'},{command:['node','scripts/enterprise/baseline.mjs']},{command:[...baseline.command,'extra']}]){
  assert.equal(resolveExecutionSuiteDeadline({...baseline,...change},verification),3_600_000);
 }
 const full=verification.suites.find(s=>s.id==='full-release-regression');
 for(const change of [{id:'other'},{stage:'release'},{commands:[['node','other.mjs']]},{commands:[...full.commands,...full.commands]}]){
  assert.equal(verificationSuiteTimeoutLimit({...full,...change}),3_600_000);
  assert.throws(()=>freshBaselineDeadlines({schemaVersion:1,suites:[{...full,...change}]}));
 }
});

test('nonfinite, nonpositive, unsafe and overflowing deadlines are refused',()=>{
 for(const timeoutMs of [null,0,-1,1.5,NaN,Infinity,'400',Number.MAX_SAFE_INTEGER,86_400_001]){
  assert.throws(()=>resolveExecutionSuiteDeadline({...baseline,timeoutMs},verification));
  const changed=structuredClone(verification);changed.suites[0].timeoutMs=timeoutMs;
  assert.throws(()=>freshBaselineDeadlines(changed));
 }
 const many={schemaVersion:1,suites:Array.from({length:25},(_,n)=>({id:'suite-'+n,stage:'release',timeoutMs:3_600_000,commands:[['node','check.mjs']]}))};
 assert.throws(()=>freshBaselineDeadlines(many),/finite deadline/);
 assert.throws(()=>enclosingCalibrationDeadline(Array.from({length:24},()=>({}))),/finite deadline/);
 assert.throws(()=>freshBaselineDeadlines({schemaVersion:1,suites:[]}));
 const bad=structuredClone(verification);bad.suites[0].commands=[];assert.throws(()=>freshBaselineDeadlines(bad));
});
