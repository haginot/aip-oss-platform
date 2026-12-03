// Fixed external freshness authority. The local claims AND local head can be
// lost together without granting another byte or provider call. No env override.
// The operator reserves 64 MiB in the capacity ledger before provisioning this
// append-only head. At most 48 MiB of canonical log is writable by this module.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {previewQuota,readQuotaJournal,reserveQuota} from './quota-journal.mjs';
import {inspectHardDomain} from './hard-quota.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const encode=v=>Buffer.from(JSON.stringify(v)+'\n');
export const quotaHeadReservationBytes=64*1024**2;
export const capacityHeadNamespace='/Users/haginota/.local/state/aip-takt-recovery/fresh-capacity-heads-v2';
const maxLog=48*1024**2,maxLine=2048;
function directory(path){
 const s=fs.lstatSync(path);assert(s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync(path)===path,'external quota directory');
 assert(s.uid===process.getuid()&&(s.mode&0o077)===0,'external quota owner/mode');
}
function regular(path,limit){
 const s=fs.lstatSync(path);assert(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size<=limit,'external quota file');
 assert.equal(fs.realpathSync(path),path,'external quota file alias');
 assert(s.uid===process.getuid()&&(s.mode&0o077)===0,'external quota file owner/mode');return fs.readFileSync(path);
}
function sync(path){const fd=fs.openSync(path,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function exclusive(path,raw){const fd=fs.openSync(path,'wx',0o600);try{fs.writeFileSync(fd,raw);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
export function quotaHeadPath(project,capacity){
 assert.equal(fs.realpathSync(capacity.ledgerRoot),capacity.ledgerRoot,'capacity ledger alias');
 return join(capacityHeadNamespace,hash(capacity.ledgerRoot),'evidence/quotas',hash(project));
}
export function verifyQuotaCapacity(capacity,domains){
 assert(capacity&&Number.isSafeInteger(capacity.generation)&&capacity.generation>0,'quota capacity generation');
 assert.equal(fs.realpathSync(capacity.ledgerRoot),capacity.ledgerRoot,'quota capacity ledger alias');
 directory(capacityHeadNamespace);
 const base=join(capacityHeadNamespace,hash(capacity.ledgerRoot));directory(base);
 const raw=regular(join(capacity.ledgerRoot,'ledger.json'),16*1024**2),ledger=JSON.parse(raw);
 assert.equal(hash(raw),capacity.ledgerSha256,'quota capacity ledger changed');
 assert.equal(ledger.generation,capacity.generation);assert.equal(ledger.stage,'REGULAR');assert.equal(ledger.schemaVersion,2);
 const names=fs.readdirSync(base).filter(n=>n!=='evidence').sort();
 assert.equal(names.length,capacity.generation*2,'capacity external history differs');
 let previous=null;
 for(let n=1;n<=capacity.generation;n++){
  const prefix=String(n).padStart(8,'0');
  assert.equal(names[(n-1)*2],prefix+'-intent.json');assert.equal(names[(n-1)*2+1],prefix+'-result.json');
  const iRaw=regular(join(base,names[(n-1)*2]),4096),rRaw=regular(join(base,names[(n-1)*2+1]),4096);
  const i=JSON.parse(iRaw),r=JSON.parse(rRaw);
  for(const v of [i,r]){assert.equal(v.purpose,'EXTERNAL_CAPACITY_HEAD');assert.equal(v.ledgerRoot,capacity.ledgerRoot);assert.equal(v.sequence,n);}
  assert.equal(i.previousHeadSha256,previous?.sha256??null);
  if(previous)assert.equal(i.beforeSha256,previous.afterSha256);
  assert.equal(r.intentSha256,hash(iRaw));previous={sha256:hash(rRaw),afterSha256:i.afterSha256};
 }
 assert.equal(previous.sha256,capacity.headSha256,'quota capacity external head changed');
 assert.equal(previous.afterSha256,capacity.ledgerSha256);
 assert(!fs.existsSync(join(base,'evidence/enterprise/gate.lock')),'capacity writer unresolved');
 const reservation=ledger.reservations.find(r=>r.id===capacity.reservationId);
 assert(reservation&&reservation.status==='LIVE'&&reservation.role==='export'&&reservation.bytes===quotaHeadReservationBytes,'external quota reservation absent');
 const parent=ledger.reservations.find(r=>r.id===reservation.parent);
 assert(parent&&parent.status==='LIVE'&&parent.role==='export'&&!parent.parent,'external quota must consume export reservation');
 assert.equal(ledger.reservations.filter(r=>r.parent===parent.id).reduce((n,r)=>n+r.bytes,0)<=parent.bytes,true,'external quota reservation oversubscribed');
 if(domains){
  selectQuotaDomainReservations(ledger,domains);
  // Ledger identity alone does not establish a live quota. This path also
  // runs before owner writes/copy claims, between provider and gate spawns.
  // Refuse detached, replaced or enlarged mounts before publishing a claim.
  for(const domain of Object.values(domains))inspectHardDomain(domain);
 }
 return previous;
}
// Class mounts consume explicit suballocations of the already-counted hot
// reservation. A hard mount by itself is not proof that its bytes were counted.
// Pure selection grants no authority; callers must verify the external head and
// actual mount identities before using the result.
export function selectQuotaDomainReservations(ledger,domains){
 assert.equal(ledger.schemaVersion,2);assert.equal(ledger.stage,'REGULAR');
 assert.deepEqual(Object.keys(domains).sort(),['diagnostic','metadata','output','provider','scratch','source']);
 const all=ledger.reservations,ids=all.map(r=>r.id);
 assert.equal(new Set(ids).size,ids.length,'ambiguous quota reservation ID');
 const parents=all.filter(r=>r.status==='LIVE'&&r.role==='hot'&&!r.parent);
 assert.equal(parents.length,1,'one live hot reservation required');
 const parent=parents[0];
 assert(Number.isSafeInteger(parent.bytes)&&parent.bytes>0&&parent.bytes<=8*1024**3,'hot reservation bound');
 assert(parent.domain&&typeof parent.domain.path==='string','hot domain required');
 const children=all.filter(r=>r.parent===parent.id);let total=0;
 for(const r of children){
  assert(Number.isSafeInteger(r.bytes)&&r.bytes>0,'quota suballocation bytes');
  total+=r.bytes;assert(Number.isSafeInteger(total)&&total<=parent.bytes,'quota hot parent oversubscribed');
 }
 const selected={},devices=new Set();
 for(const [role,d] of Object.entries(domains)){
  assert(d.path.startsWith(parent.domain.path+'/'),'quota mount outside hot reservation');
  assert(!devices.has(d.device)&&d.device!==parent.domain.device,'quota mount device reused');devices.add(d.device);
  const matches=all.filter(r=>r.domain&&(r.domain.path===d.path||r.domain.device===d.device));
  assert.equal(matches.length,1,'quota '+role+' reservation absent or ambiguous');
  const r=matches[0];
  assert(r.status==='LIVE'&&r.parent===parent.id&&r.role==='scratch','quota '+role+' is not a live hot suballocation');
  assert.equal(r.bytes,d.bytes,'quota '+role+' reserved bytes differ');
  assert.deepEqual(r.domain,{path:d.path,device:d.device,inode:d.inode},'quota '+role+' reserved identity differs');
  selected[role]=r.id;
 }
 return selected;
}
// Optional transport reservation, selected by the authenticated ledger rather
// than by an environment variable or a model-supplied destination. Absence does
// not establish a retention plan; the independent launch gate remains required.
export function quotaCopyTarget(project,capacity){
 verifyQuotaCapacity(capacity);
 const raw=regular(join(capacity.ledgerRoot,'ledger.json'),16*1024**2);
 assert.equal(hash(raw),capacity.ledgerSha256,'copy capacity changed');
 const r=selectQuotaCopyReservation(project,JSON.parse(raw));
 if(!r)return null;
 const domain={...r.domain,bytes:r.bytes};inspectHardDomain(domain);
 const path=join(domain.path,'objects');directory(path);
 assert.equal(fs.statSync(path).dev,domain.device,'copy directory outside reserved mount');
 return {id:r.id,directory:path,bytes:r.bytes,domain};
}
// Selection alone grants no write capability: production above must verify
// the external capacity head and actual mounted filesystem first.
export function selectQuotaCopyReservation(project,ledger){
 assert.equal(ledger.schemaVersion,2);assert.equal(ledger.stage,'REGULAR');
 const id='quota-archive:'+hash(project);
 const matches=ledger.reservations.filter(r=>r.id===id);assert(matches.length<=1,'ambiguous copy reservation');
 if(!matches.length)return null;
 const r=matches[0],parent=ledger.reservations.find(p=>p.id===r.parent);
 assert(r.status==='LIVE'&&r.role==='export'&&r.domain,'copy reservation inactive or unbound');
 assert(parent?.status==='LIVE'&&parent.role==='export'&&!parent.parent,'copy requires existing export parent');
 assert(ledger.reservations.filter(c=>c.parent===parent.id).reduce((n,c)=>n+c.bytes,0)<=parent.bytes,'copy export parent oversubscribed');
 assert(Number.isSafeInteger(r.bytes)&&r.bytes>0&&r.bytes<=128*1024**2,'copy reservation bound');
 return r;
}
// The At functions are storage protocol adapters for real-filesystem tests.
// Production always chooses quotaHeadPath and verifies the live capacity head.
export function provisionQuotaHeadAt(path,genesis){
 assert(!fs.existsSync(path),'external quota already exists');
 fs.mkdirSync(path,{mode:0o700});exclusive(join(path,'genesis.json'),encode(genesis));
 exclusive(join(path,'events.jsonl'),Buffer.alloc(0));sync(path);
}
export function readQuotaHeadAt(path,expected,{locked=false}={}){
 directory(path);assert.deepEqual(fs.readdirSync(path).sort(),(locked?['events.jsonl','genesis.json','writer.lock']:['events.jsonl','genesis.json']).sort(),'external quota unknown or unresolved writer');
 assert.deepEqual(JSON.parse(regular(join(path,'genesis.json'),16384)),expected,'external quota genesis changed');
 const raw=regular(join(path,'events.jsonl'),maxLog);
 assert(raw.length===0||raw.at(-1)===10,'external quota partial append');
 assert(!raw.toString().includes('\n\n')&&(raw.length===0||raw[0]!==10),'external quota blank event');
 let sequence=0,previous=null,pending=null,binding=null;
 for(const line of raw.toString().split('\n').filter(Boolean)){
  assert(Buffer.byteLength(line)<maxLine,'external quota event bound');
  const r=JSON.parse(line);assert.equal(encode(r).toString(),line+'\n','external quota noncanonical event');
  if(r.kind==='intent'){
   assert(!pending,'external quota pending intent');assert.equal(r.sequence,sequence+1);assert.equal(r.before,previous);
   if(binding)assert.deepEqual(r.binding,binding,'external quota execution changed');else binding=r.binding;
   assert.equal(r.binding.profileSha256,expected.profileSha256,'external quota profile binding');
   assert.match(r.after,/^[a-f0-9]{64}$/);pending={...r,sha256:hash(line+'\n')};
  }else{
   assert.equal(r.kind,'result');assert(pending,'external quota result without intent');
   assert.equal(r.sequence,pending.sequence);assert.equal(r.intentSha256,pending.sha256);
   sequence=r.sequence;previous=pending.after;pending=null;
  }
 }
 assert(!pending,'external quota publication incomplete');
 return {sequence,previous,binding,bytes:raw.length};
}
function append(path,value){
 const raw=encode(value);assert(raw.length<=maxLine,'external quota event bound');
 const file=join(path,'events.jsonl');regular(file,maxLog);
 assert(fs.statSync(file).size+raw.length<=maxLog,'external quota head full');
 const fd=fs.openSync(file,'a');try{fs.writeFileSync(fd,raw);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
export function readAnchoredQuotaAt(path,expected,journal,localHead,binding,options){
 const external=readQuotaHeadAt(path,expected,options),local=readQuotaJournal(journal,localHead,binding);
 assert.equal(external.sequence,local.sequence,'entire quota ledger rolled back');
 assert.equal(external.previous,local.previous,'entire quota head rolled back');
 if(external.binding)assert.deepEqual(external.binding,binding,'external quota execution binding');
 return local;
}
export function reserveAnchoredQuotaAt(path,expected,journal,localHead,binding,claim){
 readAnchoredQuotaAt(path,expected,journal,localHead,binding);
 let preview=previewQuota(journal,localHead,binding,claim);
 if(preview.replayed)return {replayed:true,sequence:preview.before.sequence};
 const lock=join(path,'writer.lock');exclusive(lock,encode({pid:process.pid}));sync(path);let committed=false;
 try{
  readAnchoredQuotaAt(path,expected,journal,localHead,binding,{locked:true});
  preview=previewQuota(journal,localHead,binding,claim);
  if(preview.replayed){committed=true;return {replayed:true,sequence:preview.before.sequence};}
  const intent={kind:'intent',sequence:preview.sequence,before:preview.before.previous,after:preview.sha256,binding};
  append(path,intent); // fsync external authority BEFORE granting a local claim.
  const result=reserveQuota(journal,localHead,binding,claim);
  assert.equal(result.sha256,preview.sha256,'quota claim raced external publication');
  append(path,{kind:'result',sequence:preview.sequence,intentSha256:hash(encode(intent))});
  committed=true;return result;
 }finally{if(committed){fs.unlinkSync(lock);sync(path);}}
}
