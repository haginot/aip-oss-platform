import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

export const DEFAULT_SUITE_TIMEOUT_MS=3_600_000;
export const FULL_REGRESSION_CHILD_TIMEOUT_MS=14_400_000;
export const FULL_REGRESSION_CONTROLLER_TIMEOUT_MS=14_450_000;
export const MAX_AGGREGATE_TIMEOUT_MS=86_400_000;
export const RELEASE_STAGES=Object.freeze(['architecture','plan','mechanism','implementation','demo','bcp','release']);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function duration(value){
 assert(Number.isSafeInteger(value)&&value>0&&value<=MAX_AGGREGATE_TIMEOUT_MS,'invalid finite deadline');
 return value;
}
function sum(values){return values.reduce((total,value)=>duration(total+duration(value)),0);}
export function verificationSuiteTimeoutLimit(suite){
 return suite.id==='full-release-regression'&&suite.stage==='mechanism'&&
  same(suite.commands,[['node','scripts/release/verify.mjs','full-release-regression']])
  ?FULL_REGRESSION_CONTROLLER_TIMEOUT_MS:DEFAULT_SUITE_TIMEOUT_MS;
}
export function readVerificationPlan(root){return JSON.parse(readFileSync(join(root,'verification/plan.json'),'utf8'));}
export function freshBaselineDeadlines(plan){
 assert(plan?.schemaVersion===1&&Array.isArray(plan.suites),'invalid verification plan');
 const seen=new Set(),terms=[];
 for(const suite of plan.suites){
  if(!RELEASE_STAGES.includes(suite.stage))continue;
  assert(typeof suite.id==='string'&&suite.id.length&&!seen.has(suite.id),'invalid or duplicate verification suite');seen.add(suite.id);
  const timeout=duration(suite.timeoutMs);
  assert(timeout>=1000&&timeout<=verificationSuiteTimeoutLimit(suite),'verification timeout out of range');
  assert(Array.isArray(suite.commands)&&suite.commands.length>0,'invalid verification commands');
  for(const argv of suite.commands){
   assert(Array.isArray(argv)&&argv.length>0&&argv.every(a=>typeof a==='string'&&a.length>0),'invalid verification argv');
   terms.push(timeout);
  }
 }
 assert(terms.length>0,'empty release deadline');
 const releaseMs=sum([...terms,120_000]),finalMs=600_000;
 return {releaseMs,finalMs,baselineMs:sum([releaseMs,finalMs,120_000])};
}
// Explicit fixture deadlines stay exact; only the original baseline definition
// reads the actual verification plan to derive its enclosing default.
export function resolveExecutionSuiteDeadline(suite,rootOrPlan){
 if(suite.timeoutMs!==undefined)return duration(suite.timeoutMs);
 if(suite.id==='fresh-store-baseline'&&suite.path==='scripts/enterprise/baseline.mjs'&&
  same(suite.command,['mise','exec','--','node','scripts/enterprise/baseline.mjs'])){
  return freshBaselineDeadlines(typeof rootOrPlan==='string'?readVerificationPlan(rootOrPlan):rootOrPlan).baselineMs;
 }
 return DEFAULT_SUITE_TIMEOUT_MS;
}
export function enclosingCalibrationDeadline(suites,rootOrPlan){
 assert(Array.isArray(suites)&&suites.length>0,'empty calibration suites');
 return sum([...suites.map(s=>resolveExecutionSuiteDeadline(s,rootOrPlan)),600_000]);
}
