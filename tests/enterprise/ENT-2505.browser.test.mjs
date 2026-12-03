import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {informationBrowser} from './information-browser.mjs';
import {createUnit,transition,OWNER,APPROVER,WORKER} from './information-harness.mjs';

// ENT-2505 in real Chromium: per-channel publication and remediation after a correction.
const VERSION='b'.repeat(64);
test('ENT-2505 post-announcement updates browser',async t=>{
 const b=await informationBrowser(),{page}=b,env=b.env;
 await env.f.call('publisher','lifecycleRegister',{kind:'role',key:APPROVER,data:{roles:['info-approver','channel-publisher']}});
 const openPlan=async id=>{await page.evaluate('document.querySelector("#plan-summary").textContent="";document.querySelector("#message").textContent=""');await page.fill('#plan-id',id);await page.click('#plan-open');await page.until('document.querySelector("#plan-summary").textContent.length>0||document.querySelector("#message").textContent.length>0');};
 const row=ch=>page.evaluate(`document.querySelector('#plan-targets tr[data-channel=${JSON.stringify(ch)}]')?.textContent??''`);
 try{
  const x=await createUnit(env,{purposes:['deal-evaluation','board-report','public-disclosure']});await transition(env,x.id,'ANNOUNCEMENT_PLANNED');
  let plan=await env.f.call(OWNER,'infoUpdatePlan',{id:'plan-'+randomUUID().slice(0,8),unit:x.id,purpose:'public-disclosure',expectedVersionDigest:VERSION,
   targets:['website','sns'].map(channel=>({channel,owner:OWNER,due:new Date(Date.now()+3600000).toISOString(),items:['announcementSummary']})),basis:[{source:'synthetic://policy',label:'更新方針'}]});
  plan=await env.f.call(APPROVER,'infoUpdateApprove',{id:plan.id,revision:plan.revision,decision:'APPROVE'});
  for(const channel of ['website','sns']){const s=await env.f.call(OWNER,'infoUpdateStatus',{id:plan.id});await env.f.call(OWNER,'infoUpdateDraft',{id:plan.id,revision:s.revision,channel,artifact:'draft-'+randomUUID().slice(0,8)});}
  await t.test('real-browser-interaction ENT-2505 publication is refused before the official release and sent per channel afterwards',async()=>{
   await b.signIn(APPROVER);await openPlan(plan.id);await page.fill('#plan-channel','website');await page.click('#plan-publish');
   await page.until('document.querySelector("#message").textContent.includes("INVALID_STATE")');
   await transition(env,x.id,'ANNOUNCED',{publication:{medium:'synthetic-official-site',versionDigest:VERSION,items:['announcementSummary'],confirmedAt:new Date().toISOString()}});
   for(const channel of ['website','sns']){await openPlan(plan.id);await page.fill('#plan-channel',channel);await page.evaluate('document.querySelector("#message").textContent=""');await page.click('#plan-publish');await page.until('document.querySelector("#message").textContent.includes("依頼しました")');}
   const s=await env.f.call(OWNER,'infoUpdateStatus',{id:plan.id});for(const tg of s.targets)await env.f.kernel.enterpriseInformationWork(env.f.credentials[WORKER],{id:tg.distribution,mode:'dispatch'});
   await openPlan(plan.id);assert.match(await row('website'),/公開済み/);assert.match(await row('sns'),/公開済み/);assert.match(await row('sns'),/回収不能/);
  });
  await t.test('japanese-keyboard-error-recovery ENT-2505 an impossible remediation is refused and the correct one is typed in Japanese',async()=>{
   await transition(env,x.id,'CORRECTED',{items:{announcementSummary:{label:'公表概要',value:'訂正後の合成概要',classification:'CONFIDENTIAL',published:true}}});
   await b.signIn('publisher');await openPlan(plan.id);assert.match(await row('sns'),/是正が必要/);
   await page.fill('#plan-channel','sns');await page.fill('#remediation-action','retracted');await page.evaluate('document.querySelector("#remediation-note").focus()');await page.send('Input.insertText',{text:'削除できたと主張'});
   await page.evaluate('document.querySelector("#message").textContent=""');await page.click('#remediate');await page.until('document.querySelector("#message").textContent.includes("INVALID_ARGUMENT")');
   await page.fill('#remediation-action','notified-unrecoverable');await page.evaluate('document.querySelector("#remediation-note").select()');await page.send('Input.insertText',{text:'拡散済みのため回収不能。訂正投稿を実施'});
   await page.evaluate('document.querySelector("#message").textContent=""');await page.click('#remediate');await page.until('document.querySelector("#message").textContent.includes("記録しました")');
   assert.match(await row('sns'),/notified-unrecoverable/);
  });
  await t.test('forbidden-data-absent-in-response-and-dom ENT-2505 another department cannot open the plan',async()=>{
   await b.signIn('other');await openPlan(plan.id);assert.match(await page.evaluate('document.querySelector("#message").textContent'),/NOT_FOUND/);
   assert.equal(await page.evaluate('document.querySelector("#plan-targets").children.length'),0);assert.ok(!(await b.text()).includes('訂正後の合成概要'));
  });
  await t.test('persistent-history-after-reload ENT-2505 plan history survives reload',async()=>{
   await b.signIn(OWNER);await openPlan(plan.id);const before=await page.evaluate('document.querySelector("#plan-history").textContent');assert.match(before,/REMEDIATED/);
   await page.navigate(b.origin+'/information');await page.until('document.querySelector("#workspace").hidden===false');await openPlan(plan.id);
   assert.equal(await page.evaluate('document.querySelector("#plan-history").textContent'),before);
  });
 }finally{await b.close();}
});
