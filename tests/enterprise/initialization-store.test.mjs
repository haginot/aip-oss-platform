import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync,spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import {expected} from './initialization-fixture.mjs';
import {inspectInitialization,initializeStore} from '../../scripts/enterprise/initialization-store.mjs';
import {readCommit,productTransaction} from '../../scripts/enterprise/product-transaction.mjs';
const fixture=t=>{const p=fs.mkdtempSync(join(tmpdir(),'initialization-'));t.after(()=>fs.rmSync(p,{recursive:true,force:true}));return p;};
const run=(p,n)=>spawnSync(process.execPath,[join(import.meta.dirname,'initialization-fixture.mjs'),p,String(n)],{detached:true,encoding:'utf8'});
test('storage-only fresh commit has exactly four roles, empty state and idempotent projections',async t=>{
 const p=fixture(t),e=expected();assert.equal(inspectInitialization(p,e),'EMPTY');
 await initializeStore(p,e,async()=>{});
 assert.equal(inspectInitialization(p,e),'COMMITTED');
 const c=readCommit(p,'evidence/enterprise/fresh-commit.json');assert.equal(c.commit.components.length,4);
 const before=fs.readFileSync(join(p,'work/enterprise/progress.json'));
 assert.equal((await initializeStore(p,e,async()=>{})).status,'ALREADY_INITIALIZED');
 assert.deepEqual(fs.readFileSync(join(p,'work/enterprise/progress.json')),before);
 for(const role of ['progress','selection','authority','index']){
  const bad={...c.commit,components:c.commit.components.filter(x=>x.role!==role)};
  fs.writeFileSync(join(p,'bad.json'),JSON.stringify(bad));
  assert.throws(()=>readCommit(p,'bad.json'),/exact initialization/);
 }
});
test('foreign history and authority failure refuse before creating writer state',async t=>{
 for(const name of ['old-receipt.json','runs/index.json','fresh-intent.json']){
  const p=fixture(t),path=join(p,'evidence/enterprise',name);fs.mkdirSync(join(path,'..'),{recursive:true});fs.writeFileSync(path,'old');
  await assert.rejects(()=>initializeStore(p,expected(),async()=>{}));
  assert.equal(fs.readFileSync(path,'utf8'),'old');assert(!fs.existsSync(join(p,'evidence/enterprise/gate.lock')));
 }
 const p=fixture(t);await assert.rejects(()=>initializeStore(p,expected(),async()=>{throw Error('wrong authority');}),/wrong authority/);
 assert.deepEqual(fs.readdirSync(p),[]);
});
test('dead lock helper cannot publish and retains its diagnostic fence',async t=>{
 const p=fixture(t);
 await assert.rejects(()=>productTransaction(p,{runSlug:'helper-death-fixture'},async lease=>{
  process.kill(lease.writerPid,'SIGKILL');await sleep(20);
  await lease.publish('must-not-exist',Buffer.from('no'));
 }),/helper/);
 assert(!fs.existsSync(join(p,'must-not-exist')));assert(fs.existsSync(join(p,'evidence/enterprise/gate.lock')));
});
test('SIGKILL at each storage publication boundary recovers only exact owned intent',async t=>{
 // Rechecks surround intent, four components, commit and two projections.
 for(let n=3;n<=18;n++){
  const p=fixture(t),first=run(p,n);assert.equal(first.signal,'SIGKILL',first.stderr);
  let next;
  for(let retry=0;retry<30;retry++){
   await sleep(20);next=run(p,0);if(next.status===0)break;
   assert.match(next.stderr,/lock refused|Resource temporarily unavailable|writer PID\/group/);
  }
  assert.equal(next.status,0,next.stderr);readCommit(p,'evidence/enterprise/fresh-commit.json');
 }
});
test('parallel initialization permits only one exact committed state',async t=>{
 const p=fixture(t);
 const launch=()=>new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,[join(import.meta.dirname,'initialization-fixture.mjs'),p,'0'],{detached:true,stdio:['ignore','pipe','pipe']});
  let stderr='';child.stderr.on('data',x=>{stderr+=x;});child.on('error',reject);child.on('close',(status,signal)=>resolve({status,signal,stderr}));
 });
 const results=await Promise.all([launch(),launch()]);
 assert(results.some(r=>r.status===0));
 for(const r of results.filter(r=>r.status!==0))assert.match(r.stderr,/lock refused|Resource temporarily unavailable|foreign|changed/);
 const commit=readCommit(p,'evidence/enterprise/fresh-commit.json');
 assert.equal(commit.commit.attemptId,expected().attemptId);
 assert.equal(inspectInitialization(p,expected()),'COMMITTED');
});
test('partial staging resumes exactly; foreign staging and live PID fences refuse without mutation',async t=>{
 for(const invalid of [false,true]){
  const p=fixture(t),e=expected(),[path,raw]=[...e.files][0];
  fs.mkdirSync(join(p,path,'..'),{recursive:true});const staged=join(p,path+'.staging');fs.writeFileSync(staged,invalid?'foreign':raw.subarray(0,20));
  if(invalid){await assert.rejects(()=>initializeStore(p,e,async()=>{}),/staging/);assert.equal(fs.readFileSync(staged,'utf8'),'foreign');}
  else {await initializeStore(p,e,async()=>{});readCommit(p,'evidence/enterprise/fresh-commit.json');assert(!fs.existsSync(staged));}
 }
 const p=fixture(t),e=expected();
 await assert.rejects(()=>productTransaction(p,e.binding,async()=>{throw Error('intentional owned failure');}),/intentional/);
 const fence=join(p,'evidence/enterprise/gate.lock'),before=fs.readFileSync(fence);
 await assert.rejects(()=>initializeStore(p,e,async()=>{}),/writer PID\/group alive/);
 assert.deepEqual(fs.readFileSync(fence),before);assert(!fs.existsSync(join(p,'work/enterprise/progress.json')));
});
