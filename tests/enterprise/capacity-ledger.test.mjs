import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {emptyLedger,nextReservation,validateReservations,commitReservation,readCapacityLedger,remainingWorkload} from '../../scripts/enterprise/capacity-ledger.mjs';
import {hash,snapshot} from '../../scripts/enterprise/evidence.mjs';
import {productTransaction,encode} from '../../scripts/enterprise/product-transaction.mjs';
const op=(id,bytes,parent)=>({kind:'reserve',nonce:'fixture-nonce-'+id,reservation:{id,bytes,parent,role:parent?'test':'export',status:'LIVE'}});
test('full 4096-operation history refuses a new operation but preserves exact acknowledgement replay',()=>{
 // Build exact logical history in memory: persisting all historical full-ledger
 // objects would itself exceed this engineering fixture's storage reservation.
 // Public nextReservation validates every digest and replays the entire chain.
 const ledger=emptyLedger();
 for(let i=0;i<4095;i++){
  const operation=JSON.parse(JSON.stringify(op('limit-'+i,1))),previousSha256=hash(encode(ledger));
  ledger.generation++;ledger.reservations.push(operation.reservation);
  ledger.operations.push({nonce:operation.nonce,digest:hash(encode(operation)),generation:ledger.generation,previousSha256,operation});
 }
 const last=op('limit-4095',1),full=nextReservation(ledger,4095,last),before=encode(full);
 assert.equal(full.generation,4096);assert.equal(full.operations.length,4096);
 assert.throws(()=>nextReservation(full,4096,op('overflow',1)),/operation history limit/);
 assert.deepEqual(encode(full),before,'rejection must preserve the full history');
 assert.equal(nextReservation(full,0,last),full,'exact lost acknowledgement remains replayable at the limit');
});
test('invalid reservation requests refuse before creating a writer or altering stored bytes',async t=>{
 for(const fault of ['generation','nonce','stage','capacity','encoded-size'])await t.test(fault,async t=>{
  const root=fs.mkdtempSync(join(tmpdir(),'ledger-preflight-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  await commitReservation(root,0,op('first',1024));
  const before=snapshot(root,fs.readdirSync(root)),first=op('first',2048);
  const request=fault==='nonce'?first:fault==='stage'?{kind:'stage',nonce:'fixture-invalid-stage',stage:'REGULAR'}:
   op('next',fault==='capacity'?81*1024**2:1024);
  if(fault==='encoded-size')request.padding='x'.repeat(16*1024**2);
  await assert.rejects(()=>commitReservation(root,fault==='generation'?0:1,request));
  assert.deepEqual(snapshot(root,fs.readdirSync(root)),before,'invalid preflight must be no-write');
  assert(!fs.existsSync(join(root,'evidence/enterprise/gate.lock')));
  assert.equal((await commitReservation(root,1,op('valid',1024))).generation,2);
 });
});
test('parent reservations count once, enforce stages and reject oversubscription and nonce reuse',()=>{
 let l=nextReservation(emptyLedger(),0,op('export',80*1024**2));
 l=nextReservation(l,1,op('image',72*1024**2,'export'));
 assert.equal(validateReservations(l).reserved,80*1024**2);
 assert.equal(nextReservation(l,0,op('image',72*1024**2,'export')),l,'lost acknowledgement must not allocate twice');
 assert.throws(()=>nextReservation(l,2,op('spool',9*1024**2,'export')),/oversubscribed/);
 assert.throws(()=>nextReservation(l,2,op('image',1,'export')),/nonce reused/);
 assert.throws(()=>nextReservation(l,1,op('other',1)),/generation/);
 assert.throws(()=>nextReservation(l,2,{kind:'retire',nonce:'fixture-retire-export',id:'export',proofSha256:'a'.repeat(64)}),/suballocations/);
 const engineering={id:'eng',bytes:768*1024**2,status:'LIVE',role:'engineering',domain:{path:'/fixture',device:99,inode:1}};
 const live=nextReservation(emptyLedger(),0,{kind:'reserve',nonce:'fixture-engineering',reservation:engineering});
 assert.throws(()=>nextReservation(live,1,{kind:'stage',nonce:'fixture-stage-change',stage:'DETACHED_HANDOFF'}),/not retired/);
});
test('parallel ledger writers cannot both reserve the same generation',async t=>{
 const root=fs.mkdtempSync(join(tmpdir(),'ledger-parallel-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const results=await Promise.allSettled([commitReservation(root,0,op('parallel-a',1024)),commitReservation(root,0,op('parallel-b',1024))]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 const value=JSON.parse(fs.readFileSync(join(root,'ledger.json')));validateReservations(value);assert.equal(value.generation,1);
 if(fs.existsSync(join(root,'evidence/enterprise/gate.lock')))assert.throws(()=>readCapacityLedger(root),/writer unresolved/);
 else assert.equal(readCapacityLedger(root).value.generation,1);
});
test('real caller SIGKILL after ledger publication retains one reservation and recovers its exact acknowledgement',async t=>{
 const root=fs.mkdtempSync(join(tmpdir(),'ledger-killed-'));
 const ledgerModule=new URL('../../scripts/enterprise/capacity-ledger.mjs',import.meta.url).href;
 const storeModule=new URL('../../scripts/enterprise/product-transaction.mjs',import.meta.url).href;
 const operation=op('killed',1024);
 const code=`import {emptyLedger,nextReservation} from ${JSON.stringify(ledgerModule)};
 import {productTransaction,encode} from ${JSON.stringify(storeModule)};
 const root=${JSON.stringify(root)},op=${JSON.stringify(operation)};
 await productTransaction(root,{purpose:'EXTERNAL_CAPACITY_LEDGER',root},async lease=>{
 await lease.replace('ledger.json',null,encode(nextReservation(emptyLedger(),0,op)));
 process.kill(process.pid,'SIGKILL');});`;
 const child=spawn(process.execPath,['--input-type=module','-e',code],{detached:true,stdio:['ignore','ignore','pipe']});
 let stderr='';child.stderr.on('data',b=>stderr+=b);
 const closed=once(child,'close');
 const absent=()=>{try{process.kill(-child.pid,0);return false;}catch(e){if(e.code==='ESRCH')return true;throw e;}};
 t.after(async()=>{
  if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await closed;}
  for(let n=0;n<250&&!absent();n++)await delay(20);
  assert(absent(),'retain fixture while producer group remains: '+root);
  fs.rmSync(root,{recursive:true,force:true});
 });
 const [status,signal]=await closed;assert.equal(status,null,stderr);assert.equal(signal,'SIGKILL',stderr);
 for(let n=0;n<250&&!absent();n++)await delay(20);assert(absent());
 const before=fs.readFileSync(join(root,'ledger.json'));
 assert.throws(()=>readCapacityLedger(root),/writer unresolved/);
 const result=await commitReservation(root,0,operation);assert(result.replayed);assert.equal(result.generation,1);
 assert.deepEqual(fs.readFileSync(join(root,'ledger.json')),before);
 assert.equal(readCapacityLedger(root).value.reservations.length,1);
});
test('actual external ledger stores one operation and replays lost acknowledgements without double admission',async t=>{
 const root=fs.mkdtempSync(join(tmpdir(),'capacity-ledger-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const operation=op('export',80*1024**2);
 assert.equal((await commitReservation(root,0,operation)).generation,1);
 assert.equal((await commitReservation(root,0,operation)).replayed,true);
 const {value}=readCapacityLedger(root);assert.equal(value.operations.length,1);assert.equal(value.reservations.length,1);
 const before=fs.readFileSync(join(root,'ledger.json'));
 await assert.rejects(()=>commitReservation(root,1,{kind:'reserve',nonce:'fixture-not-mounted',reservation:{id:'x',role:'engineering',status:'LIVE',bytes:1,domain:{path:root,device:fs.statSync(root).dev,inode:fs.statSync(root).ino}}}),/mounted/);
 assert.deepEqual(fs.readFileSync(join(root,'ledger.json')),before);
});
test('lost acknowledgement revalidates every currently live physical domain',async t=>{
 for(const fault of ['missing','replaced','alias','not-mounted'])await t.test(fault,async t=>{
  const root=fs.mkdtempSync(join(tmpdir(),'ledger-domain-replay-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const domain=join(root,'domain');fs.mkdirSync(domain);
  const st=fs.statSync(domain);
  const reservation={kind:'reserve',nonce:'fixture-domain-reserve',reservation:{id:'domain',role:'engineering',
   status:'LIVE',bytes:768*1024**2,domain:{path:domain,device:st.dev,inode:st.ino}}};
  const first=nextReservation(emptyLedger(),0,op('export',1024));
  const second=nextReservation(first,1,reservation);
  // Seed an isolated historical observation, not a claim that this ordinary
  // directory was ever an admitted hard-cap mount. Exercise real CAS history
  // and filesystem observations without changing the host's actual mounts.
  await productTransaction(root,{purpose:'EXTERNAL_CAPACITY_LEDGER',root},async lease=>{
   await lease.replace('ledger.json',null,encode(first));
   await lease.replace('ledger.json',encode(first),encode(second));
  });
  if(fault==='missing')fs.rmdirSync(domain);
  if(fault==='replaced'){fs.renameSync(domain,join(root,'original'));fs.mkdirSync(domain);}
  if(fault==='alias'){fs.renameSync(domain,join(root,'original'));fs.symlinkSync(join(root,'original'),domain);}
  const before=fs.readFileSync(join(root,'ledger.json'));
  assert.throws(()=>readCapacityLedger(root));
  // Replay an earlier export operation too: it must validate the entire current
  // live set, not merely the reservation addressed by the repeated request.
  await assert.rejects(()=>commitReservation(root,0,op('export',1024)),
   fault==='missing'?/ENOENT/:fault==='replaced'?/mount root replaced/:fault==='alias'?/domain alias/:/not a mounted/);
  assert.deepEqual(fs.readFileSync(join(root,'ledger.json')),before);
 });
});
test('whole-run workload counts failed/repeated occurrences and reserves every remaining independent review',()=>{
 const plan={budget:{proposedMaxSteps:236},batches:[{id:'B00',stage:'build',reviewStage:'review'},{id:'B01',stage:'build',reviewStage:'review'}]};
 const limits={gatesPerOccurrence:2,receiptsPerGate:3};
 const full=remainingWorkload(plan,[],{},limits);assert.equal(full.remainingRecords,236*6);
 const records=[{type:'step_start',iteration:1},{type:'step_start',iteration:2},{type:'step_complete',status:'failed'}];
 assert.equal(remainingWorkload(plan,records,{},limits).remainingRecords,235*6);
 assert.throws(()=>remainingWorkload(plan,Array.from({length:230},(_,iteration)=>({type:'step_start',iteration})),{},limits),/cannot fit/);
 assert.throws(()=>remainingWorkload(plan,[records[0],records[0]],{},limits),/ambiguous/);
});
test('ledger reconstructs exact operations and refuses erased or rewritten history',()=>{
 const value=nextReservation(emptyLedger(),0,op('export',80*1024**2));
 for(const change of [v=>v.operations=[],v=>v.reservations[0].bytes--,
  v=>v.operations[0].previousSha256='0'.repeat(64),v=>v.operations[0].operation.reservation.bytes--]){
  const v=structuredClone(value);change(v);assert.throws(()=>validateReservations(v));
 }
});
test('remaining receipt forecast includes the currently running occurrence',()=>{
 const plan={budget:{proposedMaxSteps:236},batches:[{id:'B00',stage:'build',reviewStage:'review'}]};
 const limits={gatesPerOccurrence:2,receiptsPerGate:3};
 assert.equal(remainingWorkload(plan,[{type:'step_start',iteration:1}],{},limits).remainingRecords,236*6);
 assert.throws(()=>remainingWorkload(plan,[],{},{gatesPerOccurrence:Number.MAX_SAFE_INTEGER,receiptsPerGate:2}),/safe/);
});
test('persisted ledger refuses rollback, deletion and missing journal without reserving again',async t=>{
 for(const fault of ['rollback','deleted','journal-deleted','journal-changed','hardlink','oversized','object-deleted','object-changed','orphan-object','orphan-history'])await t.test(fault,async t=>{
  const root=fs.mkdtempSync(join(tmpdir(),'ledger-history-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  await commitReservation(root,0,op('first',1024));
  const file=join(root,'ledger.json'),old=fs.readFileSync(file);
  await commitReservation(root,1,op('second',1024));
  const journals=join(root,'evidence/enterprise/product-writes');
  const objects=join(root,'evidence/enterprise/product-objects');
  if(fault==='rollback')fs.writeFileSync(file,old);
  if(fault==='deleted')fs.unlinkSync(file);
  if(fault==='journal-deleted')fs.unlinkSync(join(journals,fs.readdirSync(journals)[0]));
  if(fault==='journal-changed')fs.appendFileSync(join(journals,fs.readdirSync(journals)[0]),' ');
  if(fault==='hardlink')fs.linkSync(file,join(root,'alias'));
  if(fault==='oversized')fs.truncateSync(file,16*1024**2+1);
  if(fault==='object-deleted')fs.unlinkSync(join(objects,fs.readdirSync(objects)[0]));
  if(fault==='object-changed')fs.appendFileSync(join(objects,fs.readdirSync(objects)[0]),' ');
  if(fault==='orphan-object')fs.writeFileSync(join(objects,hash('orphan')),'orphan');
  if(fault==='orphan-history'){fs.unlinkSync(file);for(const name of fs.readdirSync(journals))fs.unlinkSync(join(journals,name));}
  const before=fs.existsSync(file)?fs.readFileSync(file):null;
  const journalBefore=fs.readdirSync(journals).map(n=>[n,hash(fs.readFileSync(join(journals,n)))]);
  assert.throws(()=>readCapacityLedger(root));
  await assert.rejects(()=>commitReservation(root,fault==='deleted'?0:fault==='rollback'?1:2,op('third',1024)));
  assert.deepEqual(fs.existsSync(file)?fs.readFileSync(file):null,before);
  assert.deepEqual(fs.readdirSync(journals).map(n=>[n,hash(fs.readFileSync(join(journals,n)))]),journalBefore);
  assert(!fs.existsSync(join(root,'evidence/enterprise/gate.lock')),'bad preflight must not begin a new writer');
 });
});
