import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {planningEnvironment,defineOntology,seedMasters,seedRevenue,seedHeadcount,rejects,tag,closeOf,lineage,addMonths,months,RULES,SALES_DRIVERS,PURPOSES,
 PLANNER,APPROVER,ANALYST,HR_ONLY,OUTSIDER,FIN,SALES} from './planning-harness.mjs';

// ENT-2402: budget vs actual vs landing forecast, exact variance decomposition and actual-data integrity.
const FY=months('2026-04','2027-03'),PRIOR=months('2025-04','2026-03');
const DRIVERS=[SALES_DRIVERS[0],{...SALES_DRIVERS[1],price:31800}];
const NOW=()=>new Date().toISOString();

test('ENT-2402 budget vs actual and landing forecast contract',async t=>{
 const env=await planningEnvironment();
 try{
  await defineOntology(env);await seedMasters(env);const truth=await seedRevenue(env);await seedHeadcount(env);
  await env.call(PLANNER,'planRecord',{type:'product',version:1,scope:FIN,rows:[{values:{product:'prod-new',business:'biz-saas',name:'新製品'},validFrom:'2026-04-01T00:00:00.000Z',recordedAt:NOW(),purposes:PURPOSES,lineage:lineage('synthetic://master/product')}]});
  await env.call(PLANNER,'planRecord',{type:'cost',version:1,scope:FIN,rows:months('2026-04','2026-10').map(m=>({values:{business:'biz-saas',account:'shared-it',month:m,amount:1100000,series:'actual'},units:{amount:'JPY'},recordedAt:closeOf(m),purposes:PURPOSES,lineage:lineage('synthetic://erp/gl',`it-${m}`)}))});
  const budget=async(drivers=DRIVERS)=>{const x=await env.call(PLANNER,'budgetCreate',{id:'b-'+tag(),scope:SALES,fiscalYear:2026,owner:PLANNER,rules:RULES,assumptions:[{id:'price',text:'プロ版値上げ'}],drivers});return env.call(APPROVER,'budgetConfirm',{id:x.id,revision:x.revision});};
  const b=await budget();await env.call(APPROVER,'periodClose',{scope:SALES,period:'2026-09'});
  const analyze=(body)=>env.call(ANALYST,'varianceAnalyze',{id:'var-'+tag(),scope:SALES,budget:b.id,period:'2026-09',basis:'close',...body});
  // Independent expectation from the generator and the documented decomposition.
  const expected=(drivers,period)=>{
   const rows=drivers.map(d=>{const uB=d.units*d.retention,pB=d.price,BB=Math.round(uB*pB),a=truth.find(x=>x.product===d.product&&x.month===period);
    const hist=PRIOR.map(m=>truth.find(x=>x.product===d.product&&x.month===m).units),uStar=uB*12*hist[FY.indexOf(period)]/hist.reduce((s,h)=>s+h,0);
    return {uB,pB,BB,uStar,uA:a.units,A:a.amount,pA:a.amount/a.units};});
   const UA=rows.reduce((s,x)=>s+x.uA,0),US=rows.reduce((s,x)=>s+x.uStar,0),PS=rows.reduce((s,x)=>s+x.uStar*x.pB,0)/US;
   return {timing:rows.reduce((s,x)=>s+x.uStar*x.pB-x.BB,0),price:rows.reduce((s,x)=>s+x.uA*(x.pA-x.pB),0),volume:(UA-US)*PS,mix:rows.reduce((s,x)=>s+x.uA*x.pB,0)-UA*PS,total:rows.reduce((s,x)=>s+x.A-x.BB,0)};
  };
  const near=(a,b,tol=1e-3)=>Math.abs(a-b)<=tol;
  await t.test('ENT-2402 AC-01 actual, budget and latest forecast are kept apart and price, volume, mix, timing and allocation differences trace back to records and definitions',async t=>{
   await t.test('positive ENT-2402 the September variance reconciles exactly and every effect matches the independent computation',async()=>{
    const v=(await analyze({allocation:{budgetShare:0.7,budgetPool:12000000}})).latest,e=expected(DRIVERS,'2026-09');
    for(const k of ['timing','price','volume','mix','total'])assert.ok(near(v.effects[k],e[k]),`${k}: ${v.effects[k]} vs ${e[k]}`);
    assert.ok(Math.abs(v.effects.residual)<1e-6);assert.ok(v.effects.price<0,'the planned price increase was not realized');
    assert.deepEqual(v.sources.actual.map(x=>x.id).sort(),['revenue:biz-saas:prod-basic:2026-09','revenue:biz-saas:prod-pro:2026-09']);
    assert.equal(v.sources.phasing.length,24);assert.ok(v.sources.phasing.every(x=>x.id.endsWith(x.id.slice(-7))&&PRIOR.includes(x.id.slice(-7))));
    assert.deepEqual(v.definitions,{revenue:1});assert.deepEqual(v.budget,{id:b.id,version:1,digest:b.confirmed.digest});
    // Shared IT: spend at the budget share plus the allocation effect of the actual headcount share (9 of 12).
    assert.deepEqual([v.allocation.actualPool,v.allocation.budgetPool,v.allocation.actualShare],[1100000,1000000,0.75]);
    assert.ok(near(v.allocation.spend,100000*0.7));assert.ok(near(v.allocation.allocation,1100000*0.05));assert.ok(near(v.allocation.total,1100000*0.75-1000000*0.7));
    // Budget, actual and the landing forecast are separate figures.
    const closed=months('2026-04','2026-10'),ytd=truth.filter(x=>closed.includes(x.month)&&DRIVERS.some(d=>d.product===x.product)).reduce((s,x)=>s+x.amount,0);
    assert.equal(v.landing.actualToDate,ytd);assert.equal(v.landing.budget,b.current.totals.revenue);assert.deepEqual(v.landing.closedMonths,closed);
    assert.ok(near(v.landing.landing,ytd+5*b.current.totals.revenue/12*ytd/(7*b.current.totals.revenue/12),1));
   });
  });
  await t.test('ENT-2402 AC-02 late actuals, adjusting entries, organisation changes, missing data and closed-period recalculation are handled and actuals are never changed to match the budget',async()=>{
   const first=await analyze({id:'var-closed'});const original=first.latest;
   // An adjusting entry recorded after the close leaves the closed view intact and is reported on recalculation.
   const x=truth.find(r=>r.product==='prod-basic'&&r.month==='2026-09');
   await env.call(PLANNER,'planRecord',{type:'revenue',version:1,scope:SALES,rows:[{values:{business:'biz-saas',product:'prod-basic',month:'2026-09',units:x.units-20,amount:(x.units-20)*9800,series:'actual'},units:{units:'count',amount:'JPY'},recordedAt:NOW(),purposes:PURPOSES,lineage:lineage('synthetic://erp/gl','JE-ADJ-0930'),correction:{reason:'返品の修正仕訳'}}]});
   await rejects(analyze({id:'var-closed',basis:'latest'}),'INVALID_ARGUMENT');
   const again=await analyze({id:'var-closed',basis:'close',reason:'締め時点で再確認'});assert.deepEqual(again.reports[1].effects,original.effects);
   const recalculated=await analyze({id:'var-closed',basis:'latest',reason:'修正仕訳の反映'});const latest=recalculated.latest;
   assert.equal(recalculated.reports.length,3);assert.deepEqual(recalculated.reports[0].effects,original.effects,'the original report is kept');
   assert.equal(latest.closedPeriodRecalculation,true);assert.deepEqual(latest.quality.adjustments.map(a=>[a.id,a.version,a.reason]),[['revenue:biz-saas:prod-basic:2026-09',2,'返品の修正仕訳']]);
   assert.deepEqual(latest.quality.late.map(a=>a.id),['revenue:biz-saas:prod-basic:2026-09']);assert.ok(near(latest.effects.total-original.effects.total,-20*9800));
   // Missing data stays missing, and an actual booked under the new organisation is restated to the budget line.
   const withNew=await budget([...DRIVERS,{business:'biz-saas',product:'prod-new',segment:'smb',units:100,price:5000,retention:1,unitCost:1000,headcount:1,costPerHead:500000}]);
   await env.call(APPROVER,'periodClose',{scope:SALES,period:'2026-10'});
   const before=(await env.call(ANALYST,'varianceAnalyze',{id:'var-new',scope:SALES,budget:withNew.id,period:'2026-10',basis:'close'})).latest;
   assert.deepEqual(before.quality.missing,[{product:'prod-new',period:'2026-10'}]);assert.equal(before.rows.find(r=>r.product==='prod-new').actual,null);
   assert.ok(near(before.effects.total,expected(DRIVERS,'2026-10').total),'missing data is not counted as zero');
   await env.call(PLANNER,'planRecord',{type:'revenue',version:1,scope:SALES,rows:[{values:{business:'biz-consult',product:'prod-new',month:'2026-10',units:80,amount:400000,series:'actual'},units:{units:'count',amount:'JPY'},recordedAt:NOW(),purposes:PURPOSES,lineage:lineage('synthetic://erp/gl','late-1010')}]});
   const after=(await env.call(ANALYST,'varianceAnalyze',{id:'var-new',scope:SALES,budget:withNew.id,period:'2026-10',basis:'latest',reason:'遅延実績の反映'})).latest;
   assert.deepEqual(after.quality.missing,[]);assert.deepEqual(after.quality.late.map(a=>a.id),['revenue:biz-consult:prod-new:2026-10']);
   assert.deepEqual(after.quality.orgChanges.map(o=>[o.product,o.budgetBusiness,o.actualBusiness]),[['prod-new','biz-saas','biz-consult']]);assert.ok(Math.abs(after.effects.residual)<1e-6);
   // Analysis only reads: actual records are unchanged apart from the two imports above; plans can never become actuals.
   const changed=(await env.f.owner.query("SELECT count(*)::int n FROM enterprise_planning_records WHERE ingested_at>$1",[original.asOf])).rows[0].n;assert.equal(changed,2);
   await rejects(env.call(PLANNER,'planRecord',{type:'revenue',version:1,scope:SALES,rows:[{values:{business:'biz-saas',product:'prod-pro',month:'2026-08',units:1,amount:31800,series:'actual'},units:{units:'count',amount:'JPY'},recordedAt:NOW(),purposes:PURPOSES,lineage:lineage(`budget:${b.id}`,'v1'),correction:{reason:'予算に合わせる'}}]}),'ACTUAL_FROM_PLAN');
   await rejects(env.call(ANALYST,'varianceAnalyze',{id:'var-'+tag(),scope:SALES,budget:b.id,period:'2026-11',basis:'close'}),'INVALID_STATE');
   await rejects(env.call(ANALYST,'varianceAnalyze',{id:'var-'+tag(),scope:SALES,budget:b.id,period:'2025-09',basis:'latest'}),'INVALID_ARGUMENT');
   await rejects(env.call(APPROVER,'periodClose',{scope:SALES,period:'2026-09'}),'CONFLICT');await rejects(env.call(APPROVER,'periodClose',{scope:SALES,period:'2027-01'}),'INVALID_STATE');
   const draft=await env.call(PLANNER,'budgetCreate',{id:'b-'+tag(),scope:SALES,fiscalYear:2026,owner:PLANNER,rules:RULES,assumptions:[],drivers:DRIVERS});
   await rejects(env.call(ANALYST,'varianceAnalyze',{id:'var-'+tag(),scope:SALES,budget:draft.id,period:'2026-09',basis:'latest'}),'INVALID_STATE');
  });
  await t.test('ENT-2402 AC-03 rejection, access limits on allocation data and failure recovery are verified against persisted state',async()=>{
   const original=(await env.f.owner.query('SELECT scopes FROM enterprise_grants WHERE principal=$1',[ANALYST])).rows[0].scopes;
   await env.f.owner.query('UPDATE enterprise_grants SET scopes=$2 WHERE principal=$1',[ANALYST,JSON.stringify(original.filter(s=>s.departmentId!=='synthetic-hr'))]);
   try{const v=(await analyze({allocation:{budgetShare:0.7,budgetPool:12000000}})).latest;assert.deepEqual(v.allocation,{available:false,reason:'NO_HEADCOUNT_ACCESS'});}
   finally{await env.f.owner.query('UPDATE enterprise_grants SET scopes=$2 WHERE principal=$1',[ANALYST,JSON.stringify(original)]);}
   const key=randomUUID(),body={id:'var-'+tag(),scope:SALES,budget:b.id,period:'2026-09',basis:'close'};
   env.inject('enterprise-before-audit');await rejects(env.f.kernel.enterprise(env.f.credentials[ANALYST],{operation:'varianceAnalyze',body,key}),'UNAVAILABLE');
   await rejects(env.call(ANALYST,'planRead',{id:body.id}),'NOT_FOUND');
   const ok=await env.f.kernel.enterprise(env.f.credentials[ANALYST],{operation:'varianceAnalyze',body,key});assert.deepEqual(await env.f.kernel.enterprise(env.f.credentials[ANALYST],{operation:'varianceAnalyze',body,key}),ok);
  });
  await t.test('negative-authorization ENT-2402 variance reports are invisible outside and readers cannot run analyses',async()=>{
   const v=await analyze({});
   for(const who of [HR_ONLY,OUTSIDER])assert.equal(await rejects(env.call(who,'planRead',{id:v.id}),'NOT_FOUND'),await rejects(env.call(who,'planRead',{id:'var-missing'}),'NOT_FOUND'));
   await rejects(env.call('reader','varianceAnalyze',{id:'var-'+tag(),scope:SALES,budget:b.id,period:'2026-09',basis:'close'}),'PERMISSION_DENIED');
   await rejects(env.call(HR_ONLY,'varianceAnalyze',{id:'var-'+tag(),scope:{...SALES,departmentId:'synthetic-hr'},budget:b.id,period:'2026-09',basis:'close'}),'NOT_FOUND');
  });
  await t.test('persistence ENT-2402 variance report versions survive a restart unchanged',async()=>{
   const v=await analyze({});env.restart();
   const again=await env.f.kernel.enterprise(env.f.credentials[ANALYST],{operation:'planRead',body:{id:v.id},key:randomUUID()});assert.deepEqual(again.reports,v.reports);
  });
  await t.test('failure-recovery ENT-2402 a period close interrupted before commit is retried once',async()=>{
   const key=randomUUID(),body={scope:FIN,period:'2026-08'};
   env.inject('enterprise-before-audit');await rejects(env.f.kernel.enterprise(env.f.credentials[APPROVER],{operation:'periodClose',body,key}),'UNAVAILABLE');
   const done=await env.f.kernel.enterprise(env.f.credentials[APPROVER],{operation:'periodClose',body,key});assert.equal(done.state,'CLOSED');
   assert.deepEqual(await env.f.kernel.enterprise(env.f.credentials[APPROVER],{operation:'periodClose',body,key}),done);
  });
 }finally{await env.close();}
});
