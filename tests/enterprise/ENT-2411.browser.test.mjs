import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planningBrowser} from './planning-browser.mjs';
import {defineOntology,seedMasters,seedRevenue,seedHeadcount,PEOPLE,PLANNER,ANALYST,HR_ONLY,FIN} from './planning-harness.mjs';

// ENT-2411 in real Chromium: point-in-time queries, declared aggregation, column and small-group protection.
test('ENT-2411 semantic data contract browser',async t=>{
 const b=await planningBrowser(),{page,env}=b;
 const run=async()=>{await page.evaluate('document.querySelector("#q-summary").textContent="";document.querySelector("#message").textContent=""');await page.click('#q-run');await page.until('document.querySelector("#q-summary").textContent.length>0||document.querySelector("#message").textContent.length>0');};
 const form=async values=>{for(const [k,v] of Object.entries({'#q-where':'','#q-from':'','#q-to':'','#q-measure':'','#q-by':'','#q-purpose':'forecast','#q-asof':new Date().toISOString(),...values}))await page.fill(k,v);};
 try{
  await defineOntology(env);await seedMasters(env);const truth=await seedRevenue(env,{from:'2026-01'});await seedHeadcount(env);
  await t.test('real-browser-interaction ENT-2411 a point-in-time query and its declared aggregate are shown with lineage and constraints',async()=>{
   await b.signIn(PLANNER);const x=truth.find(r=>r.product==='prod-pro'&&r.month==='2026-04');
   await page.fill('#q-type','revenue');await form({'#q-where':'product=prod-pro,month=2026-04'});await run();
   const rows=await b.text('#q-rows');assert.match(rows,new RegExp(x.amount.toLocaleString('ja-JP')));assert.match(rows,/FY2026-1/);assert.match(rows,/synthetic:\/\/erp\/sales-ledger/);
   assert.match(await b.text('#q-summary'),/1件 \/ 定義版 v1/);assert.match(await b.text('#q-summary'),/対象部門: synthetic-sales/);
   // Before the April close the value was not yet available.
   await form({'#q-where':'product=prod-pro,month=2026-04','#q-asof':'2026-05-01T00:00:00.000Z'});await run();assert.match(await b.text('#q-summary'),/^0件/);
   await form({'#q-from':'2026-04','#q-to':'2026-09','#q-measure':'amount','#q-by':'business'});await run();
   const saas=truth.filter(r=>r.business==='biz-saas'&&r.month>='2026-04'&&r.month<='2026-09').reduce((s,r)=>s+r.amount,0);
   assert.match(await b.text('#q-rows'),new RegExp(saas.toLocaleString('ja-JP')));assert.match(await b.text('#q-head'),/amount（sum JPY）/);
  });
  await t.test('japanese-keyboard-error-recovery ENT-2411 a purpose typed in Japanese is rejected and the corrected query succeeds',async()=>{
   await b.signIn(PLANNER);await page.fill('#q-type','revenue');await form({'#q-where':'product=prod-basic,month=2026-05'});
   await b.type('#q-purpose','売上予測');await run();assert.match(await b.text('#message'),/INVALID_ARGUMENT/);
   await page.evaluate('document.querySelector("#q-purpose").select()');await page.send('Input.insertText',{text:'forecast'});await run();
   assert.equal(await b.text('#message'),'');assert.match(await b.text('#q-summary'),/^1件/);
  });
  await t.test('forbidden-data-absent-in-response-and-dom ENT-2411 personal data and small groups never reach the analyst and other departments see nothing',async()=>{
   await b.signIn(ANALYST);await page.fill('#q-type','headcount');await form({'#q-purpose':'workforce-planning','#q-from':'2026-10','#q-to':'2026-10','#q-measure':'salary','#q-by':'skill'});await run();
   const dom=await b.text('body');assert.match(dom,/秘匿（少人数）/);assert.ok(!/emp-0/.test(dom));
   const small=PEOPLE.filter(p=>PEOPLE.filter(q=>q.skill===p.skill).length<3);
   for(const p of small){assert.ok(!dom.includes(p.salary.toLocaleString('ja-JP')));}
   const response=await b.raw('planQuery',{type:'headcount',asOf:new Date().toISOString(),purpose:'workforce-planning',periodFrom:'2026-10',aggregate:{measure:'salary',by:['skill']}});
   assert.ok(!/emp-0/.test(response));for(const p of small)assert.ok(!response.includes(String(p.salary)));
   const listing=await b.raw('planQuery',{type:'headcount',asOf:new Date().toISOString(),purpose:'workforce-planning'});assert.ok(!/emp-0|"salary"/.test(listing));
   const artifact=await env.call(PLANNER,'planDerive',{id:'ds-sales-oct',kind:'dataset',scope:FIN,query:{type:'revenue',asOf:new Date().toISOString(),purpose:'forecast',periodFrom:'2026-10'}});
   await b.signIn(HR_ONLY);await b.open(artifact.id);assert.match(await b.text('#message'),/NOT_FOUND/);assert.equal(await b.text('#facts'),'');
   const raw=await b.raw('planRead',{id:artifact.id});assert.ok(raw.includes('NOT_FOUND')&&!raw.includes('prod-'));
  });
  await t.test('persistent-history-after-reload ENT-2411 a derived dataset and its history survive a reload',async()=>{
   await b.signIn(PLANNER);await page.fill('#q-type','revenue');await form({'#q-from':'2026-09'});await page.fill('#q-artifact','ds-ui-sept');
   assert.match(await b.act('#q-derive'),/派生データを保存しました/);
   const before=await b.text('#history');assert.match(before,/DERIVED/);assert.match(await b.text('#facts'),/最新/);
   await b.reload();await b.open('ds-ui-sept');assert.equal(await b.text('#history'),before);assert.match(await b.text('#summary'),/派生データ/);
  });
 }finally{await b.close();}
});
