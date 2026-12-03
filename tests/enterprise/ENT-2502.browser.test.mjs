import {test} from 'node:test';
import assert from 'node:assert/strict';
import {informationBrowser} from './information-browser.mjs';
import {createUnit,transition,announcement,OWNER,NONMEMBER} from './information-harness.mjs';

// ENT-2502 in real Chromium: decisions by destination and purpose; public view only of published items.
test('ENT-2502 dynamic use decisions browser',async t=>{
 const b=await informationBrowser(),{page}=b;
 try{
  const x=await createUnit(b.env);await transition(b.env,x.id,'ANNOUNCEMENT_PLANNED');await transition(b.env,x.id,'ANNOUNCED',{publication:announcement(['announcementSummary'])});
  const decide=async(action,purpose,destination)=>{await page.fill('#d-action',action);await page.fill('#d-purpose',purpose);await page.fill('#d-destination',destination);await page.evaluate('document.querySelector("#decision").textContent="";document.querySelector("#message").textContent=""');await page.click('#decide');await page.until('document.querySelector("#decision").textContent.length>0||document.querySelector("#message").textContent.length>0');return page.evaluate('document.querySelector("#decision").textContent||document.querySelector("#message").textContent');};
  await t.test('real-browser-interaction ENT-2502 internal use is allowed while the public presentation of unpublished items is refused',async()=>{
   await b.signIn(OWNER);await b.open(x.id);
   assert.equal(await decide('generate','board-report','internal'),'利用できます');
   assert.match(await decide('distribute','public-disclosure','public-presentation'),/未公表の項目です/);
  });
  await t.test('japanese-keyboard-error-recovery ENT-2502 invalid purpose typed in Japanese is rejected and corrected',async()=>{
   await b.signIn(OWNER);await b.open(x.id);
   await page.evaluate('document.querySelector("#d-purpose").value="";document.querySelector("#d-purpose").focus()');await page.send('Input.insertText',{text:'取締役会 報告'});
   await page.evaluate('document.querySelector("#decision").textContent="";document.querySelector("#message").textContent=""');await page.click('#decide');await page.until('document.querySelector("#message").textContent.includes("INVALID_ARGUMENT")');
   await page.evaluate('document.querySelector("#d-purpose").select()');await page.send('Input.insertText',{text:'board-report'});await page.fill('#d-destination','internal');await page.fill('#d-action','read');
   await page.evaluate('document.querySelector("#message").textContent=""');await page.click('#decide');await page.until('document.querySelector("#decision").textContent==="利用できます"');
  });
  await t.test('forbidden-data-absent-in-response-and-dom ENT-2502 non-participants see only published items and other departments nothing',async()=>{
   await b.signIn(NONMEMBER);await b.open(x.id);
   const items=await page.evaluate('document.querySelector("#items").textContent');assert.match(items,/公表概要/);assert.ok(!items.includes('取引金額')&&!items.includes('12000000000'));
   assert.ok(!(await b.text()).includes(x.body.title));
   const response=await page.evaluate(`fetch('/session').then(r=>r.json()).then(s=>fetch('/api',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':s.csrf},body:JSON.stringify({contractVersion:'2.0.0',operation:'infoRead',body:{id:${JSON.stringify(x.id)}},key:crypto.randomUUID()})})).then(r=>r.text())`);
   assert.ok(!response.includes('12000000000')&&!response.includes(x.body.title));
   await b.signIn('other');await b.open(x.id);assert.match(await page.evaluate('document.querySelector("#message").textContent'),/NOT_FOUND/);assert.ok(!(await b.text()).includes('公表概要'));
  });
  await t.test('persistent-history-after-reload ENT-2502 the announced state and its history survive reload',async()=>{
   await b.signIn(OWNER);await b.open(x.id);await page.navigate(b.origin+'/information');await page.until('document.querySelector("#workspace").hidden===false');await b.open(x.id);
   assert.match(await page.evaluate('document.querySelector("#summary").textContent'),/正式公表/);assert.match(await page.evaluate('document.querySelector("#history").textContent'),/TRANSITIONED/);
  });
 }finally{await b.close();}
});
