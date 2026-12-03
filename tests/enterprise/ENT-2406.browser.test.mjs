import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planningBrowser} from './planning-browser.mjs';
import {defineOntology,seedMasters,rollingSetup,PLANNER,HR_ONLY} from './planning-harness.mjs';

// ENT-2406 in real Chromium: monthly rolls, accuracy by forecast time and owner reviews.
test('ENT-2406 rolling forecast browser',async t=>{
 const b=await planningBrowser(),{page,env}=b;
 try{
  await defineOntology(env);await seedMasters(env);const {model}=await rollingSetup(env);
  const roll=async m=>{await page.fill('#w-asof',`${m}-10T00:00:00.000Z`);return b.act('#w-roll');};
  await t.test('real-browser-interaction ENT-2406 four monthly rolls on screen show the break, lower validity and an open review',async()=>{
   await b.signIn(PLANNER);await page.fill('#w-id','roll-ui');await page.fill('#w-model',model.id);
   for(const m of ['2026-08','2026-09','2026-10','2026-11'])assert.equal(await roll(m),'見込を再計算しました');
   assert.match(await b.text('#w-status'),/有効性: 無効 \/ 予測回数 4 \/ 最新の理由: .*MODEL_DRIFT/);assert.match(await b.text('#w-reviews'),/見直し中 担当 manager/);
   assert.equal(await b.act('#w-compare'),'予測時点別に比較しました');const rows=await b.text('#w-rows');assert.match(rows,/2026-08-10T00:00:00.000Z\s+biz-saas\/prod-basic 2026-08/);assert.match(rows,/区間外/);
  });
  await t.test('japanese-keyboard-error-recovery ENT-2406 a forecast time typed in Japanese is rejected and the series is created at the corrected time',async()=>{
   await b.signIn(PLANNER);await page.fill('#w-id','roll-ui-jp');await page.fill('#w-model',model.id);
   await page.evaluate('document.querySelector("#w-asof").value="";document.querySelector("#w-asof").focus()');await page.send('Input.insertText',{text:'八月十日'});assert.match(await b.act('#w-roll'),/INVALID_ARGUMENT/);
   await page.evaluate('document.querySelector("#w-asof").select()');await page.send('Input.insertText',{text:'2026-08-10T00:00:00.000Z'});assert.equal(await b.act('#w-roll'),'見込を再計算しました');
  });
  await t.test('forbidden-data-absent-in-response-and-dom ENT-2406 HR cannot open the series or compare it',async()=>{
   await b.signIn(HR_ONLY);await b.open('roll-ui');assert.match(await b.text('#message'),/NOT_FOUND/);await page.fill('#w-id','roll-ui');assert.match(await b.act('#w-compare'),/NOT_FOUND/);assert.equal(await b.text('#w-rows'),'');
   const raw=await b.raw('forecastCompare',{id:'roll-ui'});assert.ok(raw.includes('NOT_FOUND')&&!raw.includes('prod-basic'));
  });
  await t.test('persistent-history-after-reload ENT-2406 every roll stays in the history after a reload',async()=>{
   await b.signIn(PLANNER);await b.open('roll-ui');const before=await b.text('#history');assert.equal((before.match(/FORECAST_ROLLED/g)??[]).length,4);
   await b.reload();await b.open('roll-ui');assert.equal(await b.text('#history'),before);assert.match(await b.text('#facts'),/予測回数\s+4/);
  });
 }finally{await b.close();}
});
