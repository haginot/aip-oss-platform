import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {planningEnvironment,defineOntology,seedMasters,seedRevenue,seedHeadcount,createModel,createJob,runJob,rejects,tag,closeOf,lineage,PEOPLE,PURPOSES,
 PLANNER,APPROVER,ANALYST,HR_ONLY,OUTSIDER,FIN,SALES,HR} from './planning-harness.mjs';

// ENT-2411: typed planning ontology, declared joins/aggregations, point-in-time use and constraint propagation.
const NOW=()=>new Date().toISOString();
const revenueRow=(values,extra={})=>({values:{business:'biz-saas',product:'prod-basic',series:'actual',...values},units:{units:'count',amount:'JPY'},recordedAt:closeOf(values.month),purposes:PURPOSES,lineage:lineage(),...extra});
async function unit(env){
 const id='unit-'+tag();
 await env.call(PLANNER,'infoCreate',{id,scope:SALES,title:'合成M&A案件',caseId:'deal-'+id,legalEntityId:'synthetic-co',state:'CONSIDERING',
  items:{pipeline:{label:'対象会社の受注見込',value:'480000000',classification:'CONFIDENTIAL'}},purposes:['forecast','deal-evaluation'],validFrom:'2026-11-01T00:00:00.000Z',
  basis:[{source:'synthetic://board',label:'取締役会（合成）'}],recheckDue:'2099-12-31T00:00:00.000Z'});
 return id;
}

test('ENT-2411 semantic data contract',async t=>{
 const env=await planningEnvironment();
 try{
  await defineOntology(env);await seedMasters(env);const truth=await seedRevenue(env);await seedHeadcount(env);
  const query=(who,body)=>env.call(who,'planQuery',{asOf:NOW(),purpose:'forecast',...body});
  await t.test('ENT-2411 AC-01 business, product, deal, contract, revenue, cost, headcount, equipment, initiative and KPI carry grain, unit, currency, fiscal period, valid time, definition version and lineage',async t=>{
   await t.test('positive ENT-2411 a typed revenue record is related to its product and business and keeps its lineage',async()=>{
    const {definitions}=await env.call(ANALYST,'planDefinitions',{});
    assert.deepEqual(definitions.map(d=>d.type).sort(),['business','contract','cost','deal','equipment','headcount','initiative','kpi','product','revenue']);
    const revenue=definitions.find(d=>d.type==='revenue');assert.deepEqual(revenue.grain,['business','product','month']);
    assert.deepEqual(revenue.relations,[{field:'business',to:'business'},{field:'product',to:'product'}]);
    assert.deepEqual({unit:revenue.fields.amount.unit,currency:revenue.fields.amount.currency,aggregation:revenue.fields.amount.aggregation},{unit:'currency',currency:'JPY',aggregation:'sum'});
    const r=await query(ANALYST,{type:'revenue',where:{product:'prod-pro',month:'2026-04'},join:[{field:'product',attributes:['name']}]});
    const expected=truth.find(x=>x.product==='prod-pro'&&x.month==='2026-04');
    assert.equal(r.count,1);const row=r.rows[0];
    assert.deepEqual([row.values.units,row.values.amount],[expected.units,expected.amount]);
    assert.deepEqual(row.fiscal,{year:2026,period:1});assert.equal(row.validFrom,'2026-04-01T00:00:00.000Z');assert.equal(row.validTo,'2026-05-01T00:00:00.000Z');
    assert.equal(row.recordedAt,closeOf('2026-04'));assert.equal(row.definitionVersion,1);assert.equal(row.lineage.source,'synthetic://erp/sales-ledger');
    assert.deepEqual(row.joined.product,{name:'プロ'});
    // The declared sum rule reproduces the independently generated total for fiscal H1 2026.
    const h1=await query(ANALYST,{type:'revenue',periodFrom:'2026-04',periodTo:'2026-09',aggregate:{measure:'amount',by:['business']}});
    for(const g of h1.groups)assert.equal(g.value,truth.filter(x=>x.business===g.business&&x.month>='2026-04'&&x.month<='2026-09').reduce((s,x)=>s+x.amount,0));
    assert.equal(h1.aggregate.currency,'JPY');assert.equal(h1.aggregate.rule,'sum');
   });
   // Every other entity type accepts typed records related through declared keys.
   await env.call(PLANNER,'planRecord',{type:'initiative',version:1,scope:FIN,rows:[{values:{initiative:'ini-hire-early',business:'biz-saas',name:'採用前倒し',owner:PLANNER},validFrom:'2026-10-01T00:00:00.000Z',recordedAt:NOW(),purposes:PURPOSES,lineage:lineage('synthetic://plan/initiatives')}]});
   await env.call(PLANNER,'planRecord',{type:'equipment',version:1,scope:FIN,rows:[{values:{equipment:'srv-01',month:'2026-10',business:'biz-saas',capacityHours:720,usedHours:610},units:{capacityHours:'hours',usedHours:'hours'},recordedAt:closeOf('2026-10'),purposes:PURPOSES,lineage:lineage('synthetic://it/capacity')}]});
   await env.call(PLANNER,'planRecord',{type:'contract',version:1,scope:SALES,rows:[{values:{contract:'ct-001',month:'2026-10',business:'biz-saas',segment:'enterprise',usage:120,tickets:2,tenure:14,churned:0,monthlyFee:298000},units:{usage:'hours',tickets:'count',tenure:'months',churned:'count',monthlyFee:'JPY'},recordedAt:closeOf('2026-10'),purposes:PURPOSES,lineage:lineage('synthetic://crm/contracts')}]});
   const ini=await query(ANALYST,{type:'initiative',join:[{field:'business',attributes:['name']}]});assert.equal(ini.rows[0].joined.business.name,'SaaS事業');assert.equal(ini.rows[0].validTo,'2100-01-01T00:00:00.000Z');
   assert.equal((await query(ANALYST,{type:'equipment'})).rows[0].values.usedHours,610);
  });
  await t.test('ENT-2411 AC-02 joins only by declared type, key and aggregation rules and use only data available at the forecast time',async()=>{
   await rejects(query(ANALYST,{type:'revenue',join:[{field:'series',attributes:['name']}]}),'INVALID_JOIN');
   await rejects(query(ANALYST,{type:'revenue',join:[{field:'product',attributes:['name'],match:'text-similarity'}]}),'INVALID_JOIN');
   await rejects(env.call(PLANNER,'planRecord',{type:'revenue',version:1,scope:SALES,rows:[revenueRow({product:'prod-unknown',month:'2026-10',units:1,amount:1})]}),'INVALID_REFERENCE');
   await rejects(env.call(PLANNER,'planRecord',{type:'revenue',version:1,scope:SALES,rows:[revenueRow({product:'prod-basic',month:'2021-01',units:1,amount:1},{units:{units:'count',amount:'USD'}})]}),'UNIT_MISMATCH');
   await rejects(env.call(PLANNER,'planRecord',{type:'revenue',version:1,scope:SALES,rows:[revenueRow({month:'2026-09',units:1,amount:1})]}),'DOUBLE_COUNT');
   await rejects(env.call(PLANNER,'planRecord',{type:'revenue',version:1,scope:SALES,rows:[revenueRow({month:'2021-02',units:1,amount:1}),revenueRow({month:'2021-02',units:2,amount:2})]}),'DOUBLE_COUNT');
   await env.call(PLANNER,'planRecord',{type:'kpi',version:1,scope:MKT_SCOPE(),rows:[{values:{business:'biz-saas',metric:'nps',month:'2026-10',value:0.31},units:{value:'ratio'},recordedAt:closeOf('2026-10'),purposes:PURPOSES,lineage:lineage('synthetic://survey')}]});
   await rejects(query(ANALYST,{type:'kpi',aggregate:{measure:'value',by:['business']}}),'INVALID_AGGREGATION');
   // Bitemporal as-of: a correction recorded now is invisible to an earlier forecast time.
   const before=NOW();const original=truth.find(x=>x.product==='prod-basic'&&x.month==='2026-09');
   await new Promise(r=>setTimeout(r,20));
   await env.call(PLANNER,'planRecord',{type:'revenue',version:1,scope:SALES,rows:[revenueRow({month:'2026-09',units:original.units+10,amount:(original.units+10)*9800},{recordedAt:NOW(),correction:{reason:'修正仕訳（合成）'},lineage:lineage('synthetic://erp/sales-ledger','JE-0901')})]});
   const at=async asOf=>(await env.call(ANALYST,'planQuery',{type:'revenue',asOf,purpose:'forecast',where:{product:'prod-basic',month:'2026-09'}})).rows[0];
   assert.equal((await at(before)).values.units,original.units);assert.equal((await at(NOW())).values.units,original.units+10);assert.equal((await at(NOW())).version,2);
   assert.equal(await at('2026-10-01T00:00:00.000Z'),undefined,'September actuals were not available before the close');
   await rejects(query(ANALYST,{type:'revenue',asOf:'2099-01-01T00:00:00.000Z'}),'FUTURE_INFORMATION');
   await rejects(env.call(PLANNER,'planRecord',{type:'revenue',version:1,scope:SALES,rows:[revenueRow({month:'2021-03',units:1,amount:1},{recordedAt:'2099-01-01T00:00:00.000Z'})]}),'FUTURE_INFORMATION');
   // Point-in-time features: a value is used only if it was recorded before the prediction time.
   const training=availability=>env.call(PLANNER,'planDerive',{id:'ts-'+tag(),kind:'training-set',scope:FIN,training:{asOf:NOW(),purpose:'forecast',entity:['business','product'],target:{type:'revenue',measure:'units'},features:[{name:'lag1',type:'revenue',measure:'units',lag:1},{name:'lag12',type:'revenue',measure:'units',lag:12}],periodFrom:'2025-01',periodTo:'2026-10',availability}});
   const pit=await training('point-in-time');
   assert.ok(pit.content.rows.length>=60);
   for(const row of pit.content.rows){assert.equal(row.features.lag1,null,'last month closes after the prediction time');for(const v of Object.values(row.featureRecordedAt))if(v)assert.ok(Date.parse(v)<=Date.parse(row.predictionTime));}
   const naive=await training('latest');assert.ok(naive.content.rows.some(row=>row.featureRecordedAt.lag1&&Date.parse(row.featureRecordedAt.lag1)>Date.parse(row.predictionTime)),'the naive join would use future information');
   await rejects(env.call(PLANNER,'planDerive',{id:'ts-'+tag(),kind:'training-set',scope:FIN,training:{asOf:NOW(),purpose:'forecast',entity:['product'],target:{type:'revenue',measure:'units'},features:[{name:'lag12',type:'revenue',measure:'units',lag:12}],periodFrom:'2025-01',periodTo:'2025-12',availability:'point-in-time'}}),'INVALID_JOIN');
   // A changed meaning of a measure cannot be combined with the old one.
   await env.call(PLANNER,'planRecord',{type:'cost',version:1,scope:FIN,rows:[{values:{business:'biz-saas',account:'cloud',month:'2026-09',amount:3200000,series:'actual'},units:{amount:'JPY'},recordedAt:closeOf('2026-09'),purposes:PURPOSES,lineage:lineage()}]});
   const cost2=structuredClone((await env.call(PLANNER,'planDefinitions',{type:'cost'})).definitions[0]);
   await env.call(PLANNER,'planDefine',{type:'cost',version:2,description:'費用（税込）',grain:cost2.grain,fields:{...cost2.fields,amount:{...cost2.fields.amount,meaning:'税込費用'}},minGroupSize:3});
   await env.call(PLANNER,'planRecord',{type:'cost',version:2,scope:FIN,rows:[{values:{business:'biz-saas',account:'cloud',month:'2026-10',amount:3600000,series:'actual'},units:{amount:'JPY'},recordedAt:closeOf('2026-10'),purposes:PURPOSES,lineage:lineage()}]});
   await rejects(query(ANALYST,{type:'cost',aggregate:{measure:'amount',by:['business']}}),'DEFINITION_MISMATCH');
   assert.equal((await query(ANALYST,{type:'cost',definitionVersion:1,aggregate:{measure:'amount',by:['business']}})).groups[0].value,3200000);
   await rejects(env.call(PLANNER,'planDefine',{type:'cost',version:3,description:'粒度変更',grain:['business','month'],fields:cost2.fields}),'DEFINITION_MISMATCH');
  });
  await t.test('ENT-2411 AC-03 row, column, purpose and undisclosed-information constraints propagate to features, aggregates, training sets, model artifacts and simulation outputs',async()=>{
   // Rows: the HR-only user sees no sales revenue.
   assert.equal((await query(HR_ONLY,{type:'revenue'})).count,0);
   // Columns: the analyst may not see or filter personal data; small groups of people are suppressed.
   const hc=await env.call(ANALYST,'planQuery',{type:'headcount',asOf:NOW(),purpose:'workforce-planning',periodFrom:'2026-10'});
   assert.ok(hc.count>0);for(const row of hc.rows){assert.ok(!('person' in row.values)&&!('salary' in row.values));}
   await rejects(env.call(ANALYST,'planQuery',{type:'headcount',asOf:NOW(),purpose:'workforce-planning',fields:['salary']}),'PERMISSION_DENIED');
   await rejects(env.call(ANALYST,'planQuery',{type:'headcount',asOf:NOW(),purpose:'workforce-planning',where:{person:'emp-001'}}),'PERMISSION_DENIED');
   const bySkill=await env.call(ANALYST,'planQuery',{type:'headcount',asOf:NOW(),purpose:'workforce-planning',periodFrom:'2026-10',aggregate:{measure:'salary',by:['skill']}});
   const people=skill=>PEOPLE.filter(p=>p.skill===skill);
   for(const g of bySkill.groups){
    if(people(g.skill).length<3){assert.equal(g.suppressed,true);assert.equal(g.value,null);assert.deepEqual(g.records,[]);}
    else assert.equal(g.value,people(g.skill).reduce((s,p)=>s+p.salary,0));
   }
   assert.equal(bySkill.constraints.personal,false);assert.equal(bySkill.constraints.classification,'CONFIDENTIAL');
   const full=await env.call(PLANNER,'planQuery',{type:'headcount',asOf:NOW(),purpose:'workforce-planning',periodFrom:'2026-10',aggregate:{measure:'salary',by:['skill']}});
   assert.ok(full.groups.every(g=>!g.suppressed));assert.equal(full.constraints.personal,true);
   // Purpose: payroll rows are not available for a sales forecast.
   assert.equal((await env.call(PLANNER,'planQuery',{type:'headcount',asOf:NOW(),purpose:'forecast'})).count,0);
   // Undisclosed: a deal tied to an unpublished M&A case is used only by its participants.
   const u=await unit(env);
   await env.call(PLANNER,'planRecord',{type:'deal',version:1,scope:SALES,rows:[
    {values:{deal:'deal-open-1',business:'biz-saas',customer:'合成顧客A',expectedAmount:12000000,plannedMonth:'2027-01'},validFrom:'2026-11-01T00:00:00.000Z',units:{expectedAmount:'JPY'},recordedAt:NOW(),purposes:PURPOSES,lineage:lineage('synthetic://crm/deals')},
    {values:{deal:'deal-ma-1',business:'biz-saas',customer:'合成買収対象',expectedAmount:480000000,plannedMonth:'2027-04'},validFrom:'2026-11-01T00:00:00.000Z',units:{expectedAmount:'JPY'},recordedAt:NOW(),purposes:['forecast'],infoUnit:{unit:u,item:'pipeline'},lineage:lineage('synthetic://ma/pipeline')}]});
   const pipeline=who=>env.call(who,'planQuery',{type:'deal',asOf:NOW(),purpose:'forecast',aggregate:{measure:'expectedAmount',by:['business']}});
   assert.equal((await pipeline(PLANNER)).groups[0].value,492000000);assert.equal((await pipeline(APPROVER)).groups[0].value,12000000);
   const deals=await env.call(APPROVER,'planQuery',{type:'deal',asOf:NOW(),purpose:'forecast'});assert.deepEqual(deals.rows.map(x=>x.values.deal),['deal-open-1']);assert.ok(!JSON.stringify(deals).includes('合成買収対象'));
   const derived=await env.call(PLANNER,'planDerive',{id:'agg-'+tag(),kind:'aggregate',scope:SALES,query:{type:'deal',asOf:NOW(),purpose:'forecast',aggregate:{measure:'expectedAmount',by:['business']}}});
   assert.deepEqual(derived.constraints.units.map(x=>x.unit),[u]);assert.deepEqual(derived.constraints.purposes,['forecast']);
   await rejects(env.call(APPROVER,'planRead',{id:derived.id}),'NOT_FOUND');
   assert.equal((await env.call(PLANNER,'planRead',{id:derived.id})).content.groups[0].value,492000000);
   // Training sets inherit the sales scope: the HR-only user cannot see one.
   const ts=await env.call(PLANNER,'planDerive',{id:'ts-'+tag(),kind:'training-set',scope:FIN,training:{asOf:NOW(),purpose:'forecast',entity:['business','product'],target:{type:'revenue',measure:'units'},features:[{name:'lag12',type:'revenue',measure:'units',lag:12}],periodFrom:'2026-01',periodTo:'2026-06',availability:'point-in-time'}});
   assert.ok(ts.constraints.scopes.some(s=>s.departmentId==='synthetic-sales'));await rejects(env.call(HR_ONLY,'planRead',{id:ts.id}),'NOT_FOUND');
   await rejects(env.call(PLANNER,'planRead',{id:ts.id,purpose:'workforce-planning'}),'PERMISSION_DENIED');
   // Model artifacts and simulation outputs inherit the undisclosed case: non-participants cannot tell them from missing objects.
   const model=await createModel(env,{purpose:'forecast',inputs:[derived.id],spec:{variables:{pipeline:{dist:'uniform',min:0.2,max:0.6}},outputs:{expected:'pipeline*492000000'}}});
   assert.deepEqual(model.constraints.units.map(x=>x.unit),[u]);
   const job=await runJob(env,(await createJob(env,{model:model.model,purpose:'forecast',trials:2000,who:PLANNER})).id);assert.equal(job.state,'SUCCEEDED');
   for(const id of [model.id,job.id])assert.equal(await rejects(env.call(APPROVER,'planRead',{id}),'NOT_FOUND'),await rejects(env.call(APPROVER,'planRead',{id:id+'-missing'}),'NOT_FOUND'));
   assert.ok(!(await env.call(APPROVER,'planList',{})).items.some(x=>[model.id,job.id].includes(x.id)));
   // Record IDs embed the person key, so readers without personal-data access get opaque references only.
   assert.ok(!JSON.stringify(bySkill).includes('emp-')&&!JSON.stringify(hc).includes('emp-'));assert.ok(JSON.stringify(full).includes('emp-001'));
  });
  await t.test('ENT-2411 AC-04 rejection, conflict, staleness and failure recovery are verified against persisted state',async()=>{
   const a=await env.call(PLANNER,'planDerive',{id:'ds-'+tag(),kind:'dataset',scope:SALES,query:{type:'revenue',asOf:NOW(),purpose:'forecast',where:{product:'prod-pro'},periodFrom:'2026-07'}});
   await rejects(env.call(PLANNER,'planDerive',{id:a.id,kind:'dataset',scope:SALES,query:{type:'revenue',asOf:NOW(),purpose:'forecast'}}),'CONFLICT');
   await rejects(env.call(PLANNER,'planDefine',{type:'kpi',version:1,description:'重複',grain:['business','metric','month'],fields:{business:{role:'ref',ref:'business',classification:'INTERNAL'},metric:{role:'key',classification:'INTERNAL'},month:{role:'period',classification:'INTERNAL'},value:{role:'measure',unit:'ratio',aggregation:'none',classification:'CONFIDENTIAL'}}}),'CONFLICT');
   assert.equal((await env.call(ANALYST,'planRead',{id:a.id})).stale,false);
   const x=truth.find(r=>r.product==='prod-pro'&&r.month==='2026-08');
   await env.call(PLANNER,'planRecord',{type:'revenue',version:1,scope:SALES,rows:[revenueRow({product:'prod-pro',month:'2026-08',units:x.units-1,amount:(x.units-1)*29800},{recordedAt:NOW(),correction:{reason:'返品（合成）'}})]});
   const stale=await env.call(ANALYST,'planRead',{id:a.id});assert.equal(stale.stale,true);assert.deepEqual(stale.changedRecords,['revenue:biz-saas:prod-pro:2026-08']);
   const denied=(await env.f.owner.query("SELECT count(*)::int AS n FROM audit WHERE record->>'kind'='Denied' AND record->>'operation' LIKE 'enterprise:plan%'")).rows[0].n;assert.ok(denied>=5,'rejections are audited');
  });
  await t.test('negative-authorization ENT-2411 other tenants, other departments and limited readers cannot tell artifacts from missing ones',async()=>{
   const a=await env.call(PLANNER,'planDerive',{id:'ds-'+tag(),kind:'dataset',scope:SALES,query:{type:'revenue',asOf:NOW(),purpose:'forecast',periodFrom:'2026-10'}});
   for(const who of [OUTSIDER,HR_ONLY,'reader'])assert.equal(await rejects(env.call(who,'planRead',{id:a.id}),'NOT_FOUND'),await rejects(env.call(who,'planRead',{id:'ds-missing-0000'}),'NOT_FOUND'));
   assert.ok(!(await env.call(HR_ONLY,'planList',{})).items.some(x=>x.id===a.id));
   await rejects(env.call(ANALYST,'planRecord',{type:'revenue',version:1,scope:SALES,rows:[revenueRow({month:'2021-04',units:1,amount:1})]}),'PERMISSION_DENIED');
   await rejects(env.call(HR_ONLY,'planRecord',{type:'revenue',version:1,scope:SALES,rows:[revenueRow({month:'2021-04',units:1,amount:1})]}),'NOT_FOUND');
  });
  await t.test('persistence ENT-2411 definitions, records, artifacts and their history survive a restart',async()=>{
   const a=await env.call(PLANNER,'planDerive',{id:'ds-'+tag(),kind:'dataset',scope:SALES,query:{type:'revenue',asOf:NOW(),purpose:'forecast',periodFrom:'2026-10'}});
   env.restart();const call=(who,op,body)=>env.f.kernel.enterprise(env.f.credentials[who],{operation:op,body,key:randomUUID()});
   const again=await call(ANALYST,'planRead',{id:a.id});assert.equal(again.contentDigest,a.contentDigest);
   assert.equal((await call(ANALYST,'planDefinitions',{type:'revenue'})).definitions.length,1);
   assert.equal((await call(ANALYST,'planQuery',{type:'revenue',asOf:NOW(),purpose:'forecast'})).count,truth.length);
   assert.deepEqual((await call(ANALYST,'planHistory',{id:a.id})).events.map(e=>e.event),['DERIVED']);
  });
  await t.test('failure-recovery ENT-2411 an import interrupted before commit leaves nothing behind and is applied once on retry',async()=>{
   const key=randomUUID(),body={type:'revenue',version:1,scope:SALES,rows:[revenueRow({month:'2021-05',units:5,amount:49000})]};
   env.inject('enterprise-before-audit');await rejects(env.f.kernel.enterprise(env.f.credentials[PLANNER],{operation:'planRecord',body,key}),'UNAVAILABLE');
   const count=async()=>(await env.f.owner.query("SELECT count(*)::int AS n FROM enterprise_planning_records WHERE id='revenue:biz-saas:prod-basic:2021-05'")).rows[0].n;
   assert.equal(await count(),0);
   const first=await env.f.kernel.enterprise(env.f.credentials[PLANNER],{operation:'planRecord',body,key});const replay=await env.f.kernel.enterprise(env.f.credentials[PLANNER],{operation:'planRecord',body,key});
   assert.deepEqual(replay,first);assert.equal(await count(),1);
   await rejects(env.f.kernel.enterprise(env.f.credentials[PLANNER],{operation:'planRecord',body:{...body,rows:[revenueRow({month:'2021-05',units:6,amount:58800})]},key}),'IDEMPOTENCY_MISMATCH');
  });
 }finally{await env.close();}
});
function MKT_SCOPE(){return {...SALES,departmentId:'synthetic-marketing'};}
