import {test} from 'node:test';
import assert from 'node:assert/strict';
import {informationBrowser} from './information-browser.mjs';
import {createUnit,transition,announcement,OWNER,NONMEMBER} from './information-harness.mjs';

// ENT-2504 in real Chromium: deal search without leaks and separate announcement/completion facts.
test('ENT-2504 M&A information browser',async t=>{
 const b=await informationBrowser(),{page}=b;
 const searchFor=async text=>{await page.evaluate('document.querySelector("#search-count").textContent="";document.querySelector("#message").textContent=""');await page.fill('#search-text',text);await page.click('#search');await page.until('document.querySelector("#search-count").textContent.length>0||document.querySelector("#message").textContent.length>0');return page.evaluate('document.querySelector("#search-count").textContent||document.querySelector("#message").textContent');};
 try{
  const x=await createUnit(b.env),codename=x.body.title.split(' ').at(-1);
  await t.test('real-browser-interaction ENT-2504 members find the deal and completion is not claimed before it happens',async()=>{
   await b.signIn(OWNER);assert.equal(await searchFor(codename),'1件');
   await page.click('#search-results li');await page.until(`document.querySelector('#detail').dataset.id===${JSON.stringify(x.id)}`);
   await transition(b.env,x.id,'ANNOUNCEMENT_PLANNED');await transition(b.env,x.id,'ANNOUNCED',{publication:announcement(['announcementSummary'])});await b.open(x.id);
   await page.fill('#d-claim','completed');await page.fill('#d-action','generate');await page.fill('#d-destination','internal');await page.click('#decide');
   await page.until('document.querySelector("#decision").textContent.includes("まだ確定していません")');
   await page.fill('#d-claim','announced');await page.evaluate('document.querySelector("#decision").textContent=""');await page.click('#decide');await page.until('document.querySelector("#decision").textContent==="利用できます"');
  });
  await t.test('japanese-keyboard-error-recovery ENT-2504 empty search is rejected and a Japanese query typed by keyboard works',async()=>{
   await b.signIn(OWNER);assert.match(await searchFor(''),/INVALID_ARGUMENT/);
   await page.evaluate('document.querySelector("#search-text").focus()');await page.send('Input.insertText',{text:'合成ターゲット'});
   await page.evaluate('document.querySelector("#search-count").textContent=""');await page.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});await page.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
   await page.until('document.querySelector("#search-count").textContent.length>0');assert.notEqual(await page.evaluate('document.querySelector("#search-count").textContent'),'0件');
  });
  await t.test('forbidden-data-absent-in-response-and-dom ENT-2504 the codename reveals nothing to non-members',async()=>{
   for(const who of [NONMEMBER,'other']){
    await b.signIn(who);assert.equal(await searchFor(codename),'0件');assert.ok(!(await b.text()).includes(x.body.title));
    const response=await page.evaluate(`fetch('/session').then(r=>r.json()).then(s=>fetch('/api',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':s.csrf},body:JSON.stringify({contractVersion:'2.0.0',operation:'infoSearch',body:{text:${JSON.stringify(codename)}},key:crypto.randomUUID()})})).then(r=>r.text())`);
    assert.ok(!response.includes(x.id)&&!response.includes(codename));
   }
  });
  await t.test('persistent-history-after-reload ENT-2504 announcement history survives reload',async()=>{
   await b.signIn(OWNER);await b.open(x.id);const before=await page.evaluate('document.querySelector("#history").textContent');
   await page.navigate(b.origin+'/information');await page.until('document.querySelector("#workspace").hidden===false');await b.open(x.id);
   assert.equal(await page.evaluate('document.querySelector("#history").textContent'),before);assert.match(before,/TRANSITIONED/);
  });
 }finally{await b.close();}
});
