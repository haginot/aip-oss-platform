// Cross-department flows on the real screens (ENT-701): journeys and handoffs are
// operated on /controls by department desks, and the receiving desk starts its bound
// case on /lifecycle. Intermediate stages that the per-use-case browser suites already
// cover are completed through the API to keep the run focused on the handoff boundary.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {localEnvironment} from '../../../scripts/enterprise/local.mjs';
import {scope as baseScope} from '../../../scripts/enterprise/fixture.mjs';
import {SyntheticPort} from '../../../src/enterprise/worker.mjs';
import {browser} from '../browser-helper.mjs';
import {attributes} from '../lifecycle-harness.mjs';
import {flowConfig,prepareFlow,createCase,complete,startJourney,offer,accept,handOn,departmentScope} from './flow-harness.mjs';

const value=(type,v)=>type==='strings'?v.join(','):String(v);

export function flowBrowser(name){
 const flow=flowConfig(name);
 test(`${name} cross-domain browser`,async t=>{
  const scopes=['CONFIDENTIAL','STRICT','RESTRICTED'].map(classification=>({...baseScope,classification}));
  const local=await localEnvironment({fixtureOptions:{enterpriseScopes:scopes}});
  local.f.kernel.lifecyclePort=new SyntheticPort(local.effects.url);
  const env={f:local.f,effects:local.effects};
  let page;
  try{
   const steps=await prepareFlow(env,flow,{idp:local.idp});page=await browser({environment:local});
   const origin=local.gateway.origin,text=selector=>page.evaluate(`document.querySelector(${JSON.stringify(selector)}).textContent`);
   const signIn=async(who,path,ready)=>{
    await page.navigate(origin+'/login');await page.until('!!document.querySelector("select[name=account]")');await page.fill('select[name=account]',who);await page.click('button');
    await page.until(`document.querySelector('#identity')?.textContent==='ログイン中: ${who}'`);await page.navigate(origin+path);
    await page.until(`document.querySelector('#identity')?.textContent==='ログイン中: ${who}'${ready?'&&'+ready:''}`);
   };
   // /controls: journeys and handoffs.
   const controls=who=>signIn(who,'/controls','document.querySelector("#workspace").hidden===false');
   const controlMessage=async run=>{await page.evaluate('document.querySelector("#message").textContent=""');await run();await page.until('document.querySelector("#message").textContent.length>0&&document.querySelector("#message").textContent!=="読込み中"');return text('#message');};
   const openJourney=async id=>{await page.fill('#target',id);return controlMessage(()=>page.click('#open'));};
   const createJourneyOnScreen=async step=>{
    await controls(step.desk);
    await page.evaluate('const k=document.querySelector("#kind");k.value="journey";k.dispatchEvent(new Event("change"))');await page.until('document.querySelector("#creation-scope").options.length>0');
    const wanted=departmentScope(step.department,flow.journeyClassification);
    await page.evaluate(`{const s=document.querySelector('#creation-scope');s.value=[...s.options].find(o=>{const v=JSON.parse(o.value);return v.departmentId===${JSON.stringify(wanted.departmentId)}&&v.classification===${JSON.stringify(wanted.classification)};}).value;}`);
    const id=randomUUID();await page.fill('#new-id',id);await page.fill('#flow',flow.journeyFlow);
    assert.equal(await controlMessage(()=>page.evaluate('document.querySelector("#create").requestSubmit()')),'保存・検証しました');return id;
   };
   const offerOnScreen=async(from,to,journey,reference)=>{
    await controls(from.desk);await openJourney(journey);
    await page.fill('#department',to.department);await page.fill('#reference',reference);await page.fill('#task',to.label);
    assert.equal(await controlMessage(()=>page.click('#offer')),'保存・検証しました');
   };
   const acceptOnScreen=async(to,journey)=>{
    await controls(to.desk);await openJourney(journey);assert.equal(await controlMessage(()=>page.click('#accept')),'保存・検証しました');
    return (await text('#detail')).match(/引継ぎイベントID: (\S+)/)[1];
   };
   // /lifecycle: the receiving desk starts its case from the accepted handoff.
   const lifecycle=(who,step,query='')=>signIn(who,'/lifecycle?definition='+encodeURIComponent(step.d.id)+query,`document.querySelector('#definition').value===${JSON.stringify(step.d.id)}&&document.querySelector('#governance').children.length>0`);
   const createOnScreen=async(step,{journey,eventId},id=randomUUID())=>{
    await page.fill('#new-id',id);await page.fill('#title',`${step.label}（画面起案 ${id.slice(0,8)}）`);await page.fill('#content',`${step.d.title}の部門横断合成データです。`);
    const attrs=attributes(step.d,id);
    for(const [key,a] of Object.entries(step.d.attributes)){if(!(key in attrs))continue;if(a.type==='boolean')await page.evaluate(`document.querySelector('#attribute-${key}').checked=${attrs[key]?'true':'false'}`);else await page.fill('#attribute-'+key,value(a.type,attrs[key]));}
    await page.fill('#handoff-journey',journey);await page.fill('#handoff-event',eventId);
    await page.evaluate('document.querySelector("#message").textContent=""');await page.evaluate('document.querySelector("#create").requestSubmit()');
    await page.until('document.querySelector("#message").textContent.length>0');return {id,message:await text('#message')};
   };
   const openCase=async id=>{await page.evaluate('document.querySelector("#message").textContent="";document.querySelector("#detail").dataset.id=""');await page.fill('#target',id);await page.click('#open');
    await page.until(`document.querySelector('#detail').dataset.id===${JSON.stringify(id)}&&document.querySelector('#history').children.length>0||document.querySelector('#message').textContent.length>0`);};

   const run={};
   await t.test(`${name} positive desks create, offer and accept the handoff and start the bound case on screen`,async()=>{
    run.journey=await createJourneyOnScreen(steps[0]);
    run.cases=[await createCase(env,steps[0])];await complete(env,steps[0],run.cases[0]);
    await offerOnScreen(steps[0],steps[1],run.journey,run.cases[0]);
    run.eventId=await acceptOnScreen(steps[1],run.journey);
    await lifecycle(steps[1].desk,steps[1]);const created=await createOnScreen(steps[1],{journey:run.journey,eventId:run.eventId});
    assert.equal(created.message,'起案を保存しました');
    assert.equal(await text('#handoff'),`部門間引継ぎ: 経路 ${run.journey} / 工程 1 / 前工程の案件 ${run.cases[0]}`);assert.match(await text('#history'),/HANDOFF_BOUND/);
    run.cases.push(created.id);await complete(env,steps[1],created.id);
    for(let i=2;i<steps.length;i++){const {id}=await handOn(env,flow,steps,run.journey,run.cases,i);run.cases.push(id);await complete(env,steps[i],id);}
    const last=steps.length-1;await lifecycle('manager',steps[last]);await openCase(run.cases[last]);
    assert.match(await text('#status'),/状態: 完了/);assert.match(await text('#handoff'),new RegExp(`工程 ${last} / 前工程の案件 ${run.cases[last-1]}`));
    await controls(steps[0].desk);await openJourney(run.journey);assert.equal(await text('#state'),'ACCEPTED');
    await page.screenshot(`ENT-701-${name}-positive`);
   });
   await t.test(`${name} negative-authorization other departments and outsiders see neither the bound handoff nor the cases`,async()=>{
    await lifecycle(steps[2].desk,steps[2]);const misuse=await createOnScreen(steps[2],{journey:run.journey,eventId:run.eventId});assert.match(misuse.message,/NOT_FOUND/);
    await lifecycle(steps[1].desk,steps[0]);await openCase(run.cases[0]);assert.match(await text('#message'),/NOT_FOUND/);assert.equal(await page.evaluate('document.querySelector("#detail").hidden'),true);
    for(const who of ['other','reader']){
     await lifecycle(who,steps[1]).catch(()=>signIn(who,'/lifecycle?definition='+encodeURIComponent(steps[1].d.id)));await openCase(run.cases[1]);
     assert.match(await text('#message'),/NOT_FOUND|PERMISSION_DENIED/);assert.ok(!(await page.evaluate('document.body.innerText')).includes(steps[1].label+'（画面起案'));
     await controls(who);assert.match(await openJourney(run.journey),/NOT_FOUND|PERMISSION_DENIED/);assert.equal(await text('#detail'),'');
    }
   });
   await t.test(`${name} persistence the bound case and the journey keep their history after reload`,async()=>{
    await lifecycle(steps[1].desk,steps[1],'&case='+encodeURIComponent(run.cases[1]));await page.until(`document.querySelector('#detail').dataset.id===${JSON.stringify(run.cases[1])}`);
    const before={handoff:await text('#handoff'),history:await text('#history')};
    await page.navigate(origin+'/lifecycle?definition='+encodeURIComponent(steps[1].d.id)+'&case='+encodeURIComponent(run.cases[1]));await page.until(`document.querySelector('#detail').dataset.id===${JSON.stringify(run.cases[1])}`);
    assert.deepEqual({handoff:await text('#handoff'),history:await text('#history')},before);assert.match(before.history,/HANDOFF_BOUND/);
    await controls(steps[0].desk);await openJourney(run.journey);const history=await text('#history');
    await page.navigate(origin+'/controls');await page.until('document.querySelector("#workspace").hidden===false');await openJourney(run.journey);assert.equal(await text('#history'),history);
   });
   await t.test(`${name} failure-recovery early starts and cancelled journeys are refused on screen and the corrected order succeeds`,async()=>{
    const journey=await startJourney(env,flow,steps),upstream=await createCase(env,steps[0]);await complete(env,steps[0],upstream);
    const eventId=await offer(env,flow,journey,steps[0],steps[1],upstream,1);
    await lifecycle(steps[1].desk,steps[1]);const early=await createOnScreen(steps[1],{journey,eventId});assert.match(early.message,/INVALID_STATE/);
    assert.equal(await acceptOnScreen(steps[1],journey),eventId);
    await lifecycle(steps[1].desk,steps[1]);const retried=await createOnScreen(steps[1],{journey,eventId},early.id);assert.equal(retried.message,'起案を保存しました');
    const cancelled=await startJourney(env,flow,steps),other=await createCase(env,steps[0]);await complete(env,steps[0],other);
    const pending=await offer(env,flow,cancelled,steps[0],steps[1],other,1);await accept(env,cancelled,steps[1],pending);
    await controls(steps[0].desk);await openJourney(cancelled);assert.equal(await controlMessage(()=>page.click('#cancel')),'保存・検証しました');assert.equal(await text('#state'),'CANCELLED');
    await lifecycle(steps[1].desk,steps[1]);const orphan=await createOnScreen(steps[1],{journey:cancelled,eventId:pending});assert.match(orphan.message,/INVALID_STATE/);
    await page.screenshot(`ENT-701-${name}-recovery`);
   });
  }finally{await page?.close();await local.close();}
 });
}
