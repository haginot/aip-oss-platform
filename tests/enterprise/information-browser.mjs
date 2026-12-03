// Browser setup for the information state screen (ENT-2501..2503).
import {localEnvironment} from '../../scripts/enterprise/local.mjs';
import {scope as baseScope} from '../../scripts/enterprise/fixture.mjs';
import {SyntheticPort} from '../../src/enterprise/worker.mjs';
import {browser} from './browser-helper.mjs';
import {APPROVER} from './information-harness.mjs';

export async function informationBrowser(){
 const scopes=['CONFIDENTIAL','STRICT','RESTRICTED'].map(classification=>({...baseScope,classification}));
 const local=await localEnvironment({fixtureOptions:{enterpriseScopes:scopes}});local.f.kernel.lifecyclePort=new SyntheticPort(local.effects.url);
 await local.f.call('publisher','lifecycleRegister',{kind:'role',key:APPROVER,data:{roles:['info-approver']}});
 const page=await browser({environment:local}),origin=local.gateway.origin;
 const env={f:local.f,effects:local.effects,scope:scopes[0],restart(){}};
 return {local,env,page,origin,
  async signIn(who){
   await page.navigate(origin+'/login');await page.until('!!document.querySelector("select[name=account]")');await page.fill('select[name=account]',who);await page.click('button');
   await page.until(`document.querySelector('#identity')?.textContent==='ログイン中: ${who}'`);await page.navigate(origin+'/information');
   await page.until(`document.querySelector('#identity')?.textContent==='ログイン中: ${who}'&&document.querySelector('#workspace').hidden===false`);
  },
  async open(id){await page.evaluate('document.querySelector("#detail").dataset.id="";document.querySelector("#message").textContent=""');await page.fill('#target',id);await page.click('#open');await page.until(`document.querySelector('#detail').dataset.id===${JSON.stringify(id)}&&document.querySelector('#detail').hidden===false||document.querySelector('#message').textContent.length>0`);},
  text:()=>page.evaluate('document.body.innerText'),
  async close(){await page.close();await local.close();}};
}
