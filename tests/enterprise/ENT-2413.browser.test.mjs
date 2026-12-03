import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planningBrowser} from './planning-browser.mjs';
import {defineOntology,seedMasters,seedRevenue,demandTraining,PLANNER,APPROVER,HR_ONLY} from './planning-harness.mjs';

// ENT-2413 in real Chromium: declare, train, evaluate, approve; refuse unapproved endpoints.
test('ENT-2413 forecast models browser',async t=>{
 const b=await planningBrowser(),{page,env}=b;
 const form=async values=>{for(const [k,v] of Object.entries({'#f-target':'demand','#f-use':'budget-planning','#f-metric':'mape','#f-threshold':'0.06','#f-coverage':'0.8','#f-train-to':'2025-06','#f-valid-to':'2025-12','#f-endpoint':'local-statistics',...values}))await page.fill(k,v);};
 try{
  await defineOntology(env);await seedMasters(env);await seedRevenue(env);const ds=await demandTraining(env,{id:'ts-ui-demand'});
  await t.test('real-browser-interaction ENT-2413 a target declared on screen governs the evaluation, and a second person approves after acknowledging the warnings',async()=>{
   await b.signIn(PLANNER);await form({'#f-decl':'decl-ui','#f-id':'fc-ui','#f-dataset':ds.id});
   assert.equal(await b.act('#f-declare'),'評価前の目標を宣言しました');assert.match(await b.text('#facts'),/mape ≤ 0\.06/);
   assert.equal(await b.act('#f-train'),'学習と評価が終了しました');const status=await b.text('#f-status');
   assert.match(status,/状態: 合格 \/ mape=0\.0\d+（目標 <= 0\.06: 達成） \/ 基準予測に対するスキル 0\.\d+/);assert.match(await b.text('#f-evaluation'),/区間被覆率 0\.\d+（名目 0\.8）/);
   await b.signIn(APPROVER);await page.fill('#f-id','fc-ui');await page.evaluate('document.querySelector("#f-ack").checked=false');
   assert.match(await b.act('#f-approve'),/INVALID_STATE/);
   await page.evaluate('document.querySelector("#f-ack").checked=true');assert.equal(await b.act('#f-approve'),'承認しました');assert.match(await b.text('#f-status'),/状態: 承認済み/);
  });
  await t.test('japanese-keyboard-error-recovery ENT-2413 an accuracy target typed in Japanese is rejected and the numeric target is declared',async()=>{
   await b.signIn(PLANNER);await form({'#f-decl':'decl-ui-jp'});
   await page.evaluate('document.querySelector("#f-threshold").value="";document.querySelector("#f-threshold").focus()');await page.send('Input.insertText',{text:'六パーセント'});
   assert.match(await b.act('#f-declare'),/INVALID_ARGUMENT/);
   await page.evaluate('document.querySelector("#f-threshold").select()');await page.send('Input.insertText',{text:'0.06'});assert.equal(await b.act('#f-declare'),'評価前の目標を宣言しました');
  });
  await t.test('forbidden-data-absent-in-response-and-dom ENT-2413 confidential sales data is not sent to an unapproved model and HR cannot see the registry',async()=>{
   await b.signIn(PLANNER);await form({'#f-decl':'decl-ui','#f-id':'fc-ui-external','#f-dataset':ds.id,'#f-endpoint':'external-unapproved'});
   assert.match(await b.act('#f-train'),/PERMISSION_DENIED/);await b.open('fc-ui-external');assert.match(await b.text('#message'),/NOT_FOUND/);
   await b.signIn(HR_ONLY);await b.open('fc-ui');assert.match(await b.text('#message'),/NOT_FOUND/);assert.equal(await b.text('#facts'),'');
   const raw=await b.raw('planRead',{id:'fc-ui'});assert.ok(raw.includes('NOT_FOUND')&&!raw.includes('coefficients')&&!raw.includes('prod-'));
  });
  await t.test('persistent-history-after-reload ENT-2413 the evaluation and approval history survive a reload',async()=>{
   await b.signIn(PLANNER);await b.open('fc-ui');const before=await b.text('#history');assert.match(before,/EVALUATED_PASSED[\s\S]*MODEL_APPROVED/);
   await b.reload();await b.open('fc-ui');assert.equal(await b.text('#history'),before);assert.match(await b.text('#facts'),/承認\s+reviewer（有効期限/);
  });
 }finally{await b.close();}
});
