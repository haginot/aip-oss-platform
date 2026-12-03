// Real Chromium against the local gateway, OIDC reference IdP and reference effects.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {localEnvironment} from '../../scripts/enterprise/local.mjs';
import {scope as baseScope} from '../../scripts/enterprise/fixture.mjs';
import {SyntheticPort} from '../../src/enterprise/worker.mjs';
import {browser} from './browser-helper.mjs';
import {definitionFor,attributes,eligible,read,setRoles,consent,qualify,startRoles,performerRoles,PERFORMERS,CREATOR,WORKER} from './lifecycle-harness.mjs';

const FUTURE='2099-12-31T00:00:00Z';
const value=(type,v)=>type==='strings'?v.join(','):String(v);

export function lifecycleBrowserSuite(issueId){
 const d=definitionFor(issueId);
 test(`${issueId} lifecycle browser`,async t=>{
  const scopes=['CONFIDENTIAL','STRICT','RESTRICTED'].map(classification=>({...baseScope,classification}));
  const local=await localEnvironment({fixtureOptions:{enterpriseScopes:scopes}});
  local.f.kernel.lifecyclePort=new SyntheticPort(local.effects.url);
  const env={f:local.f,d,effects:local.effects,scope:scopes.find(s=>s.classification===d.governance.classification)};
  for(const who of PERFORMERS)await setRoles(env,who,performerRoles(d));await setRoles(env,CREATOR,startRoles(d));
  for(const c of d.controls.filter(c=>c.type==='consent'))for(const s of [d.fixture.attributes[c.subjectAttribute]].flat().filter(Boolean))await consent(env,s,c.purpose,'GRANTED');
  for(const c of d.controls.filter(c=>c.type==='qualification'))for(const who of PERFORMERS)await qualify(env,who,c.qualification,FUTURE);
  const page=await browser({environment:local});
  const origin=local.gateway.origin,path='/lifecycle?definition='+encodeURIComponent(d.id);
  const signIn=async who=>{
   await page.navigate(origin+'/login');await page.until('!!document.querySelector("select[name=account]")');await page.fill('select[name=account]',who);await page.click('button');
   await page.until(`document.querySelector('#identity')?.textContent==='ログイン中: ${who}'`);await page.navigate(origin+path);
   await page.until(`document.querySelector('#identity')?.textContent==='ログイン中: ${who}'&&document.querySelector('#definition').value===${JSON.stringify(d.id)}&&document.querySelector('#governance').children.length>0`);
  };
  const open=async id=>{await page.fill('#target',id);await page.click('#open');await page.until(`document.querySelector('#detail').dataset.id===${JSON.stringify(id)}&&document.querySelector('#history').children.length>0`);};
  const revision=()=>page.evaluate('document.querySelector("#status").textContent');
  const submitAndWait=async(selector,id)=>{const before=await revision();await page.click(selector);await page.until(`document.querySelector('#status').textContent!==${JSON.stringify(before)}||document.querySelector('#message').textContent.startsWith('操作を完了できません')`);const message=await page.evaluate('document.querySelector("#message").textContent');assert.ok(!message.startsWith('操作を完了できません'),message);await open(id);};
  const fillCreate=async(id,attrs,title,content)=>{
   await page.fill('#new-id',id);await page.fill('#title',title);await page.fill('#content',content);
   for(const [name,a] of Object.entries(d.attributes)){
    if(!(name in attrs))continue;
    if(a.type==='boolean')await page.evaluate(`document.querySelector('#attribute-${name}').checked=${attrs[name]?'true':'false'}`);
    else await page.fill('#attribute-'+name,value(a.type,attrs[name]));
   }
  };
  try{
   const id=randomUUID(),title=`${d.title} 画面起案 ${id.slice(0,8)}`;
   await t.test(`real-browser-interaction ${issueId} lifecycle completed through the screen by separate role holders`,async()=>{
    await signIn(CREATOR);await fillCreate(id,attributes(d,id),title,`${d.title}の合成データ（画面から入力）`);
    await page.click('#create button');await page.until(`document.querySelector('#detail').dataset.id===${JSON.stringify(id)}`);
    for(let i=0;i<30;i++){
     const x=await read(env,id);if(x.status!=='ACTIVE')break;const stage=d.stages.find(s=>s.id===x.stage.id);
     if(stage.kind==='approval'){
      const actors=eligible(env,x,stage).slice(0,stage.quorum-x.approvals.filter(v=>v.stage===stage.id&&v.current&&v.decision==='APPROVE').length);
      for(const who of actors){await signIn(who);await open(id);await submitAndWait('#approve',id);}continue;
     }
     const who=eligible(env,x,stage)[0];await signIn(who);await open(id);
     await page.fill('#note',`${stage.label}を画面から記録`);
     if(d.controls.some(c=>c.type==='evidenceRequired'&&c.stage===stage.id)){await page.fill('#evidence-source',`synthetic://${issueId}/${id}/${stage.id}`);await page.fill('#evidence-label',`${stage.label}の根拠`);}
     await submitAndWait('#advance-submit',id);
     if(stage.kind==='effect'){await signIn(WORKER);await open(id);await submitAndWait('#dispatch',id);}
    }
    await signIn(CREATOR);await open(id);
    assert.match(await page.evaluate('document.querySelector("#status").textContent'),/状態: 完了/);
    assert.equal(await page.evaluate('document.querySelectorAll("#stages .done").length'),d.stages.length);
    const x=await read(env,id);for(const e of x.effects){assert.equal(e.state,'ACCEPTED');assert.ok((await local.effects.ledger()).some(r=>r.id===e.operationId));}
   });
   await t.test(`japanese-keyboard-error-recovery ${issueId} invalid case ID is rejected and corrected with keyboard input`,async()=>{
    await signIn(CREATOR);const fixed=randomUUID();
    await fillCreate('不正な ID',attributes(d,fixed),'','');
    await page.evaluate('document.querySelector("#title").focus()');await page.send('Input.insertText',{text:`${d.title} 日本語入力`});
    await page.evaluate('document.querySelector("#content").focus()');await page.send('Input.insertText',{text:'キーボードで入力した合成の内容'});
    await page.click('#create button');await page.until('document.querySelector("#message").textContent.includes("INVALID_ARGUMENT")');
    await page.evaluate('document.querySelector("#new-id").focus();document.querySelector("#new-id").select()');await page.send('Input.insertText',{text:fixed});
    await page.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'});await page.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    await page.until(`document.querySelector('#detail').dataset.id===${JSON.stringify(fixed)}`);
    assert.equal((await read(env,fixed)).title,`${d.title} 日本語入力`);
   });
   await t.test(`forbidden-data-absent-in-response-and-dom ${issueId} other department sees neither the case nor its content`,async()=>{
    for(const who of ['other','reader']){
     await signIn(who);await page.fill('#target',id);await page.click('#open');await page.until('document.querySelector("#message").textContent.includes("NOT_FOUND")');
     assert.ok(!(await page.evaluate('document.body.innerText')).includes(title));assert.equal(await page.evaluate('document.querySelector("#detail").hidden'),true);
     const response=await page.evaluate(`fetch('/session').then(r=>r.json()).then(s=>fetch('/api',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':s.csrf},body:JSON.stringify({contractVersion:'2.0.0',operation:'lifecycleRead',body:{id:${JSON.stringify(id)},purpose:${JSON.stringify(d.governance.purpose)}},key:crypto.randomUUID()})})).then(r=>r.text())`);
     assert.ok(!response.includes(title));assert.match(response,/NOT_FOUND/);
    }
   });
   await t.test(`persistent-history-after-reload ${issueId} history is read back from storage after reload`,async()=>{
    await signIn(CREATOR);await open(id);const before=await page.evaluate('[...document.querySelectorAll("#history li")].map(x=>x.textContent)');
    await page.navigate(origin+path);await page.until(`document.querySelector('#definition').value===${JSON.stringify(d.id)}`);await open(id);
    const after=await page.evaluate('[...document.querySelectorAll("#history li")].map(x=>x.textContent)');
    assert.deepEqual(after,before);assert.ok(after.some(x=>x.includes('CREATED')));
   });
  }finally{await page.close();await local.close();}
 });
}
