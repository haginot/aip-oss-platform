import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planningBrowser} from './planning-browser.mjs';
import {defineOntology,seedMasters,seedRevenue,PLANNER,ANALYST,HR_ONLY,FIN} from './planning-harness.mjs';

// ENT-2412 in real Chromium: registering a versioned model and reading separated uncertainty.
test('ENT-2412 probabilistic models browser',async t=>{
 const b=await planningBrowser(),{page,env}=b;
 const spec=dataset=>JSON.stringify({parameters:{units:{fromArtifact:dataset,measure:'units'}},variables:{demand:{dist:'normal',mean:{param:'units'},sd:40},price:{dist:'triangular',min:27000,mode:29800,max:31000}},
  assumptions:[{id:'base',weight:0.7},{id:'slowdown',weight:0.3,set:{units:380}}],outputs:{revenue:'demand*price',profit:'revenue-9000000'},targets:{profit:3000000}});
 const typeSpec=async text=>{await page.evaluate('document.querySelector("#m-spec").value="";document.querySelector("#m-spec").focus()');await page.send('Input.insertText',{text});};
 try{
  await defineOntology(env);await seedMasters(env);await seedRevenue(env,{from:'2025-01'});
  const ds=await env.call(PLANNER,'planDerive',{id:'ds-pro-units',kind:'dataset',scope:FIN,query:{type:'revenue',asOf:new Date().toISOString(),purpose:'simulation',where:{product:'prod-pro'}}});
  await t.test('real-browser-interaction ENT-2412 a model estimated from data is registered and its Monte Carlo result separates the sources of uncertainty',async()=>{
   await b.signIn(PLANNER);await page.fill('#m-id','ui-model');await page.fill('#m-version','1');await page.fill('#m-inputs',ds.id);await typeSpec(spec(ds.id));
   assert.equal(await b.act('#m-create'),'モデルを登録しました');
   const facts=await b.text('#facts');assert.match(facts,/demand: normal/);assert.match(facts,/units=\d+(\.\d+)?±\d/);assert.match(facts,/base\(0\.7\), slowdown\(0\.3\)/);assert.match(facts,/ds-pro-units@/);
   await page.fill('#j-trials','20000');assert.equal(await b.act('#j-create'),'ジョブを作成しました');
   assert.equal(await b.act('#j-run'),'実行が終了しました');assert.match(await b.text('#j-status'),/状態: 成功/);
   assert.match(await b.text('#j-outputs'),/profit/);assert.match(await b.text('#j-outputs'),/目標 3,000,000以上/);
   const u=await page.evaluate('[...document.querySelectorAll("#j-uncertainty tr")].map(r=>r.children.length)');assert.deepEqual(u,[4,4]);
   assert.match(await b.text('#j-sensitivity'),/demand/);assert.match(await b.text('#jobs'),/観測上の関連であり因果効果ではありません/);
  });
  await t.test('japanese-keyboard-error-recovery ENT-2412 a distribution name typed in Japanese is rejected and the corrected model is registered',async()=>{
   await b.signIn(PLANNER);await page.fill('#m-id','ui-jp-model');await page.fill('#m-version','1');await page.fill('#m-inputs','');
   await typeSpec(JSON.stringify({variables:{需要:{dist:'正規分布',mean:100,sd:10}},outputs:{y:'需要'}}));assert.match(await b.act('#m-create'),/INVALID_/);
   await typeSpec(JSON.stringify({variables:{demand:{dist:'正規分布',mean:100,sd:10}},outputs:{y:'demand'}}));assert.match(await b.act('#m-create'),/INVALID_DISTRIBUTION/);
   await typeSpec(JSON.stringify({variables:{demand:{dist:'normal',mean:100,sd:10}},outputs:{y:'demand'}}));assert.equal(await b.act('#m-create'),'モデルを登録しました');
   assert.match(await b.text('#summary'),/ui-jp-model:v1 \/ 確率モデル/);
  });
  await t.test('forbidden-data-absent-in-response-and-dom ENT-2412 a model estimated from sales data is not visible to HR or to non-authors',async()=>{
   await b.signIn(HR_ONLY);await b.open('ui-model:v1');assert.match(await b.text('#message'),/NOT_FOUND/);assert.equal(await b.text('#facts'),'');
   const raw=await b.raw('planRead',{id:'ui-model:v1'});assert.ok(raw.includes('NOT_FOUND')&&!raw.includes('estimate')&&!raw.includes('demand'));
   await b.signIn(ANALYST);await page.fill('#m-id','analyst-model');await typeSpec(JSON.stringify({variables:{x:{dist:'normal',mean:0,sd:1}},outputs:{y:'x'}}));assert.match(await b.act('#m-create'),/PERMISSION_DENIED/);
  });
  await t.test('persistent-history-after-reload ENT-2412 a second model version keeps the first and both survive a reload',async()=>{
   await b.signIn(PLANNER);await page.fill('#m-id','ui-model');await page.fill('#m-version','2');await page.fill('#m-inputs',ds.id);await typeSpec(spec(ds.id).replace('"sd":40','"sd":55'));
   assert.equal(await b.act('#m-create'),'モデルを登録しました');assert.match(await b.text('#facts'),/前の版\s+版1/);const before=await b.text('#history');assert.match(before,/MODEL_VERSION_CREATED/);
   await b.reload();await b.open('ui-model:v2');assert.equal(await b.text('#history'),before);await b.open('ui-model:v1');assert.match(await b.text('#facts'),/前の版\s+なし/);
  });
 }finally{await b.close();}
});
