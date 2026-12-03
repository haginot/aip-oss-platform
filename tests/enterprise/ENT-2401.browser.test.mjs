import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planningBrowser} from './planning-browser.mjs';
import {defineOntology,seedMasters,expectedLine,RULES,SALES_DRIVERS,CORP_DRIVERS,PLANNER,APPROVER,HR_ONLY,FIN} from './planning-harness.mjs';

// ENT-2401 in real Chromium: driver budget entry, confirmation by a second person and company consolidation.
test('ENT-2401 driver-based budgets browser',async t=>{
 const b=await planningBrowser(),{page,env}=b;
 const lines=SALES_DRIVERS.map(d=>[d.business,d.product,d.segment,d.units,d.price,d.retention,d.unitCost,d.headcount,d.costPerHead].join(',')).join('\n');
 const total=SALES_DRIVERS.reduce((s,d)=>s+expectedLine(d).revenue,0);
 try{
  await defineOntology(env);await seedMasters(env);
  await env.call(PLANNER,'budgetCreate',{id:'b-ui-corp',scope:FIN,fiscalYear:2027,owner:PLANNER,rules:RULES,assumptions:[{id:'a',text:'案件化率維持'}],drivers:CORP_DRIVERS,intercompany:[{ref:'ic-ui',counterparty:'synthetic-sales',side:'cost',amount:1200000}],sharedCosts:[{pool:'shared-it',amount:12000000}]});
  await t.test('real-browser-interaction ENT-2401 a sales budget entered as drivers is confirmed by a second person and consolidated with elimination',async()=>{
   await b.signIn(PLANNER);await page.fill('#b-id','b-ui-sales');await page.fill('#b-dept','synthetic-sales');await page.fill('#b-year','2027');await page.fill('#b-drivers',lines);await page.fill('#b-assumption','価格据え置き・継続率97%');
   assert.equal(await b.act('#b-create'),'予算案を作成しました');assert.match(await b.text('#b-lines'),new RegExp(total.toLocaleString('ja-JP')));assert.match(await b.text('#b-status'),/状態: 案 \/ 版 1/);
   assert.match(await b.act('#b-confirm'),/PERMISSION_DENIED/);
   await env.call(PLANNER,'budgetRevise',{id:'b-ui-sales',revision:(await env.call(PLANNER,'planRead',{id:'b-ui-sales'})).revision,drivers:SALES_DRIVERS,assumptions:[{id:'a',text:'内部取引を追加'}],intercompany:[{ref:'ic-ui',counterparty:'synthetic-corporate',side:'revenue',amount:1200000}],reason:'内部取引の追加'});
   await b.signIn(APPROVER);await page.fill('#b-id','b-ui-sales');assert.equal(await b.act('#b-confirm'),'予算を確定しました');assert.match(await b.text('#b-status'),/状態: 確定 \/ 版 2/);
   await page.fill('#b-consolidate-ids','b-ui-sales,b-ui-corp');assert.equal(await b.act('#b-consolidate'),'全社に集約しました');
   const corpTotal=CORP_DRIVERS.reduce((s,d)=>s+expectedLine(d).revenue,0);
   assert.match(await b.text('#b-lines'),new RegExp(`全社\\s+${(total+corpTotal).toLocaleString('ja-JP')}`));assert.match(await b.text('#b-lines'),/内部取引消去 ic-ui\s+-1,200,000/);assert.match(await b.text('#b-status'),/未確定の予算を含む/);
  });
  await t.test('japanese-keyboard-error-recovery ENT-2401 a volume typed in Japanese numerals is rejected and the corrected budget is created',async()=>{
   await b.signIn(PLANNER);await page.fill('#b-id','b-ui-jp');await page.fill('#b-dept','synthetic-marketing');await page.fill('#b-year','2027');
   await page.evaluate('document.querySelector("#b-drivers").value="";document.querySelector("#b-drivers").focus()');await page.send('Input.insertText',{text:'biz-saas,prod-basic,partner,千五百,9800,0.97,2500,6,650000'});
   assert.match(await b.act('#b-create'),/INVALID_ARGUMENT/);
   await page.evaluate('document.querySelector("#b-drivers").select()');await page.send('Input.insertText',{text:'biz-saas,prod-basic,partner,1500,9800,0.97,2500,6,650000'});assert.equal(await b.act('#b-create'),'予算案を作成しました');
  });
  await t.test('forbidden-data-absent-in-response-and-dom ENT-2401 HR cannot open or consolidate the sales budget',async()=>{
   await b.signIn(HR_ONLY);await b.open('b-ui-sales');assert.match(await b.text('#message'),/NOT_FOUND/);assert.equal(await b.text('#facts'),'');
   await page.fill('#b-consolidate-ids','b-ui-sales,b-ui-corp');assert.match(await b.act('#b-consolidate'),/NOT_FOUND/);assert.ok(!(await b.text('body')).includes('prod-pro'));
   const raw=await b.raw('budgetConsolidate',{budgets:['b-ui-sales','b-ui-corp']});assert.ok(raw.includes('NOT_FOUND')&&!raw.includes('29800')&&!raw.includes('revenue'));
  });
  await t.test('persistent-history-after-reload ENT-2401 the budget versions and confirmation survive a reload',async()=>{
   await b.signIn(PLANNER);await b.open('b-ui-sales');const before=await b.text('#history');assert.match(before,/BUDGET_VERSION_CREATED[\s\S]*BUDGET_VERSION_CREATED[\s\S]*BUDGET_CONFIRMED/);
   await b.reload();await b.open('b-ui-sales');assert.equal(await b.text('#history'),before);assert.match(await b.text('#facts'),/確定\s+版2 reviewer/);
  });
 }finally{await b.close();}
});
