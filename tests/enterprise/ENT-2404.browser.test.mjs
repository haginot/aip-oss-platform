import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planningBrowser} from './planning-browser.mjs';
import {defineOntology,seedMasters,seedRevenue,scenarioSetup,ANALYST,HR_ONLY} from './planning-harness.mjs';

// ENT-2404 in real Chromium: compare initiatives; probabilistic and deterministic results apart; no causal claims.
test('ENT-2404 scenario comparison browser',async t=>{
 const b=await planningBrowser(),{page,env}=b;
 try{
  await defineOntology(env);await seedMasters(env);await seedRevenue(env,{from:'2025-06'});const {jobs}=await scenarioSetup(env);
  const pairs=Object.entries(jobs).map(([i,j])=>`${i}=${j.id}`).join(',');
  await t.test('real-browser-interaction ENT-2404 three initiatives are compared on screen with distributions, deterministic scenarios and the causal caveat',async()=>{
   await b.signIn(ANALYST);await page.fill('#c-id','cmp-ui');await page.fill('#c-jobs',pairs);await page.fill('#c-target','profit=4000000');assert.equal(await b.act('#c-run'),'比較しました');
   const rows=await b.text('#c-rows');assert.match(rows,/ini-hire-early\s+確率的（分布）\s+profit/);assert.match(rows,/悲観シナリオ（確率ではない）/);assert.match(rows,/楽観シナリオ（確率ではない）/);
   const p=jobs['ini-status-quo'].result.outputs.profit.target.probability;assert.match(rows,new RegExp(`ini-status-quo\\s+確率的（分布）\\s+profit[^\\n]*${(p*100).toFixed(1)}%`));
   assert.match(await b.text('#c-causal'),/因果効果ではありません/);assert.match(await b.text('#c-status'),/同一時点/);
   assert.match(rows,/ini-ads\s+感度（順位相関・観測上の関連）\s+profit\s+demand 0\.\d+/);
  });
  await t.test('japanese-keyboard-error-recovery ENT-2404 a target typed in Japanese numerals is rejected and the numeric target is compared',async()=>{
   await b.signIn(ANALYST);await page.fill('#c-id','cmp-ui-jp');await page.fill('#c-jobs',pairs);await page.evaluate('document.querySelector("#c-target").value="";document.querySelector("#c-target").focus()');await page.send('Input.insertText',{text:'profit=四百万'});
   assert.match(await b.act('#c-run'),/INVALID_ARGUMENT/);await page.evaluate('document.querySelector("#c-target").select()');await page.send('Input.insertText',{text:'profit=4000000'});assert.equal(await b.act('#c-run'),'比較しました');
  });
  await t.test('forbidden-data-absent-in-response-and-dom ENT-2404 HR cannot open the comparison and no figures are returned',async()=>{
   await b.signIn(HR_ONLY);await b.open('cmp-ui');assert.match(await b.text('#message'),/NOT_FOUND/);assert.equal(await b.text('#c-rows'),'');
   const raw=await b.raw('planRead',{id:'cmp-ui'});assert.ok(raw.includes('NOT_FOUND')&&!raw.includes('probabilistic')&&!raw.includes('ini-ads'));
  });
  await t.test('persistent-history-after-reload ENT-2404 the comparison and its history survive a reload',async()=>{
   await b.signIn(ANALYST);await b.open('cmp-ui');const before=await b.text('#history');assert.match(before,/COMPARED/);
   await b.reload();await b.open('cmp-ui');assert.equal(await b.text('#history'),before);assert.match(await b.text('#facts'),/ini-status-quo \/ ini-hire-early \/ ini-ads/);
  });
 }finally{await b.close();}
});
