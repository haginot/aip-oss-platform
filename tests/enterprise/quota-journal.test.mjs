import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {reserveQuota,readQuotaJournal,quotaLimits} from '../../scripts/native-controls/quota-journal.mjs';
const binding={stateId:'fixture',executionId:'fixture-execution'};
function fixture(t){
 const root=fs.mkdtempSync(join(tmpdir(),'quota-journal-')),journal=join(root,'journal'),head=join(root,'head');
 fs.mkdirSync(journal,{mode:0o700});fs.mkdirSync(head,{mode:0o700});t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 return {root,journal,head,read:()=>readQuotaJournal(journal,head,binding),claim:c=>reserveQuota(journal,head,binding,c)};
}
const bytes=(id,kind,n)=>({id,iteration:1,kind:'bytes',class:kind,bytes:n,objects:1});
test('versioned public partitions preserve historical limits and the same total and later-phase reserves',t=>{
 for(const [version,limits] of [[undefined,[2,8,4,2]],[2,[3,7,4,2]]]){
  const f=fixture(t);
  for(const [phase,limit] of limits.entries()){
   const c={...bytes('phase:'+phase,'provider',limit*1024**2),scope:'public',phase,
    ...(version===undefined?{}:{publicBudgetVersion:version})};
   f.claim(c);const before=f.read();
   assert.throws(()=>f.claim({...c,id:c.id+':overflow',bytes:1}),/public (phase|occurrence) quota exhausted/);
   assert.deepEqual(f.read(),before);
  }
  assert.equal(f.read().used.provider,16*1024**2);
 }
});
test('unknown or mixed public budgets cannot reopen allowance or mutate the journal',t=>{
 for(const version of [null,0,3,'2',1.5]){
  const f=fixture(t),before=f.read();
  assert.throws(()=>f.claim({...bytes('bad','provider',1),scope:'public',phase:0,publicBudgetVersion:version}),/unknown public budget/);
  assert.deepEqual(f.read(),before);
 }
 for(const [first,next] of [[1,2],[2,1]]){
  const f=fixture(t);f.claim({...bytes('first','provider',1),scope:'public',phase:0,publicBudgetVersion:first});
  const before=f.read();
  for(const iteration of [1,2])assert.throws(()=>f.claim({...bytes('switch','provider',1),iteration,scope:'public',phase:1,publicBudgetVersion:next}),/version changed/);
  assert.throws(()=>f.claim({...bytes('private','metadata',1),publicBudgetVersion:2}),/non-public claim/);
  assert.deepEqual(f.read(),before);
 }
});
test('exact replay is readonly; every class has a finite nonrefundable lifetime reservation',t=>{
 const f=fixture(t);
 for(const [kind,n] of Object.entries(quotaLimits)){
  const claim=bytes(kind,kind,kind==='payload'?128*1024**2:n);f.claim(claim);
  const before=f.read();assert(f.claim(claim).replayed);assert.deepEqual(f.read(),before);
  assert.throws(()=>f.claim(bytes(kind+'-other',kind,1)),kind==='payload'?/one payload/:/quota exhausted/);
  assert.deepEqual(f.read(),before);
 }
 assert.throws(()=>f.claim(bytes('source','source',12)),/idempotency payload differs/);
});
test('provider call claims preserve report and real status-judgment allowances within eight',t=>{
 const f=fixture(t);
 for(const [phase,limit] of [[1,4],[2,3],[3,1]]){
  for(let n=1;n<=limit;n++)f.claim({id:`p:${phase}:${n}`,iteration:1,kind:'provider-call',phase,objects:1});
  assert.throws(()=>f.claim({id:`p:${phase}:5`,iteration:1,kind:'provider-call',phase,objects:1}),/attempts exhausted/);
 }
 assert.equal(f.read().claims.length,8);
 assert.throws(()=>f.claim({id:'later',iteration:237,kind:'provider-call',phase:1,objects:1}),/occurrence limit/);
});
test('complete projection rollback, interrupted head and reused live lock remain fenced',t=>{
 for(const fault of ['rollback','intent','lock']){
  const f=fixture(t);f.claim(bytes('source','source',32));
  if(fault==='rollback')fs.unlinkSync(join(f.journal,'00000001-claim.json'));
  if(fault==='intent')fs.writeFileSync(join(f.head,'00000002-intent.json'),'{}');
  if(fault==='lock')fs.writeFileSync(join(f.head,'writer.lock'),'old or reused PID is not release authority');
  assert.throws(f.read,/rolled back|unresolved/);assert.throws(()=>f.claim(bytes('retry','source',32)),/rolled back|unresolved/);
 }
});
test('object count and mismatched execution refuse before additional writes',t=>{
 const f=fixture(t);f.claim({...bytes('all-objects','metadata',1024**3),objects:65536});
 const before=f.read();assert.throws(()=>f.claim(bytes('one-more','source',1)),/object limit/);
 assert.deepEqual(f.read(),before);
 assert.throws(()=>readQuotaJournal(f.journal,f.head,{stateId:'other'}),/execution binding/);
});
test('real SIGKILL between durable intent and claim leaves its reservation fenced',t=>{
 const f=fixture(t),module=new URL('../../scripts/native-controls/quota-journal.mjs',import.meta.url).href;
 const script=`import fs from 'node:fs';import {reserveQuota} from ${JSON.stringify(module)};
  const original=fs.fsyncSync;fs.fsyncSync=function(fd){original(fd);if(fs.existsSync(${JSON.stringify(join(f.head,'00000001-intent.json'))}))process.kill(process.pid,'SIGKILL');};
  reserveQuota(${JSON.stringify(f.journal)},${JSON.stringify(f.head)},${JSON.stringify(binding)},${JSON.stringify(bytes('source','source',4096))});`;
 const result=spawnSync(process.execPath,['--input-type=module','-e',script],{stdio:'pipe'});
 assert.equal(result.signal,'SIGKILL',result.stderr.toString());
 assert(fs.existsSync(join(f.head,'00000001-intent.json')));
 assert.throws(f.read,/unresolved/);assert.throws(()=>f.claim(bytes('next','source',4096)),/unresolved/);
});
