// External operator ledger. Never placed in a project's central state. Readers
// perform no writes; the sole writer uses the same kernel-held transaction fence.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {gunzipSync} from 'node:zlib';
import {productTransaction,encode,present} from './product-transaction.mjs';
import {hash,confined} from './evidence.mjs';
import {readRetainedFile} from './retained-file.mjs';
import {capacityPolicyVersion,capacityPolicyDigest} from './capacity-policy.mjs';
import {assertCapacityHead,capacityHeadPath,hasCapacityHead,commitWithHeadAt} from './capacity-head.mjs';
const GiB=1024**3,MiB=1024**2;
const operationLimit=4096;
const integer=(n,label)=>assert(Number.isSafeInteger(n)&&n>=0,label);
export const stages=['ENGINEERING','DETACHED_HANDOFF','REGULAR'];
function validateReservationShape(ledger){
 assert([1,2].includes(ledger.schemaVersion),'unknown ledger schema');
 const policy=capacityPolicyVersion(ledger.schemaVersion);
 if(ledger.schemaVersion===2)assert.equal(ledger.policySha256,capacityPolicyDigest(2),'capacity policy changed');
 assert.equal(ledger.purpose,'FRESH_CAPACITY_RESERVATIONS');
 assert(stages.includes(ledger.stage),'unknown reservation stage');integer(ledger.generation,'generation');
 const ids=new Set(),physical=new Set(),all=ledger.reservations;
 for(const r of all){
  assert(typeof r.id==='string'&&r.id&&!ids.has(r.id),'duplicate reservation');ids.add(r.id);
  integer(r.bytes,'reservation bytes');assert(r.bytes>0,'empty reservation');
  assert(['LIVE','RETIRED'].includes(r.status),'reservation status');
  if(r.status==='RETIRED')assert(r.retirementSha256,'retirement proof missing');
 }
 let reserved=0,exported=0;
 const live=all.filter(r=>r.status==='LIVE');
 for(const r of live){
  if(r.parent){
   const parent=live.find(p=>p.id===r.parent);assert(parent&&!parent.parent,'missing or nested parent');
   // A completed producer does not prove its retained bytes disappeared. Keep
   // completed suballocations charged until the enclosing domain itself retires.
   assert(all.filter(c=>c.parent===parent.id).reduce((n,c)=>n+c.bytes,0)<=parent.bytes,'oversubscribed parent reservation');
   assert(r.role==='export'||r.role==='test'||r.role==='scratch','invalid suballocation');
  }else{
   assert(['engineering','hot','export'].includes(r.role),'unknown physical role');
   if(r.role!=='export'){
    assert(r.domain&&typeof r.domain.path==='string','physical domain required');
    assert(!physical.has(r.domain.device),'duplicate physical device');physical.add(r.domain.device);
   }
   const cap={engineering:policy.engineeringLimit,hot:8*GiB,export:ledger.stage==='ENGINEERING'?policy.engineeringExportLimit:policy.exportLimit}[r.role];
   assert(r.bytes<=cap,'role reservation exceeds policy');reserved+=r.bytes;
   if(r.role==='export')exported+=r.bytes;
  }
 }
 // Retirement proves producer quiescence and readback, not cold classification
 // or deletion of external exports. Their full reservation remains charged.
 // No operation currently authenticates a transfer out of that active set.
 const retained=all.filter(r=>r.status==='RETIRED'&&!r.parent&&r.role==='export');
 for(const r of retained){reserved+=r.bytes;exported+=r.bytes;}
 assert(live.filter(r=>r.role==='engineering').length<=1&&live.filter(r=>r.role==='hot').length<=1,'duplicate live role');
 if(ledger.stage==='ENGINEERING')assert(!live.some(r=>r.role==='hot'),'regular domain overlaps engineering');
 else assert(!live.some(r=>r.role==='engineering'),'engineering has not retired');
 if(ledger.stage==='DETACHED_HANDOFF')assert(!live.some(r=>r.role==='hot'),'hot domain before regular stage');
 // Retired exports remain charged to active storage, independently of the
 // current run's export ceiling. Schema 1 retains its original strict rule.
 assert(live.filter(r=>r.role==='export'&&!r.parent).reduce((n,r)=>n+r.bytes,0)<=
  (ledger.stage==='ENGINEERING'?policy.engineeringExportLimit:policy.exportLimit),'aggregate export reservations exceed policy');
 if(ledger.schemaVersion===1)assert(exported<=(ledger.stage==='ENGINEERING'?80:128)*MiB,'aggregate export reservations exceed policy');
 assert(reserved<=20*GiB,'reservations exceed aggregate limit');
 return {reserved,live,retained};
}
export function validateReservations(ledger){
 const result=validateReservationShape(ledger);
 assert(Array.isArray(ledger.operations)&&ledger.operations.length<=operationLimit,'bounded operation history required');
 assert.equal(ledger.operations.length,ledger.generation,'operation history length');
 let replay=emptyLedger();
 for(const entry of ledger.operations){
  assert(entry.operation,'exact operation bytes required');
  replay=reduceReservation(replay,replay.generation,entry.operation);
  assert.deepEqual(replay.operations.at(-1),entry,'operation chain changed');
 }
 assert.deepEqual(replay,ledger,'ledger differs from exact operation replay');
 return result;
}
export function emptyLedger(stage='ENGINEERING'){
 assert.equal(stage,'ENGINEERING','ledger must begin at engineering');
 const value={schemaVersion:1,purpose:'FRESH_CAPACITY_RESERVATIONS',stage,generation:0,reservations:[],operations:[]};
 validateReservationShape(value);return value;
}
// Pure reducer is separately testable. Production commit additionally observes
// actual mounts and retirement artifacts while holding exclusive ownership.
export function nextReservation(ledger,expectedGeneration,op){
 validateReservations(ledger);return reduceReservation(ledger,expectedGeneration,op);
}
function reduceReservation(ledger,expectedGeneration,op){
 assert.match(op.nonce,/^[a-zA-Z0-9-]{16,100}$/,'operation nonce');
 const digest=hash(encode(op)),prior=ledger.operations.find(o=>o.nonce===op.nonce);
 if(prior){assert.equal(prior.digest,digest,'nonce reused for different operation');return ledger;}
 assert.equal(ledger.generation,expectedGeneration,'ledger generation conflict');
 assert(ledger.operations.length<operationLimit,'capacity operation history limit reached');
 const next=structuredClone(ledger);
 if(op.kind==='policy'){
  assert.equal(next.schemaVersion,1,'policy migration is one way');assert.equal(op.version,2,'unknown policy migration');
  assert(!next.reservations.some(r=>r.status==='LIVE'&&r.role==='engineering'),'previous engineering domain must retire before policy migration');
  next.schemaVersion=2;next.policySha256=capacityPolicyDigest(2);
 }else if(op.kind==='reserve'){
  assert(!next.reservations.some(r=>r.id===op.reservation.id),'reservation ID already used');
  assert.equal(op.reservation.status,'LIVE');next.reservations.push(op.reservation);
 }else if(op.kind==='retire'){
  const r=next.reservations.find(r=>r.id===op.id);assert(r&&r.status==='LIVE','no live reservation');
  assert(!next.reservations.some(c=>c.parent===r.id&&c.status==='LIVE'),'live suballocations remain');
  assert.match(op.proofSha256,/^[a-f0-9]{64}$/,'retirement proof hash');
  r.status='RETIRED';r.retirementSha256=op.proofSha256;
 }else if(op.kind==='stage'){
  assert.equal(stages.indexOf(op.stage),stages.indexOf(next.stage)+1,'stage must advance once');next.stage=op.stage;
 }else throw Error('unknown ledger operation');
 next.generation++;next.operations.push({nonce:op.nonce,digest,generation:next.generation,previousSha256:hash(encode(ledger)),operation:structuredClone(op)});
 validateReservationShape(next);return next;
}
function observeDomain(r){
 if(r.parent||r.role==='export')return;
 const p=fs.realpathSync(r.domain.path),st=fs.statSync(p),v=fs.statfsSync(p);
 assert.equal(p,r.domain.path,'domain alias');assert.equal(st.dev,r.domain.device,'domain device changed');
 assert.equal(st.ino,r.domain.inode,'mount root replaced');
 assert.notEqual(st.dev,fs.statSync(join(p,'..')).dev,'domain is not a mounted hard-cap filesystem');
 assert(v.blocks*v.bsize<=r.bytes,'mounted domain exceeds reservation');
}
function groupAbsent(group){try{process.kill(-group,0);return false;}catch(e){if(e.code==='ESRCH')return true;throw e;}}
function retirement(root,ledger,op){
 const r=ledger.reservations.find(r=>r.id===op.id);
 const raw=readRetainedFile(confined(root,op.proofPath),{maxBytes:Math.min(r.bytes,MiB),exact:false,label:'retirement proof'});
 assert.equal(hash(raw),op.proofSha256,'retirement bytes changed');
 const proof=JSON.parse(raw);
 assert.equal(proof.purpose,'DETACHED_RESERVATION_READBACK');assert.equal(proof.reservationId,r.id);
 assert(Array.isArray(proof.processes)&&proof.processes.length>0,'recorded producer identities required');
 for(const p of proof.processes){
  assert(Number.isSafeInteger(p.pid)&&p.pid>1&&Number.isSafeInteger(p.group)&&p.group>1&&p.start,'producer identity');
  try{process.kill(p.pid,0);assert.fail('producer PID alive or reused');}catch(e){if(e.code!=='ESRCH')throw e;}
  assert(groupAbsent(p.group),'producer group still alive or reused');
 }
 if(r.domain){
  assert.deepEqual(proof.domain,r.domain,'retirement domain identity');
  assert(!present(r.domain.path)||fs.statSync(r.domain.path).dev!==r.domain.device,'domain still mounted');
 }
 assert(Array.isArray(proof.files)&&proof.files.length>0,'export readback absent');
 let bytes=raw.length;const paths=new Set([confined(root,op.proofPath)]);
 // Preflight the complete manifest before opening any payload; a bad late
 // entry must not trigger an unbounded earlier read.
 for(const e of proof.files){
  integer(e.bytes,'retirement readback length');assert.match(e.sha256,/^[a-f0-9]{64}$/,'retirement readback hash');
  const path=confined(root,e.path);assert(!paths.has(path),'duplicate retirement readback');paths.add(path);
  bytes+=e.bytes;integer(bytes,'retirement readback total');assert(bytes<=r.bytes,'retirement readback exceeds reservation');
 }
 for(const e of proof.files){const b=readRetainedFile(confined(root,e.path),{maxBytes:e.bytes,label:'retirement payload'});assert.equal(hash(b),e.sha256,'export readback changed');}
 // This checks supplied producer identities. Eligibility/complete producer and
 // reference closure must be independently reviewed before the operator retires.
}
function verifyRetirements(root,ledger){
 for(const entry of ledger.operations)if(entry.operation.kind==='retire')retirement(root,ledger,entry.operation);
}
// The mutable projection is not its own freshness authority. Match every
// operation to the durable CAS records and objects before admitting capacity.
// Unknown/partial history remains fenced; this reader never repairs it.
function storedLedger(root){
 const file=confined(root,'ledger.json'),journal=confined(root,'evidence/enterprise/product-writes'),objects=confined(root,'evidence/enterprise/product-objects');
 const names=present(journal)?fs.readdirSync(journal):[],objectNames=present(objects)?fs.readdirSync(objects):[];
 if(!present(file)){
  assert(!names.length&&!objectNames.length,'capacity ledger projection missing with retained history');
  return {raw:null,value:emptyLedger()};
 }
 const raw=readRetainedFile(file,{maxBytes:16*MiB,exact:false,label:'capacity ledger'}),value=JSON.parse(raw);
 validateReservations(value);
 assert.deepEqual(raw,encode(value),'noncanonical capacity ledger');
 assert(value.generation>0,'existing empty capacity ledger is not a fresh store');
 assert.equal(names.length,value.generation,'capacity ledger journal count differs');
 const expected=new Map(),requiredObjects=new Map();
 for(const [i,entry] of value.operations.entries()){
  const before=i===0?null:entry.previousSha256,after=value.operations[i+1]?.previousSha256??hash(raw);
  expected.set(before,after);
 }
 for(const name of names){
  assert(/^[a-f0-9]{64}\.json$/.test(name),'unknown capacity journal file');
  const bytes=readRetainedFile(confined(root,'evidence/enterprise/product-writes/'+name),{maxBytes:64*1024,exact:false,label:'capacity journal'});
  assert.equal(hash(bytes),name.slice(0,-5),'capacity journal changed');
  const record=JSON.parse(bytes);
  const compressed=Object.hasOwn(record,'objects');
  assert.deepEqual(Object.keys(record).sort(),compressed?['after','before','binding','objects','path']:['after','before','binding','path']);
  assert.equal(record.path,'ledger.json','foreign capacity journal');
  assert.deepEqual(record.binding,{purpose:'EXTERNAL_CAPACITY_LEDGER',root:fs.realpathSync(root)},'capacity journal authority differs');
  assert(expected.has(record.before)&&expected.get(record.before)===record.after,'capacity ledger history differs');
  expected.delete(record.before);
  const hashes=[record.before,record.after].filter(v=>v!==null);
  const refs=compressed?record.objects:hashes.map(rawSha256=>({path:rawSha256,codec:'raw',rawSha256}));
  assert(Array.isArray(refs)&&refs.length===hashes.length,'capacity object references differ');
  for(const [i,ref] of refs.entries()){
   assert.equal(ref.rawSha256,hashes[i],'capacity object raw identity differs');
   if(compressed){
    assert.deepEqual(Object.keys(ref).sort(),['bytes','codec','path','rawBytes','rawSha256','sha256']);
    assert.equal(ref.codec,'gzip','capacity object codec');
    assert.equal(ref.path,ref.rawSha256+'.gz','capacity object path');
    assert.match(ref.sha256,/^[a-f0-9]{64}$/,'capacity stored hash');
    for(const n of [ref.bytes,ref.rawBytes])assert(Number.isSafeInteger(n)&&n>0&&n<=16*MiB,'capacity object exceeds storage bound');
   }
   if(requiredObjects.has(ref.path))assert.deepEqual(requiredObjects.get(ref.path),ref,'conflicting capacity object references');
   else requiredObjects.set(ref.path,ref);
  }
 }
 assert.equal(expected.size,0,'capacity journal missing');
 assert.deepEqual(objectNames.sort(),[...requiredObjects.keys()].sort(),'capacity objects missing or unresolved');
 for(const name of objectNames){
  const ref=requiredObjects.get(name);
  const bytes=readRetainedFile(confined(root,'evidence/enterprise/product-objects/'+name),{maxBytes:16*MiB,exact:ref.codec==='gzip',...(ref.codec==='gzip'?{bytes:ref.bytes}:{}),label:'capacity object'});
  if(ref.codec==='gzip')assert.equal(hash(bytes),ref.sha256,'capacity stored object changed');
  const decoded=ref.codec==='gzip'?gunzipSync(bytes,{maxOutputLength:ref.rawBytes}):bytes;
  if(ref.codec==='gzip')assert.equal(decoded.length,ref.rawBytes,'capacity raw object length changed');
  assert.equal(hash(decoded),ref.rawSha256,'capacity object changed');
 }
 return {raw,value};
}
export function readCapacityLedger(root){
 const {raw,value}=storedLedger(root);assert(raw,'capacity ledger absent');
 if(value.schemaVersion===2||hasCapacityHead(root))assertCapacityHead(root,raw);
 assert(!present(confined(root,'evidence/enterprise/gate.lock')),'reservation writer unresolved');
 verifyRetirements(root,value);
 for(const r of value.reservations.filter(r=>r.status==='LIVE'))observeDomain(r);
 assert.deepEqual(readRetainedFile(confined(root,'ledger.json'),{maxBytes:16*MiB,exact:false,label:'capacity ledger'}),raw,'reservation ledger changed during readback');
 assert(!present(confined(root,'evidence/enterprise/gate.lock')),'reservation writer unresolved');
 return {value,sha256:hash(raw)};
}
export async function commitReservation(root,expectedGeneration,op){
 root=fs.realpathSync(root);
 // Refuse known corrupt/rolled-back inputs and invalid/oversized proposals
 // without opening a writer. Repeat under the kernel lock so a competing
 // publisher cannot race this preflight. Exact replay still works at the cap.
 const prior=storedLedger(root),preview=nextReservation(prior.value,expectedGeneration,op);
 assert(encode(preview).length<=16*MiB,'capacity ledger exceeds storage bound');
 const commit=()=>productTransaction(root,{purpose:'EXTERNAL_CAPACITY_LEDGER',root},async lease=>{
  const {raw,value:old}=storedLedger(root),next=nextReservation(old,expectedGeneration,op);
  const nextRaw=encode(next);assert(nextRaw.length<=16*MiB,'capacity ledger exceeds storage bound');
  // An old operation nonce is not evidence of current capacity. Replay must
  // validate every live domain as well as all retained retirement proofs.
  verifyRetirements(root,old);
  for(const r of next.reservations.filter(r=>r.status==='LIVE'))observeDomain(r);
  if(next===old)return {generation:old.generation,replayed:true,sha256:hash(encode(old))};
  if(op.kind==='retire')retirement(root,old,op);
  await lease.replaceCompressed('ledger.json',raw,nextRaw);
  assert.deepEqual(storedLedger(root).raw,nextRaw,'capacity ledger changed after publication');
  return {generation:next.generation,replayed:false,sha256:hash(encode(next))};
 });
 return preview.schemaVersion===2||hasCapacityHead(root)?
  commitWithHeadAt(capacityHeadPath(root),root,prior.raw,encode(preview),op,commit):commit();
}
export function remainingWorkload(plan,records,approvals,limits){
 assert.equal(plan.budget.proposedMaxSteps,236,'unreviewed step budget');
 const starts=records.filter(r=>r.type==='step_start');
 assert.equal(new Set(starts.map(r=>r.iteration)).size,starts.length,'ambiguous consumed occurrences');
 const consumed=starts.length,remaining=236-consumed;
 assert(remaining>=4,'handoff reserve exhausted');
 const pending=plan.batches.filter(b=>!Object.hasOwn(approvals,b.id));
 const minimum=pending.reduce((n,b)=>n+(b.stage===b.reviewStage?1:2),0)+4;
 assert(remaining>=minimum,'remaining independent reviews and checkpoint cannot fit');
 integer(limits.gatesPerOccurrence,'gate limit');integer(limits.receiptsPerGate,'receipt limit');
 assert(limits.gatesPerOccurrence>0&&limits.receiptsPerGate>=plan.batches.length,'receipt budget omits closure/release');
 // A start consumes a workflow step, but its writer may still produce records.
 // Conservatively reserve that current occurrence in addition to future steps.
 const remainingRecords=(remaining+(consumed?1:0))*limits.gatesPerOccurrence*limits.receiptsPerGate;
 integer(remainingRecords,'safe remaining receipt budget');
 return {consumed,remaining,minimum,remainingRecords};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [mode,root,generation,file,...extra]=process.argv.slice(2);assert(!extra.length);
 if(mode==='inspect'){assert(root&&!generation&&!file);console.log(JSON.stringify(readCapacityLedger(root),null,2));}
 else if(mode==='apply'){assert(root&&file);console.log(JSON.stringify(await commitReservation(root,Number(generation),JSON.parse(fs.readFileSync(file))),null,2));}
 else throw Error('usage: capacity-ledger.mjs inspect LEDGER_ROOT | apply LEDGER_ROOT GENERATION OPERATION_JSON');
}
