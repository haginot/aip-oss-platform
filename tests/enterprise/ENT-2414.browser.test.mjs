import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planningBrowser} from './planning-browser.mjs';
import {PLANNER,APPROVER,HR_ONLY,FIN} from './planning-harness.mjs';

// ENT-2414 in real Chromium: create, run, verify, approve, truncate and inspect jobs.
test('ENT-2414 reproducible simulation jobs browser',async t=>{
 const b=await planningBrowser(),{page,env}=b;
 const jobForm=async values=>{for(const [k,v] of Object.entries({'#j-model':'ui-jobs','#j-version':'1','#j-seed':'20261203','#j-trials':'20000','#j-millis':'60000','#j-cost':'5000000',...values}))await page.fill(k,v);};
 try{
  await env.call(PLANNER,'simModelCreate',{id:'ui-jobs',version:1,scope:FIN,purpose:'simulation',description:'画面検証用',spec:{variables:{volume:{dist:'poisson',lambda:30},margin:{dist:'beta',alpha:3,beta:7}},outputs:{profit:'volume*margin*100000-600000'},targets:{profit:0}}});
  await t.test('real-browser-interaction ENT-2414 a job is run, reproduced exactly and approved by a second person',async()=>{
   await b.signIn(PLANNER);await jobForm({'#j-id':'ui-job-1'});assert.equal(await b.act('#j-create'),'ジョブを作成しました');assert.match(await b.text('#j-status'),/状態: 実行待ち/);
   assert.equal(await b.act('#j-run'),'実行が終了しました');assert.match(await b.text('#j-status'),/状態: 成功 \/ 試行 20000\/20000 \/ seed 20261203/);
   assert.equal(await b.act('#j-verify'),'再現性を確認しました');assert.match(await b.text('#j-status'),/再現確認: REPRODUCED/);
   assert.match(await b.act('#j-approve'),/PERMISSION_DENIED/);
   await b.signIn(APPROVER);await page.fill('#j-id','ui-job-1');assert.equal(await b.act('#j-approve'),'承認しました');assert.match(await b.text('#j-status'),/承認: reviewer/);assert.match(await b.text('#summary'),/状態: 承認済み/);
  });
  await t.test('japanese-keyboard-error-recovery ENT-2414 a seed typed in Japanese numerals is rejected and the corrected job is created',async()=>{
   await b.signIn(PLANNER);await jobForm({'#j-id':'ui-job-jp'});await page.evaluate('document.querySelector("#j-seed").value="";document.querySelector("#j-seed").focus()');await page.send('Input.insertText',{text:'二十'});
   assert.match(await b.act('#j-create'),/INVALID_ARGUMENT/);
   await page.evaluate('document.querySelector("#j-seed").select()');await page.send('Input.insertText',{text:'20'});assert.equal(await b.act('#j-create'),'ジョブを作成しました');assert.match(await b.text('#j-status'),/seed 20 /);
  });
  await t.test('forbidden-data-absent-in-response-and-dom ENT-2414 a truncated job shows no result and other departments see no job',async()=>{
   await b.signIn(PLANNER);await jobForm({'#j-id':'ui-job-cut','#j-cost':'15000'});await b.act('#j-create');assert.equal(await b.act('#j-run'),'実行が終了しました');
   assert.match(await b.text('#j-status'),/打切り: COST（5000試行で停止・結果なし）/);assert.equal(await page.evaluate('document.querySelector("#j-outputs").children.length'),0);
   const raw=await b.raw('planRead',{id:'ui-job-cut'});assert.match(raw,/"result":null/);
   await b.signIn(HR_ONLY);await b.open('ui-job-1');assert.match(await b.text('#message'),/NOT_FOUND/);assert.equal(await b.text('#facts'),'');
   const other=await b.raw('planRead',{id:'ui-job-1'});assert.ok(other.includes('NOT_FOUND')&&!other.includes('resultDigest')&&!other.includes('profit'));
  });
  await t.test('persistent-history-after-reload ENT-2414 the approved job and its chunk history survive a reload',async()=>{
   await b.signIn(PLANNER);await b.open('ui-job-1');const before=await b.text('#history');
   assert.match(before,/JOB_CREATED[\s\S]*CHUNK_COMPLETED[\s\S]*JOB_SUCCEEDED[\s\S]*JOB_VERIFIED[\s\S]*JOB_APPROVED/);
   await b.reload();await b.open('ui-job-1');assert.equal(await b.text('#history'),before);assert.match(await b.text('#facts'),/承認\s+reviewer/);
  });
 }finally{await b.close();}
});
