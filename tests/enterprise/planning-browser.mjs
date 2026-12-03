// Browser setup for the business planning screen (ENT-2401..2415), real Chromium.
import {randomUUID} from 'node:crypto';
import {localEnvironment} from '../../scripts/enterprise/local.mjs';
import {browser} from './browser-helper.mjs';
import {SCOPES,setupGrants} from './planning-harness.mjs';

export async function planningBrowser(){
 const local=await localEnvironment({fixtureOptions:{enterpriseScopes:SCOPES}});await setupGrants(local.f);
 const page=await browser({environment:local}),origin=local.gateway.origin;
 const env={f:local.f,call:(who,operation,body={},key=randomUUID())=>local.f.kernel.enterprise(local.f.credentials[who],{operation,body,key})};
 const b={local,env,page,origin,
  async signIn(who){
   await page.navigate(origin+'/login');await page.until('!!document.querySelector("select[name=account]")');await page.fill('select[name=account]',who);await page.click('button');
   await page.until(`document.querySelector('#identity')?.textContent==='ログイン中: ${who}'`);await page.navigate(origin+'/planning');
   await page.until(`document.querySelector('#identity')?.textContent==='ログイン中: ${who}'&&document.querySelector('#workspace').hidden===false`);
  },
  // Clicks a button and waits until the message or the given element changes.
  async act(selector,until){await page.evaluate('document.querySelector("#message").textContent=""');await page.click(selector);await page.until(until??'document.querySelector("#message").textContent.length>0');return page.evaluate('document.querySelector("#message").textContent');},
  async type(selector,text){await page.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.value='';e.focus();})()`);await page.send('Input.insertText',{text});},
  async open(id){await page.evaluate('document.querySelector("#object").dataset.id="";document.querySelector("#message").textContent=""');await page.fill('#target',id);await page.click('#open');await page.until(`document.querySelector('#object').dataset.id===${JSON.stringify(id)}||document.querySelector('#message').textContent.length>0`);},
  text:selector=>page.evaluate(`document.querySelector(${JSON.stringify(selector??'body')}).innerText`),
  // Raw API call from inside the signed-in page, returning the HTTP body text.
  raw:(operation,body)=>page.evaluate(`fetch('/session').then(r=>r.json()).then(s=>fetch('/api',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':s.csrf},body:JSON.stringify({contractVersion:'2.0.0',operation:${JSON.stringify(operation)},body:${JSON.stringify(body)},key:crypto.randomUUID()})})).then(r=>r.text())`),
  async reload(){await page.navigate(origin+'/planning');await page.until('document.querySelector("#workspace").hidden===false');},
  async close(){await page.close();await local.close();}};
 return b;
}
