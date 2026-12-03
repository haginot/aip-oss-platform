import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {commitReservation,readCapacityLedger,validateReservations} from '../../scripts/enterprise/capacity-ledger.mjs';
import {hash} from '../../scripts/enterprise/evidence.mjs';
import {encode} from '../../scripts/enterprise/product-transaction.mjs';

async function fixture(t,bytes=1024**2){
 const root=fs.mkdtempSync(join(tmpdir(),'retirement-proof-'));
 const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'}),closed=once(child,'close');
 t.after(async()=>{
  if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await closed;}
  const absent=pid=>{try{process.kill(pid,0);return false;}catch(e){if(e.code==='ESRCH')return true;if(e.code==='EPERM')return false;throw e;}};
  let quiescent=false;
  for(let n=0;n<250;n++){if(absent(child.pid)&&absent(-child.pid)){quiescent=true;break;}await delay(20);}
  assert(quiescent,'fixture retained; process or group cleanup unconfirmed: '+root);
  fs.rmSync(root,{recursive:true,force:true});
 });
 await once(child,'spawn');
 const start=execFileSync('/bin/ps',['-p',String(child.pid),'-o','lstart='],{encoding:'utf8'}).trim();assert(start);
 child.kill('SIGTERM');await closed;
 const payload=Buffer.from('isolated retained fixture bytes, not authority\n');fs.writeFileSync(join(root,'preserved'),payload);
 const proof={purpose:'DETACHED_RESERVATION_READBACK',reservationId:'export-fixture',processes:[{pid:child.pid,group:child.pid,start}],
  files:[{path:'preserved',bytes:payload.length,sha256:hash(payload)}]};
 const raw=encode(proof);fs.writeFileSync(join(root,'proof.json'),raw);
 await commitReservation(root,0,{kind:'reserve',nonce:'fixture-reserve-export',reservation:{id:'export-fixture',bytes,status:'LIVE',role:'export'}});
 const op={kind:'retire',nonce:'fixture-retire-export',id:'export-fixture',proofPath:'proof.json',proofSha256:hash(raw)};
 return {root,raw,payload,op};
}
test('retired reservation requires readable exact proof on every read and replay',async t=>{
 for(const missing of [true,false]){
 const f=await fixture(t);await commitReservation(f.root,1,f.op);
 assert.equal(readCapacityLedger(f.root).value.reservations[0].status,'RETIRED');
 assert.equal((await commitReservation(f.root,1,f.op)).replayed,true);
 const before=fs.readFileSync(join(f.root,'ledger.json'));
 if(missing)fs.renameSync(join(f.root,'proof.json'),join(f.root,'saved-proof.json'));
 else fs.writeFileSync(join(f.root,'preserved'),'changed');
 assert.throws(()=>readCapacityLedger(f.root));
 if(missing)await assert.rejects(()=>commitReservation(f.root,1,f.op),/ENOENT/);
 else await assert.rejects(()=>commitReservation(f.root,2,{kind:'stage',nonce:'fixture-next-stage',stage:'DETACHED_HANDOFF'}));
 assert.deepEqual(fs.readFileSync(join(f.root,'ledger.json')),before);
 // A rejected writer retains its fence; this test does not clear it to retry.
 assert(fs.existsSync(join(f.root,'evidence/enterprise/gate.lock')));
 }
});
test('retiring an export preserves its charge while readback payload remains',async t=>{
 const f=await fixture(t,80*1024**2);await commitReservation(f.root,1,f.op);
 assert.deepEqual(fs.readFileSync(join(f.root,'preserved')),f.payload);
 const {value}=readCapacityLedger(f.root);
 assert.equal(validateReservations(value).reserved,80*1024**2,'readback did not remove or reclassify the retained export');
 const before=fs.readFileSync(join(f.root,'ledger.json'));
 await assert.rejects(()=>commitReservation(f.root,2,{kind:'reserve',nonce:'fixture-reuse-export',
  reservation:{id:'another-export',role:'export',status:'LIVE',bytes:1}}),/aggregate export/);
 assert.deepEqual(fs.readFileSync(join(f.root,'ledger.json')),before);
});
test('retirement refuses payload metadata exceeding its reservation before reading payload',async t=>{
 const f=await fixture(t),proof=JSON.parse(f.raw);
 proof.files[0].bytes=1024**2+1;
 const raw=encode(proof);fs.writeFileSync(join(f.root,'proof.json'),raw);
 const before=fs.readFileSync(join(f.root,'ledger.json'));
 let payloadOpens=0;const openSync=fs.openSync;
 t.mock.method(fs,'openSync',function(path,...args){if(path===join(f.root,'preserved'))payloadOpens++;return openSync.call(this,path,...args);});
 await assert.rejects(()=>commitReservation(f.root,1,{...f.op,proofSha256:hash(raw)}),/retirement readback exceeds reservation/);
 assert.equal(payloadOpens,0,'over-budget manifest must refuse before reading payload');
 assert.deepEqual(fs.readFileSync(join(f.root,'ledger.json')),before);
});
test('retirement validates every entry and proof allocation before opening any payload',async t=>{
 for(const kind of ['total','proof','duplicate','proof-self-reference','negative','fraction','overflow']){
  const f=await fixture(t),proof=JSON.parse(f.raw),before=fs.readFileSync(join(f.root,'ledger.json'));
  if(kind==='total')proof.files.push({path:'not-opened',bytes:1024**2,sha256:'a'.repeat(64)});
  if(kind==='proof')proof.files[0].bytes=1024**2;
  if(kind==='duplicate')proof.files.push({...proof.files[0]});
  if(kind==='proof-self-reference')proof.files.push({path:'proof.json',bytes:0,sha256:'a'.repeat(64)});
  if(kind==='negative')proof.files[0].bytes=-1;
  if(kind==='fraction')proof.files[0].bytes=0.5;
  if(kind==='overflow')proof.files[0].bytes=Number.MAX_SAFE_INTEGER;
  const raw=encode(proof);fs.writeFileSync(join(f.root,'proof.json'),raw);
  let payloadOpens=0;const openSync=fs.openSync;
  const mock=t.mock.method(fs,'openSync',function(path,...args){if(path===join(f.root,'preserved'))payloadOpens++;return openSync.call(this,path,...args);});
  try{
   await assert.rejects(()=>commitReservation(f.root,1,{...f.op,proofSha256:hash(raw)}),/retirement readback/);
   assert.equal(payloadOpens,0,kind+' must refuse before any payload open');
   assert.deepEqual(fs.readFileSync(join(f.root,'ledger.json')),before);
  }finally{mock.mock.restore();}
 }
});
test('retirement refuses hardlinked retained payloads',async t=>{
 const f=await fixture(t),before=fs.readFileSync(join(f.root,'ledger.json'));
 fs.linkSync(join(f.root,'preserved'),join(f.root,'payload-alias'));
 await assert.rejects(()=>commitReservation(f.root,1,f.op),/independent regular file/);
 assert.deepEqual(fs.readFileSync(join(f.root,'ledger.json')),before);
});
test('retirement proof must itself fit its bound and be an independent file',async t=>{
 for(const alias of [false,true]){
  const f=await fixture(t),before=fs.readFileSync(join(f.root,'ledger.json'));
  if(alias)fs.linkSync(join(f.root,'proof.json'),join(f.root,'proof-alias'));
  else fs.appendFileSync(join(f.root,'proof.json'),Buffer.alloc(1024**2));
  await assert.rejects(()=>commitReservation(f.root,1,f.op),alias?/independent regular file/:/exceeds reservation/);
  assert.deepEqual(fs.readFileSync(join(f.root,'ledger.json')),before);
 }
});
test('live producer or altered proof refuses retirement without changing the ledger',async t=>{
 for(const liveProducer of [false,true]){
 const f=await fixture(t),before=fs.readFileSync(join(f.root,'ledger.json'));
 if(liveProducer){
  const live=JSON.parse(f.raw);live.processes[0].pid=process.pid;
  const raw=encode(live);fs.writeFileSync(join(f.root,'proof.json'),raw);
  await assert.rejects(()=>commitReservation(f.root,1,{...f.op,proofSha256:hash(raw)}),/alive or reused/);
 }else{
  fs.appendFileSync(join(f.root,'proof.json'),' ');
  await assert.rejects(()=>commitReservation(f.root,1,f.op),/retirement bytes changed/);
 }
 assert.deepEqual(fs.readFileSync(join(f.root,'ledger.json')),before);
 }
});
