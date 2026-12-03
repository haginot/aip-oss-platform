import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {localEnvironment} from '../../scripts/enterprise/local.mjs';
import {scope as baseScope} from '../../scripts/enterprise/fixture.mjs';
import {SyntheticPort} from '../../src/enterprise/worker.mjs';
import {browser} from './browser-helper.mjs';
import {definitionFor,create,read,setRoles,startRoles,performerRoles,PERFORMERS,CREATOR} from './lifecycle-harness.mjs';

// ENT-601 inbox in real Chromium: lists, detail, return, history and boundaries.
const d=definitionFor('ENT-801');
test('ENT-601 inbox browser',async t=>{
 const scopes=['CONFIDENTIAL','STRICT','RESTRICTED'].map(classification=>({...baseScope,classification}));
 const local=await localEnvironment({fixtureOptions:{enterpriseScopes:scopes}});
 local.f.kernel.lifecyclePort=new SyntheticPort(local.effects.url);
 const env={f:local.f,d,effects:local.effects,scope:scopes.find(s=>s.classification===d.governance.classification)};
 for(const who of PERFORMERS)await setRoles(env,who,performerRoles(d));await setRoles(env,CREATOR,startRoles(d));
 const page=await browser({environment:local}),origin=local.gateway.origin;
 const signIn=async who=>{
  await page.navigate(origin+'/login');await page.until('!!document.querySelector("select[name=account]")');await page.fill('select[name=account]',who);await page.click('button');
  await page.until(`document.querySelector('#identity')?.textContent==='ログイン中: ${who}'`);await page.navigate(origin+'/inbox');
  await page.until(`document.querySelector('#identity')?.textContent==='ログイン中: ${who}'&&document.querySelector('#department').options.length>1`);
 };
 const rows=()=>page.evaluate('[...document.querySelectorAll("#items tr")].map(r=>r.textContent)');
 try{
  const title=`Inbox画面 ${randomUUID().slice(0,8)}`,id=await create(env,{title});
  await t.test('real-browser-interaction ENT-601 role inbox, detail, return and history in the browser',async()=>{
   await signIn('manager');await page.until(`document.querySelector('#items').textContent.includes(${JSON.stringify(title)})`);
   assert.equal(await page.evaluate('document.querySelector("#inbox-count").textContent'),await page.evaluate('document.querySelector("#count-actionable").textContent'));
   await page.evaluate(`[...document.querySelectorAll('#items a')].find(a=>a.href.includes(${JSON.stringify(id)})).click()`);
   await page.until(`location.pathname==='/lifecycle'&&document.querySelector('#detail').dataset.id===${JSON.stringify(id)}`);
   await page.fill('#note','事実確認を画面で完了');await page.click('#advance-submit');await page.until(`document.querySelector('#status').textContent.includes('法務/IR承認')`);
   await page.click('#return');await page.until(`document.querySelector('#status').textContent.includes('事実確認')`);
   assert.ok((await page.evaluate('document.querySelector("#history").textContent')).includes('RETURNED'));
   await signIn(CREATOR);await page.click('#tab-returned');await page.until(`document.querySelector('#items').textContent.includes(${JSON.stringify(title)})`);
   await page.click('#tab-mine');assert.ok((await rows()).some(r=>r.includes(title)));
  });
  await t.test('japanese-keyboard-error-recovery ENT-601 keyboard filter and invalid case number recovery',async()=>{
   await signIn('manager');
   await page.evaluate('document.querySelector("#target").focus()');await page.send('Input.insertText',{text:'存在しない 案件'});
   await page.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});await page.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
   await page.until('document.querySelector("#message").textContent.includes("INVALID_ARGUMENT")');
   await page.evaluate('document.querySelector("#target").select()');await page.send('Input.insertText',{text:id});
   await page.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});await page.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
   await page.until(`location.pathname==='/lifecycle'&&document.querySelector('#detail').dataset.id===${JSON.stringify(id)}`);
   await page.navigate(origin+'/inbox');await page.until('document.querySelector("#department").options.length>1');
   await page.fill('#department',d.department);await page.evaluate('document.querySelector("#department").dispatchEvent(new Event("change"))');
   await page.until(`document.querySelector('#items').textContent.includes(${JSON.stringify(title)})`);
  });
  await t.test('forbidden-data-absent-in-response-and-dom ENT-601 other department inbox has no row, count or text',async()=>{
   for(const who of ['other','reader']){
    await signIn(who);
    assert.ok(!(await page.evaluate('document.body.innerText')).includes(title));assert.equal(await page.evaluate('document.querySelector("#inbox-count").textContent'),'0');
    const response=await page.evaluate(`fetch('/session').then(r=>r.json()).then(s=>fetch('/api',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':s.csrf},body:JSON.stringify({contractVersion:'2.0.0',operation:'lifecycleInbox',body:{},key:crypto.randomUUID()})})).then(r=>r.text())`);
    assert.ok(!response.includes(title)&&!response.includes(id));
   }
  });
  await t.test('persistent-history-after-reload ENT-601 history and inbox survive reload',async()=>{
   await signIn(CREATOR);await page.click('#tab-mine');await page.until(`document.querySelector('#items').textContent.includes(${JSON.stringify(title)})`);
   await page.navigate(origin+`/lifecycle?definition=${encodeURIComponent(d.id)}&case=${encodeURIComponent(id)}`);await page.until(`document.querySelector('#detail').dataset.id===${JSON.stringify(id)}`);
   const history=await page.evaluate('[...document.querySelectorAll("#history li")].map(x=>x.textContent)');assert.ok(history.some(x=>x.includes('RETURNED')));
   assert.equal(history.length,(await read(env,id)).history.length);
  });
 }finally{await page.close();await local.close();}
});
