// Business planning, probabilistic simulation and forecasting (ENT-2401..2415).
//
// This module is the only one imported by service.mjs. It declares the command
// permissions statically and loads the implementing module on first use, so an
// error inside a planning module affects planning commands only.
import {fail} from '../contracts.mjs';

export const planningPermissions={
 // ENT-2411 semantic data contract
 planDefine:'author',planDefinitions:'read',planRecord:'records',planQuery:'search',planDerive:'action',planRead:'read',planList:'search',planHistory:'read',
 // ENT-2412 probabilistic models
 simModelCreate:'author',
 // ENT-2414 reproducible simulation jobs
 simJobCreate:'action',simJobStep:'worker',simJobCancel:'action',simJobRetry:'action',simJobVerify:'action',simJobApprove:'approve',
 // ENT-2413 forecast models
 fcDeclare:'action',fcTrain:'action',fcApprove:'approve',fcPredict:'read',
 // ENT-2401..2403 budgets, actuals and resources
 budgetCreate:'action',budgetRevise:'action',budgetConfirm:'approve',budgetConsolidate:'read',periodClose:'approve',varianceAnalyze:'action',resourcePlan:'action',
 // ENT-2404..2406 comparison, approval, reflection and rolling forecasts
 scenarioCompare:'action',decisionPropose:'action',decisionRevise:'action',decisionApprove:'approve',decisionReflect:'action',decisionCancel:'action',
 forecastRoll:'action',forecastCompare:'read',reviewResolve:'action',
 // ENT-2415 acceptance status: model evaluation, business acceptance and production connection kept apart
 planAcceptance:'read'};
export const planningReads=['planDefinitions','planQuery','planRead','planList','planHistory','fcPredict','budgetConsolidate','forecastCompare','planAcceptance'];

const modules={
 semantic:['planDefine','planDefinitions','planRecord','planQuery','planDerive','planRead','planList','planHistory'],
 models:['simModelCreate'],
 jobs:['simJobCreate','simJobStep','simJobCancel','simJobRetry','simJobVerify','simJobApprove'],
 forecasting:['fcDeclare','fcTrain','fcApprove','fcPredict'],
 budget:['budgetCreate','budgetRevise','budgetConfirm','budgetConsolidate','periodClose','varianceAnalyze','resourcePlan'],
 decisions:['scenarioCompare','decisionPropose','decisionRevise','decisionApprove','decisionReflect','decisionCancel','forecastRoll','forecastCompare','reviewResolve','planAcceptance']};
const files={semantic:'./planning-semantic.mjs',models:'./simulation-models.mjs',jobs:'./simulation-jobs.mjs',forecasting:'./forecasting.mjs',budget:'./planning-budget.mjs',decisions:'./planning-decisions.mjs'};
const owner=Object.fromEntries(Object.entries(modules).flatMap(([m,ops])=>ops.map(op=>[op,m])));

async function implementation(op){
 const name=owner[op];if(!name)fail('UNSUPPORTED_CAPABILITY');
 try{return await import(files[name]);}catch{fail('UNAVAILABLE');}
}
export async function planning(k,u,r,c,op,b,actionId){return (await implementation(op)).run(k,u,r,c,op,b,actionId);}
// An idempotent replay re-checks that the caller may still see the addressed object.
export async function planningReplay(k,r,c,op,b){
 if(typeof b?.id!=='string')return;
 const store=await import('./planning-store.mjs');
 await store.replayVisible(k,r,c,b.id);
}
