import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {planningEnvironment,defineOntology,seedMasters,createBudgets,expectedLine,rejects,tag,RULES,SALES_DRIVERS,CORP_DRIVERS,
 PLANNER,APPROVER,ANALYST,HR_ONLY,OUTSIDER,FIN,SALES,MKT} from './planning-harness.mjs';

// ENT-2401: driver-based budgets with versions, consolidation, elimination and shared rules.
const sum=(lines,k)=>lines.reduce((s,l)=>s+expectedLine(l)[k],0);
const create=(env,body)=>env.call(PLANNER,'budgetCreate',{id:'b-'+tag(),scope:MKT,fiscalYear:2026,owner:PLANNER,rules:RULES,assumptions:[{id:'a',text:'前提'}],drivers:[{...SALES_DRIVERS[0],segment:'partner'}],...body});

test('ENT-2401 driver-based budgets contract',async t=>{
 const env=await planningEnvironment();
 try{
  await defineOntology(env);await seedMasters(env);
  await t.test('ENT-2401 AC-01 budgets are built from volume, price, retention, cost and headcount drivers by business, product and segment, with versions, assumptions and owners',async t=>{
   await t.test('positive ENT-2401 a sales budget is computed from its drivers, revised to a second version and confirmed by a second person',async()=>{
    const {sales}=await createBudgets(env,{confirm:false});
    for(const [i,d] of SALES_DRIVERS.entries())assert.deepEqual(sales.current.lines[i].annual,{units:d.units*d.retention*12,...expectedLine(d)});
    assert.equal(sales.current.totals.revenue,sum(SALES_DRIVERS,'revenue'));assert.equal(sales.owner,PLANNER);assert.deepEqual(sales.current.assumptions.map(a=>a.id),['price','retention']);
    const drivers=SALES_DRIVERS.map(d=>d.product==='prod-pro'?{...d,price:31800}:d);
    const v2=await env.call(PLANNER,'budgetRevise',{id:sales.id,revision:sales.revision,drivers,assumptions:[{id:'price',text:'プロ版を2,000円値上げ'}],reason:'価格改定案'});
    assert.equal(v2.versions.length,2);assert.equal(v2.versions[0].digest,sales.current.digest);assert.equal(v2.current.totals.revenue,sum(drivers,'revenue'));
    const confirmed=await env.call(APPROVER,'budgetConfirm',{id:sales.id,revision:v2.revision});assert.deepEqual([confirmed.state,confirmed.confirmed.version,confirmed.confirmed.digest],['CONFIRMED',2,v2.current.digest]);
   });
   await rejects(create(env,{drivers:[{...SALES_DRIVERS[0],business:'biz-consult'}]}),'INVALID_REFERENCE');
   await rejects(create(env,{drivers:[{...SALES_DRIVERS[0],product:'prod-unknown'}]}),'INVALID_REFERENCE');
   await rejects(create(env,{drivers:[SALES_DRIVERS[0],SALES_DRIVERS[0]]}),'DOUBLE_COUNT');
   await rejects(create(env,{drivers:[{...SALES_DRIVERS[0],retention:1.2}]}),'INVALID_ARGUMENT');
   await rejects(create(env,{owner:'nobody'}),'INVALID_ARGUMENT');
  });
  await t.test('ENT-2401 AC-02 department budgets consolidate to the company with intercompany elimination and shared period, currency and allocation rules; double counting and definition mismatch are rejected',async()=>{
   const {sales,corp}=await createBudgets(env);const c=await env.call(ANALYST,'budgetConsolidate',{budgets:[sales.id,corp.id]});
   const ic=1200000,pool=12000000;
   const revenue=sum(SALES_DRIVERS,'revenue')+ic+sum(CORP_DRIVERS,'revenue')-ic,cost=sum(SALES_DRIVERS,'cogs')+sum(SALES_DRIVERS,'personnel')+sum(CORP_DRIVERS,'cogs')+sum(CORP_DRIVERS,'personnel')+ic-ic+pool;
   assert.deepEqual(c.company,{revenue,cost,profit:revenue-cost});assert.deepEqual(c.eliminations.map(e=>e.amount),[ic]);
   assert.deepEqual(c.allocation,{[sales.id]:9000000,[corp.id]:3000000},'shared IT allocated by headcount 9:3');assert.equal(c.confirmed,true);
   const odd=await createBudgets(env,{pool:1000001});const oc=await env.call(ANALYST,'budgetConsolidate',{budgets:[odd.sales.id,odd.corp.id]});
   assert.deepEqual(Object.values(oc.allocation),[750001,250000],'largest remainder keeps the allocation exact');
   await rejects(env.call(ANALYST,'budgetConsolidate',{budgets:[sales.id,corp.id,(await create(env,{rules:{...RULES,fiscalYearStartMonth:1}})).id]}),'DEFINITION_MISMATCH');
   await rejects(env.call(ANALYST,'budgetConsolidate',{budgets:[sales.id,(await create(env,{rules:{...RULES,currency:'USD'}})).id]}),'DEFINITION_MISMATCH');
   await rejects(env.call(ANALYST,'budgetConsolidate',{budgets:[sales.id,(await create(env,{fiscalYear:2027})).id]}),'DEFINITION_MISMATCH');
   await rejects(env.call(ANALYST,'budgetConsolidate',{budgets:[sales.id,(await create(env,{drivers:[SALES_DRIVERS[0]]})).id]}),'DOUBLE_COUNT');
   await rejects(env.call(ANALYST,'budgetConsolidate',{budgets:[sales.id,sales.id]}),'DOUBLE_COUNT');
   const lone=await createBudgets(env,{confirm:false});await rejects(env.call(ANALYST,'budgetConsolidate',{budgets:[lone.sales.id]}),'IC_UNMATCHED');
   const skew=await create(env,{intercompany:[{ref:'ic-skew',counterparty:'synthetic-corporate',side:'revenue',amount:5}]}),skew2=await env.call(PLANNER,'budgetCreate',{id:'b-'+tag(),scope:FIN,fiscalYear:2026,owner:PLANNER,rules:RULES,assumptions:[{id:'a',text:'前提'}],drivers:[{...CORP_DRIVERS[0],segment:'smb'}],intercompany:[{ref:'ic-skew',counterparty:'synthetic-marketing',side:'cost',amount:6}]});
   await rejects(env.call(ANALYST,'budgetConsolidate',{budgets:[skew.id,skew2.id]}),'IC_MISMATCH');
  });
  await t.test('ENT-2401 AC-03 rejection, conflict, immutability of confirmed budgets and failure recovery are verified against persisted state',async()=>{
   const {sales}=await createBudgets(env,{confirm:false});
   await rejects(env.call(PLANNER,'budgetCreate',{id:sales.id,scope:SALES,fiscalYear:2026,owner:PLANNER,rules:RULES,assumptions:[],drivers:SALES_DRIVERS}),'CONFLICT');
   await rejects(env.call(PLANNER,'budgetRevise',{id:sales.id,revision:sales.revision+1,drivers:SALES_DRIVERS,assumptions:[],reason:'古い版'}),'CONFLICT');
   await rejects(env.call(PLANNER,'budgetConfirm',{id:sales.id,revision:sales.revision}),'PERMISSION_DENIED');
   const c=await env.call(APPROVER,'budgetConfirm',{id:sales.id,revision:sales.revision});
   await rejects(env.call(PLANNER,'budgetRevise',{id:sales.id,revision:c.revision,drivers:SALES_DRIVERS,assumptions:[],reason:'確定後の変更'}),'INVALID_STATE');
   await assert.rejects(env.f.owner.query(`UPDATE enterprise_planning_objects SET data=jsonb_set(data,'{owner}','"someone"') WHERE id=$1`,[sales.id]),/immutable/);
   const denied=(await env.f.owner.query("SELECT count(*)::int n FROM audit WHERE record->>'kind'='Denied' AND record->>'operation' LIKE 'enterprise:budget%'")).rows[0].n;assert.ok(denied>=10);
  });
  await t.test('negative-authorization ENT-2401 other departments and tenants cannot see or consolidate budgets and analysts cannot confirm',async()=>{
   const {sales,corp}=await createBudgets(env,{confirm:false});
   for(const who of [HR_ONLY,OUTSIDER])assert.equal(await rejects(env.call(who,'planRead',{id:sales.id}),'NOT_FOUND'),await rejects(env.call(who,'planRead',{id:'b-missing'}),'NOT_FOUND'));
   await rejects(env.call(HR_ONLY,'budgetConsolidate',{budgets:[sales.id,corp.id]}),'NOT_FOUND');
   await rejects(env.call(ANALYST,'budgetConfirm',{id:sales.id,revision:sales.revision}),'PERMISSION_DENIED');
   await rejects(env.call('reader','budgetCreate',{id:'b-'+tag(),scope:SALES,fiscalYear:2026,owner:PLANNER,rules:RULES,assumptions:[],drivers:SALES_DRIVERS}),'PERMISSION_DENIED');
  });
  await t.test('persistence ENT-2401 versions, confirmation and consolidation survive a restart',async()=>{
   const {sales,corp}=await createBudgets(env);const before=await env.call(ANALYST,'budgetConsolidate',{budgets:[sales.id,corp.id]});
   env.restart();const call=(who,op,body)=>env.f.kernel.enterprise(env.f.credentials[who],{operation:op,body,key:randomUUID()});
   assert.deepEqual(await call(ANALYST,'budgetConsolidate',{budgets:[sales.id,corp.id]}),before);assert.equal((await call(ANALYST,'planRead',{id:sales.id})).confirmed.digest,sales.confirmed.digest);
  });
  await t.test('failure-recovery ENT-2401 a confirmation interrupted before commit leaves the draft and is applied once on retry',async()=>{
   const {sales}=await createBudgets(env,{confirm:false}),key=randomUUID(),body={id:sales.id,revision:sales.revision};
   env.inject('enterprise-before-audit');await rejects(env.f.kernel.enterprise(env.f.credentials[APPROVER],{operation:'budgetConfirm',body,key}),'UNAVAILABLE');
   assert.equal((await env.call(ANALYST,'planRead',{id:sales.id})).state,'DRAFT');
   assert.equal((await env.f.kernel.enterprise(env.f.credentials[APPROVER],{operation:'budgetConfirm',body,key})).state,'CONFIRMED');
   assert.deepEqual((await env.call(ANALYST,'planHistory',{id:sales.id})).events.map(e=>e.event),['BUDGET_VERSION_CREATED','BUDGET_CONFIRMED']);
  });
 }finally{await env.close();}
});
