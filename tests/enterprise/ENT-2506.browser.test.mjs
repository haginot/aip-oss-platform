import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {informationBrowser} from './information-browser.mjs';
import {createUnit,transition,OWNER,APPROVER,NONMEMBER,WORKER} from './information-harness.mjs';

// ENT-2506 on the real screen: the DISC-01..10 disclosure scenarios across state changes.
const VERSION='e'.repeat(64);
const purposes=['deal-evaluation','board-report','forecast','public-disclosure'];
const proof=()=>({medium:'synthetic-official-site',versionDigest:VERSION,items:['announcementSummary'],confirmedAt:new Date().toISOString()});
test('ENT-2506 information state cross-flow browser',async t=>{
 const b=await informationBrowser(),{page}=b,env=b.env;
 await env.f.call('publisher','lifecycleRegister',{kind:'role',key:APPROVER,data:{roles:['info-approver','channel-publisher']}});
 const clear='document.querySelector("#message").textContent=""';
 const openPlan=async id=>{await page.evaluate('document.querySelector("#plan-summary").textContent="";'+clear);await page.fill('#plan-id',id);await page.click('#plan-open');await page.until('document.querySelector("#plan-summary").textContent.length>0||document.querySelector("#message").textContent.length>0');};
 const row=ch=>page.evaluate(`document.querySelector('#plan-targets tr[data-channel=${JSON.stringify(ch)}]')?.textContent??''`);
 const message=()=>page.evaluate('document.querySelector("#message").textContent');
 const clickPublish=async ch=>{await page.fill('#plan-channel',ch);await page.evaluate(clear);await page.click('#plan-publish');await page.until('document.querySelector("#message").textContent.length>0');return message();};
 const dispatchAll=async(mode='dispatch')=>{const s=await env.f.call(OWNER,'infoUpdateStatus',{id:planId});for(const tg of s.targets)if(tg.distribution&&['READY','UNKNOWN'].includes(tg.state))await env.f.kernel.enterpriseInformationWork(env.f.credentials[WORKER],{id:tg.distribution,mode:tg.state==='UNKNOWN'?'reconcile':mode});};
 const u=await createUnit(env,{purposes}),codename=u.body.title.split(' ').at(-1);await transition(env,u.id,'ANNOUNCEMENT_PLANNED');
 let p=await env.f.call(OWNER,'infoUpdatePlan',{id:'plan-'+randomUUID().slice(0,8),unit:u.id,purpose:'public-disclosure',expectedVersionDigest:VERSION,targets:['website','sns'].map(channel=>({channel,owner:OWNER,due:new Date(Date.now()+3600000).toISOString(),items:['announcementSummary']})),basis:[{source:'synthetic://policy',label:'方針'}]});
 p=await env.f.call(APPROVER,'infoUpdateApprove',{id:p.id,revision:p.revision,decision:'APPROVE'});const planId=p.id;
 for(const ch of ['website','sns']){const s=await env.f.call(OWNER,'infoUpdateStatus',{id:planId});await env.f.call(OWNER,'infoUpdateDraft',{id:planId,revision:s.revision,channel:ch,artifact:'draft-'+randomUUID().slice(0,8)});}
 try{
  await t.test('DISC-01 undisclosed information is absent from search, detail and responses on screen',async()=>{
   await b.signIn(NONMEMBER);await page.fill('#search-text',codename);await page.evaluate('document.querySelector("#search-count").textContent=""');await page.click('#search');
   await page.until('document.querySelector("#search-count").textContent.length>0');assert.equal(await page.evaluate('document.querySelector("#search-count").textContent'),'0件');
   await b.open(u.id);assert.match(await message(),/NOT_FOUND/);assert.ok(!(await b.text()).includes(u.body.title));
  });
  await t.test('DISC-02 prepared drafts are shown to the plan owner and bound to the planned version',async()=>{
   await b.signIn(OWNER);await openPlan(planId);assert.match(await row('website'),/下書き済み/);assert.match(await page.evaluate('document.querySelector("#plan-summary").textContent'),new RegExp(VERSION.slice(0,12)));
  });
  await t.test('DISC-03 the scheduled time alone does not release; publication works after the official evidence',async()=>{
   await b.signIn(APPROVER);await openPlan(planId);assert.match(await clickPublish('website'),/INVALID_STATE/);
   await transition(env,u.id,'ANNOUNCED',{publication:proof()});await openPlan(planId);assert.match(await clickPublish('website'),/依頼しました/);
  });
  await t.test('DISC-04 an unknown official state stops later publication on screen',async()=>{
   const v=await createUnit(env,{purposes});await transition(env,v.id,'ANNOUNCEMENT_PLANNED');
   let q=await env.f.call(OWNER,'infoUpdatePlan',{id:'plan-'+randomUUID().slice(0,8),unit:v.id,purpose:'public-disclosure',expectedVersionDigest:VERSION,targets:[{channel:'faq',owner:OWNER,due:new Date(Date.now()+3600000).toISOString(),items:['announcementSummary']}],basis:[{source:'s',label:'l'}]});
   q=await env.f.call(APPROVER,'infoUpdateApprove',{id:q.id,revision:q.revision,decision:'APPROVE'});await env.f.call(OWNER,'infoUpdateDraft',{id:q.id,revision:q.revision,channel:'faq',artifact:'draft-'+randomUUID().slice(0,8)});
   await transition(env,v.id,'UNKNOWN');await b.signIn(APPROVER);await openPlan(q.id);assert.match(await clickPublish('faq'),/INVALID_STATE|PERMISSION_DENIED/);
  });
  await t.test('DISC-05 outsiders see only the published item of a partially disclosed document',async()=>{
   await b.signIn(NONMEMBER);await b.open(u.id);const items=await page.evaluate('document.querySelector("#items").textContent');
   assert.match(items,/公表概要/);assert.ok(!items.includes('取引金額')&&!items.includes('12000000000'));
  });
  await t.test('DISC-06 completion is shown per channel after the delivered content is confirmed',async()=>{
   await dispatchAll();await b.signIn(OWNER);await openPlan(planId);assert.match(await row('website'),/公開済み/);
  });
  await t.test('DISC-07 partial success and an unknown result are visible and resolved without a second post',async()=>{
   await b.signIn(APPROVER);await openPlan(planId);assert.match(await clickPublish('sns'),/依頼しました/);env.effects.fault('lost-ack');await dispatchAll();
   await openPlan(planId);assert.match(await row('website'),/公開済み/);assert.match(await row('sns'),/結果不明/);
   await dispatchAll();await openPlan(planId);assert.match(await row('sns'),/公開済み/);
  });
  await t.test('DISC-08 a correction marks sent channels and unrecoverable copies are not recorded as recalled',async()=>{
   await transition(env,u.id,'CORRECTED',{items:{announcementSummary:{label:'公表概要',value:'訂正後の合成概要',classification:'CONFIDENTIAL',published:true}}});
   await b.signIn('publisher');await openPlan(planId);assert.match(await row('sns'),/是正が必要/);
   await page.fill('#plan-channel','sns');await page.fill('#remediation-action','retracted');await page.fill('#remediation-note','回収済み');await page.evaluate(clear);await page.click('#remediate');await page.until('document.querySelector("#message").textContent.includes("INVALID_ARGUMENT")');
   await page.fill('#remediation-action','notified-unrecoverable');await page.fill('#remediation-note','回収不能のため訂正投稿');await page.evaluate(clear);await page.click('#remediate');await page.until('document.querySelector("#message").textContent.includes("記録しました")');
  });
  await t.test('DISC-09 approvals, basis and reflected channels are visible to every function with access',async()=>{
   await b.signIn(OWNER);await b.open(u.id);const history=await page.evaluate('document.querySelector("#history").textContent');assert.match(history,/TRANSITIONED/);
   await openPlan(planId);const mine=await page.evaluate('document.querySelector("#plan-history").textContent');for(const e of ['APPROVED','DRAFTED','PUBLISH_REQUESTED','REMEDIATED'])assert.ok(mine.includes(e),e);
   await b.signIn(APPROVER);await openPlan(planId);assert.equal(await page.evaluate('document.querySelector("#plan-history").textContent'),mine);
  });
  await t.test('DISC-10 the abnormal paths are exercised on screen and in the API suite',async()=>{
   await b.signIn(OWNER);await openPlan(planId);assert.match(await row('sns'),/notified-unrecoverable/);
  });
  await t.test('real-browser-interaction ENT-2506 the plan, channels and unit are operated in Chromium',async()=>{
   await b.signIn(OWNER);await openPlan(planId);assert.equal(await page.evaluate('document.querySelector("#plan-targets").children.length'),2);
  });
  await t.test('japanese-keyboard-error-recovery ENT-2506 a mistyped plan id is reported and corrected by keyboard',async()=>{
   await b.signIn(OWNER);await page.evaluate('document.querySelector("#plan-id").value="";document.querySelector("#plan-id").focus()');await page.send('Input.insertText',{text:'計画 不明'});
   await page.evaluate('document.querySelector("#plan-summary").textContent="";'+clear);await page.click('#plan-open');await page.until('document.querySelector("#message").textContent.length>0');
   assert.match(await message(),/INVALID_ARGUMENT|NOT_FOUND/);await page.evaluate('document.querySelector("#plan-id").select()');await page.send('Input.insertText',{text:planId});
   await page.evaluate('document.querySelector("#plan-summary").textContent=""');await page.click('#plan-open');await page.until('document.querySelector("#plan-summary").textContent.length>0');
  });
  await t.test('forbidden-data-absent-in-response-and-dom ENT-2506 other departments see neither the plan nor the unit',async()=>{
   await b.signIn('other');await openPlan(planId);assert.match(await message(),/NOT_FOUND/);assert.equal(await page.evaluate('document.querySelector("#plan-targets").children.length'),0);
   const response=await page.evaluate(`fetch('/session').then(r=>r.json()).then(s=>fetch('/api',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':s.csrf},body:JSON.stringify({contractVersion:'2.0.0',operation:'infoUpdateStatus',body:{id:${JSON.stringify(planId)}},key:crypto.randomUUID()})})).then(r=>r.text())`);
   assert.ok(!response.includes('訂正後の合成概要')&&!response.includes(u.id));
  });
  await t.test('persistent-history-after-reload ENT-2506 plan and unit history survive reload',async()=>{
   await b.signIn(OWNER);await openPlan(planId);const before=await page.evaluate('document.querySelector("#plan-history").textContent');
   await page.navigate(b.origin+'/information');await page.until('document.querySelector("#workspace").hidden===false');await openPlan(planId);
   assert.equal(await page.evaluate('document.querySelector("#plan-history").textContent'),before);
  });
 }finally{await b.close();}
});
