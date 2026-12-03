import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planningBrowser} from './planning-browser.mjs';
import {defineOntology,seedMasters,seedRevenue,scenarioSetup,compareBody,createBudgets,PLANNER,APPROVER,ANALYST,HR_ONLY} from './planning-harness.mjs';

// ENT-2405 in real Chromium: propose, approve by a second person, reflect into proposals only.
test('ENT-2405 approval and reflection browser',async t=>{
 const b=await planningBrowser(),{page,env}=b;
 const form=async values=>{for(const [k,v] of Object.entries({'#d-choice':'ini-hire-early','#d-owner':PLANNER,'#d-basis':'人員不足の解消','#d-constraint':'採用リードタイム3か月','#d-risk':'固定費の増加','#d-line':'biz-saas:prod-basic:smb','#d-units':'1600','#d-hires':'2',...values}))await page.fill(k,v);};
 try{
  await defineOntology(env);await seedMasters(env);await seedRevenue(env,{from:'2025-06'});const {jobs}=await scenarioSetup(env);const {sales}=await createBudgets(env);
  const cmp=await env.call(ANALYST,'scenarioCompare',compareBody(jobs));
  await t.test('real-browser-interaction ENT-2405 a decision is proposed, approved by a second person and reflected into proposals; a repeated click creates nothing new',async()=>{
   await b.signIn(ANALYST);await form({'#d-id':'dec-ui','#d-comparison':cmp.id,'#d-budget':sales.id});assert.equal(await b.act('#d-propose'),'決定を起案しました');
   assert.match(await b.act('#d-approve'),/PERMISSION_DENIED/);
   await b.signIn(APPROVER);await page.fill('#d-id','dec-ui');assert.equal(await b.act('#d-approve'),'承認しました');assert.match(await b.text('#d-status'),/状態: 承認済み/);
   await b.signIn(ANALYST);await page.fill('#d-id','dec-ui');assert.equal(await b.act('#d-reflect'),'変更案に反映しました');
   const rows=await b.text('#d-reflections');assert.match(rows,/予算変更案\s+PROPOSED\s+dec-ui-budget/);assert.match(rows,/人員計画変更案\s+PROPOSED\s+dec-ui-headcount/);
   assert.equal(await b.act('#d-reflect'),'変更案に反映しました');assert.match(await b.text('#d-reflections'),/重複イベント・作成済み/);
   assert.equal((await env.call(ANALYST,'planRead',{id:sales.id})).revision,sales.revision,'the confirmed budget is unchanged');
  });
  await t.test('japanese-keyboard-error-recovery ENT-2405 a headcount typed in Japanese is rejected and the corrected decision is proposed',async()=>{
   await b.signIn(ANALYST);await form({'#d-id':'dec-ui-jp','#d-comparison':cmp.id,'#d-budget':sales.id,'#d-line':'biz-saas:prod-pro:enterprise'});
   await page.evaluate('document.querySelector("#d-hires").value="";document.querySelector("#d-hires").focus()');await page.send('Input.insertText',{text:'二名'});
   assert.match(await b.act('#d-propose'),/INVALID_ARGUMENT/);await page.evaluate('document.querySelector("#d-hires").select()');await page.send('Input.insertText',{text:'2'});assert.equal(await b.act('#d-propose'),'決定を起案しました');
  });
  await t.test('forbidden-data-absent-in-response-and-dom ENT-2405 HR cannot see the decision or its proposals',async()=>{
   await b.signIn(HR_ONLY);for(const id of ['dec-ui','dec-ui-budget']){await b.open(id);assert.match(await b.text('#message'),/NOT_FOUND/);assert.equal(await b.text('#facts'),'');}
   const raw=await b.raw('planRead',{id:'dec-ui'});assert.ok(raw.includes('NOT_FOUND')&&!raw.includes('人員不足'));
  });
  await t.test('persistent-history-after-reload ENT-2405 the decision history survives a reload',async()=>{
   await b.signIn(ANALYST);await b.open('dec-ui');const before=await b.text('#history');assert.match(before,/DECISION_PROPOSED[\s\S]*DECISION_APPROVED[\s\S]*DECISION_REFLECTED[\s\S]*DECISION_REFLECTED/);
   await b.reload();await b.open('dec-ui');assert.equal(await b.text('#history'),before);assert.match(await b.text('#facts'),/反映\s+budget:PROPOSED, headcount:PROPOSED/);
  });
 }finally{await b.close();}
});
