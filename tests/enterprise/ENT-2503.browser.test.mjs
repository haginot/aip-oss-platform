import {test} from 'node:test';
import assert from 'node:assert/strict';
import {informationBrowser} from './information-browser.mjs';
import {createUnit,minutesAgo,OWNER,WORKER} from './information-harness.mjs';

// ENT-2503 in real Chromium: freshness, gaps, failures and dependents shown to the owner.
test('ENT-2503 freshness browser',async t=>{
 const b=await informationBrowser(),{page}=b;
 const row=id=>page.evaluate(`document.querySelector('#freshness tr[data-id=${JSON.stringify(id)}]')?.textContent??''`);
 const reload=async()=>{await page.click('#reload');await new Promise(r=>setTimeout(r,200));};
 try{
  const x=await createUnit(b.env);
  await b.env.f.call('publisher','infoDependentRegister',{id:'index-'+x.id,unit:x.id,kind:'search-index',ref:'synthetic://index'});
  await t.test('real-browser-interaction ENT-2503 gaps, staleness and dependents appear and clear after reconciliation',async()=>{
   await b.signIn(OWNER);assert.match(await row(x.id),/1 \/ 0/);
   await b.env.f.call(WORKER,'infoEvent',{unit:x.id,sequence:2,change:{basis:[{source:'synthetic://src/2',label:'原本'}],state:'ANNOUNCEMENT_PLANNED'},approvedBy:{subject:OWNER}});
   await reload();assert.match(await row(x.id),/欠落あり/);
   await b.env.f.call('publisher','infoReconcile',{unit:x.id,snapshot:{sourceVersion:2,state:'ANNOUNCEMENT_PLANNED',checkedAt:minutesAgo(240)}});
   await reload();const stale=await row(x.id);assert.ok(!stale.includes('欠落あり'));assert.match(stale,/鮮度切れ/);assert.match(stale,/STALE:1/);assert.match(stale,/公表予定/);
   await b.env.f.call('publisher','infoReconcile',{unit:x.id,snapshot:{sourceVersion:2,checkedAt:new Date().toISOString()}});await reload();assert.ok(!(await row(x.id)).includes('鮮度切れ'));
  });
  await t.test('japanese-keyboard-error-recovery ENT-2503 a mistyped identifier is reported and corrected by keyboard',async()=>{
   await b.signIn(OWNER);await page.evaluate('document.querySelector("#target").focus()');await page.send('Input.insertText',{text:'存在しない 情報'});
   await page.evaluate('document.querySelector("#message").textContent=""');await page.click('#open');await page.until('document.querySelector("#message").textContent.includes("INVALID_ARGUMENT")');
   await page.evaluate('document.querySelector("#target").select()');await page.send('Input.insertText',{text:x.id});await b.open(x.id);
   assert.match(await page.evaluate('document.querySelector("#summary").textContent'),/公表予定/);
  });
  await t.test('forbidden-data-absent-in-response-and-dom ENT-2503 freshness rows are absent for other departments and non-participants',async()=>{
   for(const who of ['other','reviewer']){await b.signIn(who);await reload();assert.equal(await row(x.id),'');assert.ok(!(await b.text()).includes(x.body.title));}
  });
  await t.test('persistent-history-after-reload ENT-2503 applied event history is read back after reload',async()=>{
   await b.signIn(OWNER);await b.open(x.id);const before=await page.evaluate('document.querySelector("#history").textContent');assert.match(before,/RECONCILED_FROM_SOURCE/);
   await page.navigate(b.origin+'/information');await page.until('document.querySelector("#workspace").hidden===false');await b.open(x.id);
   assert.equal(await page.evaluate('document.querySelector("#history").textContent'),before);
  });
 }finally{await b.close();}
});
