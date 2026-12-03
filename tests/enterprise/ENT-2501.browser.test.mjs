import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {informationBrowser} from './information-browser.mjs';
import {OWNER,APPROVER,NONMEMBER} from './information-harness.mjs';

test('ENT-2501 information state browser',async t=>{
 const b=await informationBrowser(),{page}=b,id='unit-'+randomUUID().slice(0,8),title=`画面登録の合成案件 ${id}`;
 try{
  await t.test('real-browser-interaction ENT-2501 register, request termination and approve by a second person',async()=>{
   await b.signIn(OWNER);await page.fill('#new-id',id);await page.fill('#title',title);await page.fill('#case-id','deal-'+id);
   await page.evaluate(`document.querySelectorAll('.item [data-part=value]')[0].value='合成提携の概要';document.querySelectorAll('.item [data-part=value]')[1].value='合成取引条件 100億円'`);
   await page.fill('#basis-source','synthetic://board/minutes');await page.fill('#basis-label','取締役会議事録（合成）');await page.click('#create button');
   await page.until(`document.querySelector('#detail').dataset.id===${JSON.stringify(id)}`);
   await b.local.f.call(OWNER,'infoMember',{id,principal:APPROVER,present:true});await b.open(id);
   await page.fill('#to','TERMINATED');await page.fill('#t-source','synthetic://board/termination');await page.fill('#t-label','破談の決議');await page.click('#transition');
   await page.until(`document.querySelector('#summary').textContent.includes('承認待ち')||document.querySelector('#message').textContent.length>0`);
   assert.equal(await page.evaluate('document.querySelector("#message").textContent'),'');
   await page.click('#approve');await page.until('document.querySelector("#message").textContent.includes("PERMISSION_DENIED")');
   await b.signIn(APPROVER);await b.open(id);await page.click('#approve');await page.until(`document.querySelector('#summary').textContent.includes('状態: 破談・検討終了')`);
   const history=await page.evaluate('document.querySelector("#history").textContent');assert.ok(history.includes('CREATED')&&history.includes('TRANSITIONED'));
  });
  await t.test('japanese-keyboard-error-recovery ENT-2501 invalid identifier corrected with Japanese keyboard input',async()=>{
   await b.signIn(OWNER);const fixed='unit-'+randomUUID().slice(0,8);
   await page.fill('#new-id','不正な ID');await page.evaluate('document.querySelector("#title").value=""');await page.evaluate('document.querySelector("#title").focus()');await page.send('Input.insertText',{text:'キーボード入力の合成案件'});
   await page.fill('#case-id','deal-kb');await page.evaluate(`document.querySelectorAll('.item [data-part=value]')[0].value='合成概要'`);await page.fill('#basis-source','synthetic://kb');await page.fill('#basis-label','根拠');
   await page.click('#create button');await page.until('document.querySelector("#message").textContent.includes("INVALID_ARGUMENT")');
   await page.evaluate('document.querySelector("#new-id").focus();document.querySelector("#new-id").select()');await page.send('Input.insertText',{text:fixed});
   await page.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'});await page.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
   await page.until(`document.querySelector('#detail').dataset.id===${JSON.stringify(fixed)}`);assert.match(await page.evaluate('document.querySelector("#summary").textContent'),/キーボード入力の合成案件/);
  });
  await t.test('forbidden-data-absent-in-response-and-dom ENT-2501 non-participants and other departments see nothing',async()=>{
   for(const who of [NONMEMBER,'other']){
    await b.signIn(who);await b.open(id);assert.match(await page.evaluate('document.querySelector("#message").textContent'),/NOT_FOUND/);
    assert.ok(!(await b.text()).includes(title)&&!(await b.text()).includes('100億円'));
    const response=await page.evaluate(`fetch('/session').then(r=>r.json()).then(s=>fetch('/api',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':s.csrf},body:JSON.stringify({contractVersion:'2.0.0',operation:'infoFreshness',body:{},key:crypto.randomUUID()})})).then(r=>r.text())`);
    assert.ok(!response.includes(id)&&!response.includes(title));
   }
  });
  await t.test('persistent-history-after-reload ENT-2501 versions and history are read back after reload',async()=>{
   await b.signIn(OWNER);await b.open(id);const before=await page.evaluate('[...document.querySelectorAll("#history li")].map(x=>x.textContent)');
   await page.navigate(b.origin+'/information');await page.until('document.querySelector("#workspace").hidden===false');await b.open(id);
   assert.deepEqual(await page.evaluate('[...document.querySelectorAll("#history li")].map(x=>x.textContent)'),before);
  });
 }finally{await b.close();}
});
