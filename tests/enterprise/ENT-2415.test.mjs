import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {planningEnvironment,defineOntology,seedMasters,seedHeadcount,seedInitiatives,rollingSetup,scenarioJobs,compareBody,createBudgets,createModel,createJob,runJob,
 declare,train,rejects,tag,closeOf,lineage,months,expectedLine,SALES_DRIVERS,CORP_DRIVERS,RESOURCE_PLAN,ROLL_ASSUMPTIONS,PURPOSES,PEOPLE,
 PLANNER,APPROVER,ANALYST,WORKER,HR_ONLY,OUTSIDER,FIN,SALES,MKT,HR} from './planning-harness.mjs';

// ENT-2415: one synthetic company end to end — budget, actual, resources, simulation,
// comparison, approval and tracking — with counterexamples and separate acceptance scopes.
const NOW=()=>new Date().toISOString();
const AT=m=>`${m}-10T00:00:00.000Z`;

test('ENT-2415 cross-domain acceptance contract',async t=>{
 const env=await planningEnvironment();
 const chain={};
 try{
  // Sales, marketing, HR and finance data, each in its own department scope.
  await defineOntology(env);await seedMasters(env);const {truth,model}=await rollingSetup(env);chain.model=model;
  await seedHeadcount(env);await seedInitiatives(env,[['ini-status-quo','現状維持'],['ini-hire-early','採用前倒し'],['ini-ads','広告配分の変更']]);
  await env.call(PLANNER,'planRecord',{type:'cost',version:1,scope:FIN,rows:months('2026-04','2026-10').map(m=>({values:{business:'biz-saas',account:'shared-it',month:m,amount:1100000,series:'actual'},units:{amount:'JPY'},recordedAt:closeOf(m),purposes:PURPOSES,lineage:lineage('synthetic://erp/gl')}))});
  await env.call(PLANNER,'planRecord',{type:'kpi',version:1,scope:MKT,rows:months('2026-04','2026-10').map(m=>({values:{business:'biz-saas',metric:'lead-conversion',month:m,value:0.12},units:{value:'ratio'},recordedAt:closeOf(m),purposes:PURPOSES,lineage:lineage('synthetic://ma/leads')}))});
  await t.test('ENT-2415 AC-01 budget, actual, resource constraints, probabilistic simulation, initiative comparison, approval and actual tracking run on departmental data with permissions',async t=>{
   await t.test('positive ENT-2415 the whole planning cycle runs through the API with independently expected figures',async()=>{
    // Budget: driver lines and consolidation match the documented method.
    const {sales,corp}=await createBudgets(env);chain.sales=sales;const con=await env.call(ANALYST,'budgetConsolidate',{budgets:[sales.id,corp.id]});
    const revenue=[...SALES_DRIVERS,...CORP_DRIVERS].reduce((s,d)=>s+expectedLine(d).revenue,0);assert.equal(con.company.revenue,revenue);
    // Actual: September closes and the variance reconciles to the generated truth.
    await env.call(APPROVER,'periodClose',{scope:SALES,period:'2026-09'});const v=(await env.call(ANALYST,'varianceAnalyze',{id:'var-'+tag(),scope:SALES,budget:sales.id,period:'2026-09',basis:'close'})).latest;
    const actual=truth.filter(x=>x.month==='2026-09'&&SALES_DRIVERS.some(d=>d.product===x.product)).reduce((s,x)=>s+x.amount,0),budget=SALES_DRIVERS.reduce((s,d)=>s+Math.round(d.units*d.retention*d.price),0);
    assert.ok(Math.abs(v.effects.total-(actual-budget))<1e-6);assert.ok(Math.abs(v.effects.residual)<1e-6);
    // Resources: the hire-early initiative is short of engineers until the hire arrives.
    const rp=await env.call(PLANNER,'resourcePlan',{id:'rp-'+tag(),scope:FIN,asOf:NOW(),...structuredClone(RESOURCE_PLAN)});assert.ok(rp.findings.some(f=>f.kind==='SHORTAGE'&&f.initiative==='ini-hire-early'));
    // Simulation and comparison on one dataset.
    const ds=await env.call(PLANNER,'planDerive',{id:'ds-'+tag(),kind:'dataset',scope:FIN,query:{type:'revenue',asOf:NOW(),purpose:'simulation',where:{product:'prod-basic'},periodFrom:'2026-01'}});
    chain.jobs=await scenarioJobs(env,{dataset:ds.id});const chosen=chain.jobs['ini-ads'];
    await env.call(ANALYST,'simJobVerify',{id:chosen.id});await env.call(APPROVER,'simJobApprove',{id:chosen.id,revision:(await env.call(ANALYST,'planRead',{id:chosen.id})).revision});
    chain.cmp=await env.call(ANALYST,'scenarioCompare',compareBody(chain.jobs));assert.equal(chain.cmp.interpretation.causal,false);
    // Approval and reflection into proposals only.
    const d=await env.call(ANALYST,'decisionPropose',{id:'dec-'+tag(),scope:FIN,comparison:chain.cmp.id,choice:'ini-ads',basis:'目標達成確率が最も高い',constraints:['データ担当1名の追加'],risks:['広告効果の不確実性'],owner:PLANNER,
     changes:{budget:{budget:sales.id,lines:[{key:'biz-saas:prod-basic:smb',field:'units',value:1600}]},headcount:{additions:[{business:'biz-saas',skill:'data',count:1,from:'2027-01'}]}}});
    await env.call(APPROVER,'decisionApprove',{id:d.id,revision:d.revision});chain.decision=await env.call(ANALYST,'decisionReflect',{id:d.id});assert.equal(chain.decision.state,'REFLECTED');
    // Tracking: rolling forecasts compare the decision with the October outcome.
    let s=await env.call(PLANNER,'forecastRoll',{id:'roll-'+tag(),scope:FIN,model:model.id,asOf:AT('2026-08'),owner:PLANNER,assumptions:ROLL_ASSUMPTIONS,track:[{decision:d.id,entity:{business:'biz-saas',product:'prod-basic'},period:'2026-10',output:'units'}]});
    for(const m of ['2026-09','2026-10','2026-11'])s=await env.call(PLANNER,'forecastRoll',{id:s.id,asOf:AT(m)});chain.series=s;
    const cmpr=await env.call(ANALYST,'forecastCompare',{id:s.id});assert.equal(cmpr.decisions[0].actual,truth.find(x=>x.product==='prod-basic'&&x.month==='2026-10').units);
    assert.equal(cmpr.decisions[0].withinInterval,false,'the October break falls outside the simulated range');assert.equal(s.state,'INVALID');
   });
  });
  await t.test('ENT-2415 AC-02 independent expectations, known distributions and baseline forecasts; future leakage, undisclosed information, unit mismatch, unauthorised aggregation, cancel races and restarts are counterexamples',async()=>{
   // Known distribution through the full job path.
   const known=await runJob(env,(await createJob(env,{model:(await createModel(env,{spec:{variables:{x:{dist:'normal',mean:500,sd:50}},outputs:{y:'x'},targets:{y:550}}})).model,trials:40000})).id);
   const p=0.15865525393145707;assert.ok(Math.abs(known.result.outputs.y.target.probability-p)<=4*Math.sqrt(p*(1-p)/40000));
   // Baseline forecast: the registered model beats seasonal naive, recomputed from the truth here.
   const preds=chain.model.evaluation.predictions,base=preds.reduce((s,x)=>s+Math.abs(x.actual-x.baseline)/x.actual,0)/preds.length;
   assert.ok(Math.abs(chain.model.evaluation.metrics.baseline.mape-base)<1e-6);assert.ok(chain.model.evaluation.metrics.model.mape<base);
   // Future information.
   await rejects(env.call(ANALYST,'planQuery',{type:'revenue',asOf:'2099-01-01T00:00:00.000Z',purpose:'forecast'}),'FUTURE_INFORMATION');
   const leak=await env.call(PLANNER,'planDerive',{id:'ts-'+tag(),kind:'training-set',scope:FIN,training:{asOf:NOW(),purpose:'forecast',entity:['business','product'],target:{type:'revenue',measure:'units'},features:[{name:'lag12',type:'revenue',measure:'units',lag:12},{name:'lag1',type:'revenue',measure:'units',lag:1}],periodFrom:'2024-01',periodTo:'2026-09',availability:'latest'}});
   assert.equal((await train(env,{declaration:(await declare(env)).id,dataset:leak.id,split:{trainTo:'2025-06',validationTo:'2025-12',evaluationTo:'2026-09'}})).state,'REJECTED_LEAKAGE');
   await rejects(env.call(PLANNER,'forecastRoll',{id:'roll-'+tag(),scope:FIN,model:chain.model.id,asOf:AT('2026-07'),owner:PLANNER}),'FUTURE_INFORMATION');
   // Undisclosed information: an unpublished M&A pipeline reaches only the case members.
   const unit='unit-'+tag();
   await env.call(PLANNER,'infoCreate',{id:unit,scope:SALES,title:'合成M&A案件',caseId:'deal-'+unit,legalEntityId:'synthetic-co',state:'CONSIDERING',items:{pipeline:{label:'対象会社の受注見込',value:'480000000',classification:'CONFIDENTIAL'}},purposes:['forecast'],validFrom:'2026-11-01T00:00:00.000Z',basis:[{source:'synthetic://board',label:'取締役会（合成）'}],recheckDue:'2099-12-31T00:00:00.000Z'});
   await env.call(PLANNER,'planRecord',{type:'deal',version:1,scope:SALES,rows:[{values:{deal:'deal-ma',business:'biz-saas',customer:'合成買収対象',expectedAmount:480000000,plannedMonth:'2027-04'},validFrom:'2026-11-01T00:00:00.000Z',units:{expectedAmount:'JPY'},recordedAt:NOW(),purposes:['forecast'],infoUnit:{unit,item:'pipeline'},lineage:lineage('synthetic://ma')}]});
   assert.equal((await env.call(APPROVER,'planQuery',{type:'deal',asOf:NOW(),purpose:'forecast'})).count,0);assert.equal((await env.call(PLANNER,'planQuery',{type:'deal',asOf:NOW(),purpose:'forecast'})).count,1);
   const mixed=await env.call(PLANNER,'planDerive',{id:'agg-'+tag(),kind:'aggregate',scope:SALES,query:{type:'deal',asOf:NOW(),purpose:'forecast',aggregate:{measure:'expectedAmount',by:['business']}}});await rejects(env.call(APPROVER,'planRead',{id:mixed.id}),'NOT_FOUND');
   // Unit mismatch and unauthorised aggregation.
   await rejects(env.call(PLANNER,'planRecord',{type:'cost',version:1,scope:FIN,rows:[{values:{business:'biz-saas',account:'ads',month:'2026-10',amount:1000,series:'actual'},units:{amount:'USD'},recordedAt:closeOf('2026-10'),purposes:PURPOSES,lineage:lineage()}]}),'UNIT_MISMATCH');
   await rejects(env.call(ANALYST,'planQuery',{type:'headcount',asOf:NOW(),purpose:'workforce-planning',aggregate:{measure:'salary',by:['person']}}),'PERMISSION_DENIED');
   const small=await env.call(ANALYST,'planQuery',{type:'headcount',asOf:NOW(),purpose:'workforce-planning',periodFrom:'2026-10',aggregate:{measure:'salary',by:['skill']}});assert.ok(small.groups.some(g=>g.suppressed));
   assert.ok(!JSON.stringify(small).includes(String(PEOPLE.find(x=>x.skill==='data').salary)));
   // Cancel race and restart in the middle of a job.
   const m=await createModel(env,{spec:{variables:{x:{dist:'lognormal',mu:1,sigma:0.2}},outputs:{y:'x'}}});
   const racing=await createJob(env,{model:m.model,trials:20000});await env.call(WORKER,'simJobStep',{id:racing.id});
   await Promise.allSettled([env.call(ANALYST,'simJobCancel',{id:racing.id,reason:'取消競合'}),env.call(WORKER,'simJobStep',{id:racing.id})]);
   const raced=await env.call(ANALYST,'planRead',{id:racing.id});assert.deepEqual([raced.state,raced.result],['CANCELLED',null]);
   const reference=await runJob(env,(await createJob(env,{model:m.model,seed:5,trials:20000})).id),half=await createJob(env,{model:m.model,seed:5,trials:20000});await env.call(WORKER,'simJobStep',{id:half.id});
   env.restart();let x;do{x=await env.f.kernel.enterprise(env.f.credentials[WORKER],{operation:'simJobStep',body:{id:half.id},key:randomUUID()});}while(x.state==='RUNNING');
   assert.equal(x.resultDigest,reference.resultDigest);
  });
  await t.test('ENT-2415 AC-03 model evaluation, business acceptance and production connection are separate and nothing is complete before independent review',async()=>{
   const before=(await env.f.owner.query('SELECT count(*)::int n FROM outbox')).rows[0].n;
   const a=await env.call(ANALYST,'planAcceptance',{decision:chain.decision.id,forecast:chain.model.id});
   assert.ok(a.modelEvaluation.jobs.find(j=>j.initiative==='ini-ads').approved);assert.equal(a.modelEvaluation.forecast.state,'APPROVED');
   assert.deepEqual([a.businessAcceptance.state,a.businessAcceptance.approvedBy,a.businessAcceptance.choice],['REFLECTED',APPROVER,'ini-ads']);
   assert.equal(a.productionConnection.state,'NOT_CONNECTED');assert.ok(a.productionConnection.proposals.every(x=>x.proposalState==='PROPOSED'&&x.confirmedBudgetChanged!==true));
   assert.equal(a.independentReview.state,'PENDING');assert.equal(a.complete,false);
   assert.equal((await env.call(ANALYST,'planRead',{id:chain.sales.id})).revision,chain.sales.revision,'the confirmed budget was not changed');
   assert.equal((await env.f.owner.query('SELECT count(*)::int n FROM outbox')).rows[0].n,before,'no external effect is queued by planning');
   // A model approval does not accept a business decision, and a decision does not approve a model.
   const other=await env.call(ANALYST,'decisionPropose',{id:'dec-'+tag(),scope:FIN,comparison:chain.cmp.id,choice:'ini-status-quo',basis:'比較用',constraints:[],risks:[],owner:PLANNER,changes:{headcount:{additions:[{business:'biz-saas',skill:'engineer',count:1,from:'2027-02'}]}}});
   assert.equal((await env.call(ANALYST,'planAcceptance',{decision:other.id})).businessAcceptance.state,'PROPOSED');
   assert.ok(!(await env.call(ANALYST,'planAcceptance',{decision:other.id})).modelEvaluation.jobs.find(j=>j.initiative==='ini-status-quo').approved);
  });
  await t.test('ENT-2415 AC-04 rejection, conflict, expiry and failure recovery are verified against the audit trail, journal and database',async()=>{
   const ops=(await env.f.owner.query("SELECT DISTINCT record->>'operation' op FROM audit WHERE record->>'kind'='EnterpriseCommand'")).rows.map(x=>x.op);
   for(const op of ['planRecord','budgetConfirm','varianceAnalyze','resourcePlan','simJobStep','scenarioCompare','decisionApprove','decisionReflect','forecastRoll'])assert.ok(ops.includes(op),`${op} is audited`);
   assert.ok(env.f.journal.records().some(x=>x.operationKind==='planning-version'&&x.id===chain.decision.id&&x.state==='REFLECTED'));
   await rejects(env.call(ANALYST,'scenarioCompare',{...compareBody(chain.jobs),id:chain.cmp.id}),'CONFLICT');
   const d=await env.call(ANALYST,'decisionPropose',{id:'dec-'+tag(),scope:FIN,comparison:chain.cmp.id,choice:'ini-hire-early',basis:'同じ予算行',constraints:[],risks:[],owner:PLANNER,changes:{budget:{budget:chain.sales.id,lines:[{key:'biz-saas:prod-basic:smb',field:'units',value:1700}]}}});
   await env.call(APPROVER,'decisionApprove',{id:d.id,revision:d.revision});const key=randomUUID();
   env.inject('enterprise-before-audit');await rejects(env.f.kernel.enterprise(env.f.credentials[ANALYST],{operation:'decisionReflect',body:{id:d.id},key}),'UNAVAILABLE');
   const r=await env.f.kernel.enterprise(env.f.credentials[ANALYST],{operation:'decisionReflect',body:{id:d.id},key});assert.deepEqual([r.state,r.reflection.budget.code],['PARTIALLY_REFLECTED','CONFLICT']);
   const expiredReview=chain.series.reviews.find(v=>v.state==='OPEN');assert.ok(expiredReview,'an invalid forecast keeps an open owner review');
  });
  await t.test('negative-authorization ENT-2415 each department sees only its own data and nothing of the planning chain outside it',async()=>{
   assert.ok((await env.call(HR_ONLY,'planQuery',{type:'headcount',asOf:NOW(),purpose:'workforce-planning'})).count>0);assert.equal((await env.call(HR_ONLY,'planQuery',{type:'revenue',asOf:NOW(),purpose:'forecast'})).count,0);
   for(const id of [chain.cmp.id,chain.decision.id,chain.series.id,chain.sales.id])for(const who of [HR_ONLY,OUTSIDER])assert.equal(await rejects(env.call(who,'planRead',{id}),'NOT_FOUND'),await rejects(env.call(who,'planRead',{id:'missing-'+tag()}),'NOT_FOUND'));
   await rejects(env.call(HR_ONLY,'planAcceptance',{decision:chain.decision.id}),'NOT_FOUND');await rejects(env.call(ANALYST,'decisionApprove',{id:chain.decision.id,revision:chain.decision.revision}),'PERMISSION_DENIED');
  });
  await t.test('persistence ENT-2415 the acceptance status and every chain object survive a restart unchanged',async()=>{
   const before=await env.call(ANALYST,'planAcceptance',{decision:chain.decision.id,forecast:chain.model.id});env.restart();
   assert.deepEqual(await env.f.kernel.enterprise(env.f.credentials[ANALYST],{operation:'planAcceptance',body:{decision:chain.decision.id,forecast:chain.model.id},key:randomUUID()}),before);
  });
  await t.test('failure-recovery ENT-2415 a reflection whose acknowledgement was lost is reconciled without duplicate proposals',async()=>{
   const d=await env.call(ANALYST,'decisionPropose',{id:'dec-'+tag(),scope:FIN,comparison:chain.cmp.id,choice:'ini-hire-early',basis:'採用前倒し',constraints:[],risks:[],owner:PLANNER,changes:{headcount:{additions:[{business:'biz-saas',skill:'engineer',count:2,from:'2027-01'}]}}});
   await env.call(APPROVER,'decisionApprove',{id:d.id,revision:d.revision});const key=randomUUID();
   env.inject('enterprise-after-commit');await rejects(env.f.kernel.enterprise(env.f.credentials[ANALYST],{operation:'decisionReflect',body:{id:d.id},key}),'UNAVAILABLE');
   assert.equal((await env.f.kernel.enterpriseRecover(env.f.credentials[PLANNER])).recovered.length,1);
   assert.equal((await env.f.kernel.enterprise(env.f.credentials[ANALYST],{operation:'decisionReflect',body:{id:d.id},key})).state,'REFLECTED');
   assert.equal((await env.f.owner.query("SELECT count(*)::int n FROM enterprise_planning_objects WHERE kind='proposal' AND data->>'decision'=$1",[d.id])).rows[0].n,1);
  });
 }finally{await env.close();}
});
