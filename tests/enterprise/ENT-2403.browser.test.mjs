import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planningBrowser} from './planning-browser.mjs';
import {defineOntology,seedMasters,seedHeadcount,seedInitiatives,RESOURCE_PLAN,PLANNER,ANALYST,HR_ONLY} from './planning-harness.mjs';

// ENT-2403 in real Chromium: resource plan findings and personal-data protection.
test('ENT-2403 resource planning browser',async t=>{
 const b=await planningBrowser(),{page,env}=b;
 const typePlan=async text=>{await page.evaluate('document.querySelector("#r-plan").value="";document.querySelector("#r-plan").focus()');await page.send('Input.insertText',{text});};
 try{
  await defineOntology(env);await seedMasters(env);await seedHeadcount(env);await seedInitiatives(env);
  await t.test('real-browser-interaction ENT-2403 a plan entered on screen shows shortages, late hiring, capacity, spend and the people involved',async()=>{
   await b.signIn(PLANNER);await page.fill('#r-id','rp-ui');await typePlan(JSON.stringify(RESOURCE_PLAN));assert.equal(await b.act('#r-create'),'資源計画を検証しました');
   const findings=await b.text('#r-findings');for(const label of ['不足','採用が間に合わない','設備容量超過','支出枠超過','兼務の二重割当','期間重複','利用できないスキル'])assert.match(findings,new RegExp(label));
   assert.match(findings,/emp-001/);assert.match(findings,/2026-12 需要400h 供給340h 不足60h/);assert.match(await b.text('#r-utilization'),/biz-saas 2027-01\s+100\.0%\s+3/);
  });
  await t.test('japanese-keyboard-error-recovery ENT-2403 a month typed in Japanese is rejected and the corrected plan is checked',async()=>{
   await b.signIn(PLANNER);await page.fill('#r-id','rp-ui-jp');await typePlan(JSON.stringify({...RESOURCE_PLAN,from:'十一月'}));assert.match(await b.act('#r-create'),/INVALID_ARGUMENT/);
   await typePlan(JSON.stringify(RESOURCE_PLAN));assert.equal(await b.act('#r-create'),'資源計画を検証しました');
  });
  await t.test('forbidden-data-absent-in-response-and-dom ENT-2403 the analyst sees aggregates only and HR-less users see nothing',async()=>{
   await b.signIn(ANALYST);await b.open('rp-ui');const dom=await b.text('body');assert.ok(!/emp-\d/.test(dom));assert.match(await b.text('#r-utilization'),/biz-consult 2027-01\s+秘匿（少人数）/);
   assert.match(await b.text('#r-findings'),/兼務の二重割当\s+biz-saas\s+3件/);assert.match(await b.text('#r-status'),/個人別の内訳は表示権限がありません/);
   const raw=await b.raw('planRead',{id:'rp-ui'});assert.ok(!/emp-\d/.test(raw)&&raw.includes('"people":null'));
   await typePlan(JSON.stringify(RESOURCE_PLAN));await page.fill('#r-id','rp-ui-analyst');assert.match(await b.act('#r-create'),/PERMISSION_DENIED/);
   await b.signIn('tenant2');await b.open('rp-ui');assert.match(await b.text('#message'),/NOT_FOUND/);
  });
  await t.test('persistent-history-after-reload ENT-2403 the checked plan and its history survive a reload',async()=>{
   await b.signIn(PLANNER);await b.open('rp-ui');const before=await b.text('#history');assert.match(before,/RESOURCE_PLAN_CHECKED/);const findings=await b.text('#r-findings');
   await b.reload();await b.open('rp-ui');assert.equal(await b.text('#history'),before);assert.equal(await b.text('#r-findings'),findings);
  });
 }finally{await b.close();}
});
