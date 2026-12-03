import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planningBrowser} from './planning-browser.mjs';
import {defineOntology,seedMasters,seedInitiatives,rollingSetup,scenarioJobs,expectedLine,SALES_DRIVERS,PLANNER,APPROVER,ANALYST,HR_ONLY,FIN} from './planning-harness.mjs';

// ENT-2415 in real Chromium: the planning cycle on screen, from budget to tracking, with separate acceptance scopes.
test('ENT-2415 cross-domain acceptance browser',async t=>{
 const b=await planningBrowser(),{page,env}=b;
 const fill=async values=>{for(const [k,v] of Object.entries(values))await page.fill(k,v);};
 try{
  await defineOntology(env);await seedMasters(env);const {truth,model}=await rollingSetup(env);
  await seedInitiatives(env,[['ini-status-quo','現状維持'],['ini-hire-early','採用前倒し'],['ini-ads','広告配分の変更']]);
  const ds=await env.call(PLANNER,'planDerive',{id:'ds-e2e',kind:'dataset',scope:FIN,query:{type:'revenue',asOf:new Date().toISOString(),purpose:'simulation',where:{product:'prod-basic'},periodFrom:'2026-01'}});
  const jobs=await scenarioJobs(env,{dataset:ds.id});
  await t.test('real-browser-interaction ENT-2415 budget, variance, comparison, approval, reflection and tracking are carried out on screen by the right people',async()=>{
   // Planner: budget from drivers. Approver: confirm and close September.
   await b.signIn(PLANNER);await fill({'#b-id':'b-e2e','#b-dept':'synthetic-sales','#b-year':'2026','#b-drivers':SALES_DRIVERS.map(d=>[d.business,d.product,d.segment,d.units,d.price,d.retention,d.unitCost,d.headcount,d.costPerHead].join(',')).join('\n')});
   assert.equal(await b.act('#b-create'),'予算案を作成しました');assert.match(await b.text('#b-lines'),new RegExp(SALES_DRIVERS.reduce((s,d)=>s+expectedLine(d).revenue,0).toLocaleString('ja-JP')));
   await b.signIn(APPROVER);await fill({'#b-id':'b-e2e','#b-dept':'synthetic-sales','#v-period':'2026-09'});assert.equal(await b.act('#b-confirm'),'予算を確定しました');assert.equal(await b.act('#v-close'),'月次を締めました');
   // Analyst: variance, comparison and a decision.
   await b.signIn(ANALYST);await fill({'#b-dept':'synthetic-sales','#v-id':'var-e2e','#v-budget':'b-e2e','#v-period':'2026-09','#v-basis':'close'});assert.equal(await b.act('#v-run'),'差異を分析しました');
   assert.match(await b.text('#v-rows'),/差異合計/);
   await fill({'#c-id':'cmp-e2e','#c-jobs':Object.entries(jobs).map(([i,j])=>`${i}=${j.id}`).join(','),'#c-target':'profit=4000000'});assert.equal(await b.act('#c-run'),'比較しました');assert.match(await b.text('#c-causal'),/因果効果ではありません/);
   await fill({'#d-id':'dec-e2e','#d-comparison':'cmp-e2e','#d-choice':'ini-ads','#d-owner':PLANNER,'#d-basis':'目標達成確率が最も高い','#d-constraint':'データ担当1名','#d-risk':'広告効果の不確実性','#d-budget':'b-e2e','#d-line':'biz-saas:prod-basic:smb','#d-units':'1600','#d-hires':'1'});
   assert.equal(await b.act('#d-propose'),'決定を起案しました');
   await b.signIn(APPROVER);await page.fill('#d-id','dec-e2e');assert.equal(await b.act('#d-approve'),'承認しました');
   await b.signIn(ANALYST);await page.fill('#d-id','dec-e2e');assert.equal(await b.act('#d-reflect'),'変更案に反映しました');assert.match(await b.text('#d-reflections'),/予算変更案\s+PROPOSED/);
   // Planner: track the outcome with rolling forecasts; acceptance scopes stay separate.
   await b.signIn(PLANNER);await fill({'#w-id':'roll-e2e','#w-model':model.id});for(const m of ['2026-08','2026-09','2026-10','2026-11']){await page.fill('#w-asof',`${m}-10T00:00:00.000Z`);assert.equal(await b.act('#w-roll'),'見込を再計算しました');}
   assert.equal(await b.act('#w-compare'),'予測時点別に比較しました');assert.match(await b.text('#w-rows'),new RegExp(`biz-saas/prod-basic 2026-10\\s+[\\d,.]+\\s+${truth.find(x=>x.product==='prod-basic'&&x.month==='2026-10').units}`));
   await fill({'#d-id':'dec-e2e','#d-forecast':model.id});assert.equal(await b.act('#d-acceptance'),'受入状況を表示しました');
   const scopes=await b.text('#d-scopes');assert.match(scopes,/業務受入\s+反映済み/);assert.match(scopes,/本番接続\s+未接続/);assert.match(scopes,/独立レビュー\s+未完了/);assert.match(await b.text('#d-status'),/未完了（独立レビュー待ち）/);
  });
  await t.test('japanese-keyboard-error-recovery ENT-2415 an owner typed as a Japanese name is rejected and the decision is proposed with the account',async()=>{
   await b.signIn(ANALYST);await fill({'#d-id':'dec-e2e-jp','#d-comparison':'cmp-e2e','#d-choice':'ini-status-quo','#d-basis':'比較用','#d-budget':'','#d-hires':'1'});
   await page.evaluate('document.querySelector("#d-owner").value="";document.querySelector("#d-owner").focus()');await page.send('Input.insertText',{text:'山田'});assert.match(await b.act('#d-propose'),/INVALID_ARGUMENT/);
   await page.evaluate('document.querySelector("#d-owner").select()');await page.send('Input.insertText',{text:PLANNER});assert.equal(await b.act('#d-propose'),'決定を起案しました');
  });
  await t.test('forbidden-data-absent-in-response-and-dom ENT-2415 HR sees neither the chain nor its acceptance status',async()=>{
   await b.signIn(HR_ONLY);for(const id of ['b-e2e','cmp-e2e','dec-e2e','roll-e2e']){await b.open(id);assert.match(await b.text('#message'),/NOT_FOUND/);}
   await page.fill('#d-id','dec-e2e');assert.match(await b.act('#d-acceptance'),/NOT_FOUND/);assert.equal(await b.text('#d-scopes'),'');
   const raw=await b.raw('planAcceptance',{decision:'dec-e2e'});assert.ok(raw.includes('NOT_FOUND')&&!raw.includes('ini-ads'));
  });
  await t.test('persistent-history-after-reload ENT-2415 the decision and tracking histories survive a reload',async()=>{
   await b.signIn(ANALYST);await b.open('dec-e2e');const decision=await b.text('#history');assert.match(decision,/DECISION_PROPOSED[\s\S]*DECISION_APPROVED[\s\S]*DECISION_REFLECTED/);
   await b.open('roll-e2e');const rolling=await b.text('#history');
   await b.reload();await b.open('dec-e2e');assert.equal(await b.text('#history'),decision);await b.open('roll-e2e');assert.equal(await b.text('#history'),rolling);
  });
 }finally{await b.close();}
});
