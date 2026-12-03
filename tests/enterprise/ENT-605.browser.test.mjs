import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {localEnvironment} from '../../scripts/enterprise/local.mjs';
import {scope as baseScope} from '../../scripts/enterprise/fixture.mjs';
import {SyntheticPort} from '../../src/enterprise/worker.mjs';
import {browser} from './browser-helper.mjs';
import {definitionFor,create,read,setRoles,startRoles,performerRoles,PERFORMERS,CREATOR} from './lifecycle-harness.mjs';

// ENT-605 in real Chromium: grounded extraction, held mistakes, manual path, confirmation.
const d=definitionFor('ENT-801');
const secretLine='社外秘メモ: 合成の未公表情報 ZQX-7731';
const source=`件名: 合成新製品の発表\nembargoUntil: 2000-04-01T00:00:00Z\n配信先区分: press-wire,corporate-site\n${secretLine}\n`;
test('ENT-605 grounded drafting browser',async t=>{
 const scopes=['CONFIDENTIAL','STRICT','RESTRICTED'].map(classification=>({...baseScope,classification}));
 const local=await localEnvironment({fixtureOptions:{enterpriseScopes:scopes}});
 local.f.kernel.lifecyclePort=new SyntheticPort(local.effects.url);
 const env={f:local.f,d,effects:local.effects,scope:scopes.find(s=>s.classification===d.governance.classification)};
 for(const who of PERFORMERS)await setRoles(env,who,performerRoles(d));await setRoles(env,CREATOR,startRoles(d));
 const container=await create(env,{title:'根拠文書の受付'}),documentId='doc-'+randomUUID().slice(0,8);
 await local.f.call(CREATOR,'documentUpload',{id:container,documentId,name:documentId,mime:'text/plain',classification:'CONFIDENTIAL',content:source,retainUntil:'2099-01-01T00:00:00Z'});
 const page=await browser({environment:local}),origin=local.gateway.origin,path='/lifecycle?definition='+encodeURIComponent(d.id);
 const signIn=async who=>{
  await page.navigate(origin+'/login');await page.until('!!document.querySelector("select[name=account]")');await page.fill('select[name=account]',who);await page.click('button');
  await page.until(`document.querySelector('#identity')?.textContent==='ログイン中: ${who}'`);await page.navigate(origin+path);
  await page.until(`document.querySelector('#definition').value===${JSON.stringify(d.id)}&&!!document.querySelector('#draft-value-channels')`);
 };
 const fillDraft=async(mode,doc=documentId)=>{await page.fill('#draft-object',container);await page.fill('#draft-document',doc);await page.fill('#draft-version','1');await page.fill('#draft-title','画面からの根拠付き起案');await page.fill('#draft-mode',mode);await page.evaluate('document.querySelector("#draft-mode").dispatchEvent(new Event("change"))');};
 const run=async()=>{await page.evaluate('document.querySelector("#draft-result").hidden=true;document.querySelector("#message").textContent=""');await page.click('#draft-run');await page.until('document.querySelector("#draft-result").hidden===false||document.querySelector("#message").textContent.length>0');};
 let created;
 try{
  await t.test('real-browser-interaction ENT-605 model extraction with citations, field confirmation and case creation',async()=>{
   await signIn(CREATOR);await fillDraft('model');await run();
   assert.match(await page.evaluate('document.querySelector("#draft-state").textContent'),/提案/);
   assert.ok((await page.evaluate('document.querySelector("#draft-fields").textContent')).includes('embargoUntil: 2000-04-01T00:00:00Z'));
   await page.click('#draft-confirm-channels');await page.click('#draft-confirm');await page.until('document.querySelector("#message").textContent.includes("INVALID_ARGUMENT")');
   await page.click('#draft-confirm-embargoUntil');await page.click('#draft-confirm');await page.until('document.querySelector("#detail").hidden===false&&document.querySelector("#message").textContent.includes("作成しました")');
   created=await page.evaluate('document.querySelector("#detail").dataset.id');const c=await read(env,created);assert.equal(c.stage.id,'fact-check');assert.deepEqual(c.attributes.channels,['press-wire','corporate-site']);
  });
  await t.test('japanese-keyboard-error-recovery ENT-605 held mis-extraction, wrong document and manual keyboard entry',async()=>{
   await signIn(CREATOR);local.model.mode('misextract');await fillDraft('model');await run();local.model.mode('normal');
   assert.match(await page.evaluate('document.querySelector("#draft-state").textContent'),/保留/);assert.match(await page.evaluate('document.querySelector("#draft-issues").textContent'),/誤抽出/);
   assert.equal(await page.evaluate('document.querySelector("#draft-confirm").disabled'),true);
   await fillDraft('manual','missing-document');await run();assert.match(await page.evaluate('document.querySelector("#message").textContent'),/NOT_FOUND/);
   await fillDraft('manual');
   for(const [id,text] of [['draft-value-embargoUntil','2000-04-01T00:00:00Z'],['draft-excerpt-embargoUntil','embargoUntil: 2000-04-01T00:00:00Z'],['draft-value-channels','press-wire,corporate-site'],['draft-excerpt-channels','配信先区分: press-wire,corporate-site']]){
    await page.evaluate(`document.querySelector('#${id}').focus()`);await page.send('Input.insertText',{text});
   }
   await run();assert.match(await page.evaluate('document.querySelector("#draft-state").textContent'),/提案/);
   await page.click('#draft-confirm-embargoUntil');await page.click('#draft-confirm-channels');
   await page.evaluate('document.querySelector("#draft-content").focus()');await page.send('Input.insertText',{text:'手入力で根拠を確認した日本語の内容'});
   await page.click('#draft-confirm');await page.until('document.querySelector("#message").textContent.includes("作成しました")');
   assert.equal((await read(env,await page.evaluate('document.querySelector("#detail").dataset.id'))).content,'手入力で根拠を確認した日本語の内容');
  });
  await t.test('forbidden-data-absent-in-response-and-dom ENT-605 another department cannot use or see the evidence',async()=>{
   await setRoles(env,'other',startRoles(d));await signIn('other');await fillDraft('model');await run();
   assert.match(await page.evaluate('document.querySelector("#message").textContent'),/NOT_FOUND|PERMISSION_DENIED/);
   assert.ok(!(await page.evaluate('document.body.innerText')).includes('ZQX-7731'));
   const response=await page.evaluate(`fetch('/session').then(r=>r.json()).then(s=>fetch('/api',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':s.csrf},body:JSON.stringify({contractVersion:'2.0.0',operation:'documentRead',body:{id:${JSON.stringify(container)},documentId:${JSON.stringify(documentId)},version:1},key:crypto.randomUUID()})})).then(r=>r.text())`);
   assert.ok(!response.includes('ZQX-7731'));
  });
  await t.test('persistent-history-after-reload ENT-605 created case history is read back after reload',async()=>{
   await signIn(CREATOR);await page.navigate(origin+path+'&case='+encodeURIComponent(created));await page.until(`document.querySelector('#detail').dataset.id===${JSON.stringify(created)}`);
   const history=await page.evaluate('[...document.querySelectorAll("#history li")].map(x=>x.textContent)');assert.ok(history.some(x=>x.includes('CREATED')));
   assert.ok(!(await page.evaluate('document.body.innerText')).includes('ZQX-7731'),'evidence text beyond the cited fields is not copied into the case');
  });
 }finally{await page.close();await local.close();}
});
