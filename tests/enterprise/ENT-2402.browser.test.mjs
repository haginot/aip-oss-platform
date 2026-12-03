import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planningBrowser} from './planning-browser.mjs';
import {defineOntology,seedMasters,seedRevenue,lineage,RULES,SALES_DRIVERS,PURPOSES,PLANNER,APPROVER,ANALYST,HR_ONLY,SALES} from './planning-harness.mjs';

// ENT-2402 in real Chromium: close, analyze, recalculate after an adjusting entry.
test('ENT-2402 budget vs actual browser',async t=>{
 const b=await planningBrowser(),{page,env}=b;
 const form=async values=>{for(const [k,v] of Object.entries({'#b-dept':'synthetic-sales','#v-budget':'b-ui-var','#v-period':'2026-09','#v-basis':'close','#v-reason':'','#v-share':'','#v-pool':'',...values}))await page.fill(k,v);};
 try{
  await defineOntology(env);await seedMasters(env);const truth=await seedRevenue(env);
  const x=await env.call(PLANNER,'budgetCreate',{id:'b-ui-var',scope:SALES,fiscalYear:2026,owner:PLANNER,rules:RULES,assumptions:[{id:'a',text:'プロ版値上げ'}],drivers:[SALES_DRIVERS[0],{...SALES_DRIVERS[1],price:31800}]});
  await env.call(APPROVER,'budgetConfirm',{id:x.id,revision:x.revision});
  await t.test('real-browser-interaction ENT-2402 the approver closes September and the variance decomposes exactly with traceable records',async()=>{
   await b.signIn(APPROVER);await form({});assert.equal(await b.act('#v-close'),'月次を締めました');
   await b.signIn(ANALYST);await form({'#v-id':'var-ui'});assert.equal(await b.act('#v-run'),'差異を分析しました');
   const rows=await b.text('#v-rows');assert.match(rows,/時期差/);assert.match(rows,/価格差\s+-/);assert.match(rows,/数量差/);assert.match(rows,/構成差/);assert.match(rows,/revenue:biz-saas:prod-pro:2026-09 版1/);
   const residual=Number(await page.evaluate('document.querySelector("#v-rows tr[data-effect=residual] td:nth-child(2)").textContent'));assert.ok(Math.abs(residual)<1e-6);
   assert.match(await b.text('#v-status'),/締め時点/);assert.match(rows,/着地見込/);
  });
  await t.test('japanese-keyboard-error-recovery ENT-2402 a month typed in Japanese is rejected and the analysis runs for the corrected month',async()=>{
   await b.signIn(ANALYST);await form({'#v-id':'var-ui-jp'});await page.evaluate('document.querySelector("#v-period").value="";document.querySelector("#v-period").focus()');await page.send('Input.insertText',{text:'九月'});
   assert.match(await b.act('#v-run'),/INVALID_ARGUMENT/);await page.evaluate('document.querySelector("#v-period").select()');await page.send('Input.insertText',{text:'2026-09'});assert.equal(await b.act('#v-run'),'差異を分析しました');
  });
  await t.test('forbidden-data-absent-in-response-and-dom ENT-2402 HR cannot open the variance report and its figures are not returned',async()=>{
   await b.signIn(HR_ONLY);await b.open('var-ui');assert.match(await b.text('#message'),/NOT_FOUND/);assert.equal(await b.text('#v-rows'),'');
   const raw=await b.raw('planRead',{id:'var-ui'});const pro=truth.find(r=>r.product==='prod-pro'&&r.month==='2026-09');assert.ok(raw.includes('NOT_FOUND')&&!raw.includes(String(pro.amount)));
  });
  await t.test('persistent-history-after-reload ENT-2402 a closed-period recalculation is added beside the original and both survive a reload',async()=>{
   const x2=truth.find(r=>r.product==='prod-basic'&&r.month==='2026-09');
   await env.call(PLANNER,'planRecord',{type:'revenue',version:1,scope:SALES,rows:[{values:{business:'biz-saas',product:'prod-basic',month:'2026-09',units:x2.units-10,amount:(x2.units-10)*9800,series:'actual'},units:{units:'count',amount:'JPY'},recordedAt:new Date().toISOString(),purposes:PURPOSES,lineage:lineage('synthetic://erp/gl','JE-ADJ'),correction:{reason:'返品'}}]});
   await b.signIn(ANALYST);await form({'#v-id':'var-ui','#v-basis':'latest','#v-reason':'修正仕訳の反映'});assert.equal(await b.act('#v-run'),'差異を分析しました');
   assert.match(await b.text('#v-status'),/版 2 \/ 最新.*締め済み期間の再計算/);assert.match(await b.text('#v-rows'),/修正仕訳\s+1/);
   const before=await b.text('#history');assert.match(before,/VARIANCE_ANALYZED[\s\S]*VARIANCE_RECALCULATED/);
   await b.reload();await b.open('var-ui');assert.equal(await b.text('#history'),before);assert.match(await b.text('#facts'),/版\s+2/);
  });
 }finally{await b.close();}
});
