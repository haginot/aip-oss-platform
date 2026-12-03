// Owner-side, append-only spending. This is a storage protocol, not approval.
// Its two directories must be inaccessible to provider/gate writers. A crash
// never refunds a reservation; incomplete publication remains fenced.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {validateWriteHistory} from './owner-history.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const encode=v=>Buffer.from(JSON.stringify(v)+'\n');
const KiB=1024,MiB=KiB**2,GiB=KiB**3;
export const quotaLimits=Object.freeze({payload:236*128*MiB,source:8*GiB,provider:4*GiB,metadata:GiB,diagnostic:1.5*GiB});
export const quotaMaximumObjects=65536; // 16 KiB of metadata reservation per object.
// v1 remains readable at its exact historical limits. v2 moves one MiB from
// execution to preparation; the 16 MiB total and report/judge reserves stay put.
export const publicQuotaProfiles=Object.freeze({
 1:Object.freeze({0:2*MiB,1:8*MiB,2:4*MiB,3:2*MiB}),
 2:Object.freeze({0:3*MiB,1:7*MiB,2:4*MiB,3:2*MiB}),
});
const maxEvents=236*(71+8+8),maxEventBytes=16*KiB;
function directory(path){
 const st=fs.lstatSync(path);assert(st.isDirectory()&&!st.isSymbolicLink(),'quota directory type');
 assert.equal(fs.realpathSync(path),path,'quota directory alias');assert.equal(st.uid,process.getuid(),'quota owner');
 assert.equal(st.mode&0o077,0,'quota directory must be owner-only');return {dev:st.dev,ino:st.ino};
}
function sync(path){const fd=fs.openSync(path,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function exact(path){const s=fs.lstatSync(path);assert(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size<=maxEventBytes,'quota event type/size');return fs.readFileSync(path);}
function publish(path,value){const raw=encode(value);assert(raw.length<=maxEventBytes,'quota event bound');const fd=fs.openSync(path,'wx',0o600);try{fs.writeFileSync(fd,raw);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function eventName(n,suffix){return String(n).padStart(8,'0')+'-'+suffix+'.json';}
export function readQuotaJournal(directoryPath,headPath,binding){
 directory(directoryPath);directory(headPath);assert.notEqual(directoryPath,headPath,'quota head must be separate');
 const names=fs.readdirSync(directoryPath).sort(),heads=fs.readdirSync(headPath).sort();
 assert(!heads.includes('writer.lock'),'quota writer unresolved');
 assert(names.length<=maxEvents&&heads.length===names.length*2,'quota publication incomplete or entire ledger rolled back');
 const claims=[],used=Object.fromEntries(Object.keys(quotaLimits).map(k=>[k,0]));let previous=null,objects=0;
 for(let n=1;n<=names.length;n++){
  assert.equal(names[n-1],eventName(n,'claim'),'quota event sequence');
  assert.equal(heads[(n-1)*2],eventName(n,'intent'));assert.equal(heads[(n-1)*2+1],eventName(n,'result'));
  const raw=exact(join(directoryPath,names[n-1])),v=JSON.parse(raw),intent=JSON.parse(exact(join(headPath,eventName(n,'intent')))),result=JSON.parse(exact(join(headPath,eventName(n,'result'))));
  assert.deepEqual(v.binding,binding,'quota execution binding');assert.equal(v.previous,previous,'quota chain changed');
  assert.equal(intent.sequence,n);assert.equal(intent.previous,previous);assert.equal(intent.sha256,hash(raw));
  assert.deepEqual(result,{sequence:n,sha256:hash(raw)},'quota result differs');
  validateClaim(v.claim,claims);claims.push(v.claim);
  if(v.claim.kind==='bytes')used[v.claim.class]+=v.claim.bytes;
  objects+=v.claim.objects??0;previous=hash(raw);
 }
 for(const [key,bytes] of Object.entries(used))assert(bytes<=quotaLimits[key],'quota overspent '+key);
 assert(objects<=quotaMaximumObjects,'quota object limit');
 return {claims,used,objects,previous,sequence:names.length};
}
function validateClaim(c,claims){
 assert(c&&typeof c.id==='string'&&/^[a-zA-Z0-9:_-]{1,200}$/.test(c.id),'quota claim ID');
 assert(!claims.some(p=>p.id===c.id),'duplicate quota claim');
 assert(Number.isSafeInteger(c.iteration)&&c.iteration>0&&c.iteration<=236,'quota occurrence limit');
 assert(['bytes','object-allocation','provider-call','object-state','write-state'].includes(c.kind),'quota claim kind');
 assert(Number.isSafeInteger(c.objects)&&c.objects>=0,'quota object count');
 if(c.publicBudgetVersion!==undefined)assert(c.kind==='bytes'&&c.scope==='public','public budget version on non-public claim');
 if(c.kind==='bytes'||c.kind==='object-allocation'){
  assert(Object.hasOwn(quotaLimits,c.class),'quota class');
  assert(Number.isSafeInteger(c.bytes)&&c.bytes>0,'quota bytes');
  if(c.scope==='runtime'){
   assert(c.kind==='bytes'&&c.class==='source'&&c.object&&!c.write&&!c.history&&c.phase===undefined,'runtime quota class');
   assert.match(c.object.path,/\/runtime-[a-f0-9-]+\.json$/,'runtime quota filename');
  }
  if(c.write){
   assert.equal(c.kind,'bytes');assert(!c.object,'mutable write cannot be an immutable object');
   assert.deepEqual(Object.keys(c.write).sort(),['expectedBytes','expectedSha256','priorAllocatedBytes']);
   for(const k of ['expectedBytes','priorAllocatedBytes'])assert(Number.isSafeInteger(c.write[k])&&c.write[k]>=0,'write size');
   assert.match(c.write.expectedSha256,/^[a-f0-9]{64}$/,'write digest');
   assert(['append','replace','directory'].includes(c.operation),'write operation');
   assert(c.bytes>=65536&&c.objects>=12,'write completion framing');
   if(c.directoryTree){
    const d=c.directoryTree;assert.equal(c.operation,'directory');
    assert.deepEqual(Object.keys(d).sort(),['count','newCount','pathsSha256']);
    assert.match(d.pathsSha256,/^[a-f0-9]{64}$/);
    assert(Number.isSafeInteger(d.count)&&d.count>0&&d.count<=256,'directory tree count');
    assert(Number.isSafeInteger(d.newCount)&&d.newCount>0,'directory tree new count');
    assert(c.bytes>=65536+d.newCount*16384&&c.objects>=12+d.newCount,'directory tree framing');
   }
  }
  if(c.object){
   assert.deepEqual(Object.keys(c.object).sort(),['contentBytes','contentSha256','path','pathSha256']);
   assert(typeof c.object.path==='string'&&c.object.path.startsWith('/')&&!c.object.path.includes('\0'),'object path');
   assert.equal(hash(c.object.path),c.object.pathSha256,'object path hash');
   for(const k of ['contentSha256','pathSha256'])assert.match(c.object[k],/^[a-f0-9]{64}$/,'object hash');
   assert(Number.isSafeInteger(c.object.contentBytes)&&c.object.contentBytes>=0,'object content bytes');
   assert(c.objects>=12&&c.bytes>=Math.ceil(c.object.contentBytes/4096)*4096+65536,'object framing reservation');
  }
  if(c.history)validateWriteHistory(c,claims);
  if(c.kind==='object-allocation'){
   assert(c.object,'allocated object missing');
   assert.equal(c.scope,undefined,'allocated object cannot use public allowance');
   const parent=claims.find(p=>p.id===c.parentId&&p.kind==='bytes'&&p.class===c.class&&!p.object);
   assert(parent,'payload parent reservation missing');assert.equal(parent.iteration,c.iteration,'allocation occurrence changed');
   let allowance=parent.bytes;
   if(parent.history){
    const refs=[...(parent.history.baseline??[]),...parent.history.chunks];
    assert(refs.some(r=>r.sha256===c.object.contentSha256&&r.bytes===c.object.contentBytes),'undeclared history object');
    assert(!parent.history.shared?.some(r=>r.sha256===c.object.contentSha256),'shared history already reserved');
    const bytes=parent.history.chunks.reduce((n,r)=>n+r.bytes,0);
    allowance-=Math.ceil(bytes/4096)*4096+65536;
   }else assert.equal(c.class,'payload');
   assert(claims.filter(p=>p.kind==='object-allocation'&&p.parentId===c.parentId).reduce((n,p)=>n+p.bytes,0)+c.bytes<=allowance,'payload parent reservation exhausted');
  }else if(c.class==='payload'){
   assert(c.bytes<=128*MiB,'occurrence payload bound');
   assert(!claims.some(p=>p.kind==='bytes'&&p.class==='payload'&&p.iteration===c.iteration),'one payload reservation per occurrence');
  }
  if(c.scope==='public'){
   assert.equal(c.class,'provider','public record budget class');
   const version=c.publicBudgetVersion===undefined?1:c.publicBudgetVersion;
   assert(Number.isInteger(version)&&Object.hasOwn(publicQuotaProfiles,version),'unknown public budget version');
   const phaseBytes=publicQuotaProfiles[version];
   assert(claims.filter(p=>p.scope==='public').every(p=>(p.publicBudgetVersion??1)===version),'public budget version changed within execution');
   assert(Object.hasOwn(phaseBytes,c.phase),'public record phase');
   const previous=claims.filter(p=>p.scope==='public'&&p.iteration===c.iteration);
   assert(previous.reduce((n,p)=>n+p.bytes,0)+c.bytes<=16*MiB,'public occurrence quota exhausted');
   assert(previous.filter(p=>p.phase===c.phase).reduce((n,p)=>n+p.bytes,0)+c.bytes<=phaseBytes[c.phase],'public phase quota exhausted');
  }
 }else if(c.kind==='write-state'){
  assert.equal(c.objects,0);
  const grant=claims.find(p=>p.id===c.grantId&&p.kind==='bytes'&&p.write);
  assert(grant,'mutable write reservation missing');assert.equal(c.iteration,grant.iteration,'write occurrence changed');
  assert(!claims.some(p=>p.kind==='write-state'&&p.grantId===c.grantId),'write already terminal');
  assert(['SEALED','FAILED'].includes(c.state),'write terminal state');
  if(c.state==='SEALED'){
   assert.deepEqual(Object.keys(c.receipt).sort(),['allocatedBytes','bytes','device','inode','sha256']);
   for(const k of ['allocatedBytes','bytes','device','inode'])assert(Number.isSafeInteger(c.receipt[k])&&c.receipt[k]>=0,'write receipt identity');
   assert.equal(c.receipt.bytes,grant.write.expectedBytes);assert.equal(c.receipt.sha256,grant.write.expectedSha256);
   assert(Math.max(0,c.receipt.allocatedBytes-grant.write.priorAllocatedBytes)<=grant.bytes,'write allocation exceeds reservation');
  }else assert.match(c.errorSha256,/^[a-f0-9]{64}$/,'write failure digest');
 }else if(c.kind==='object-state'){
  assert.equal(c.objects,0,'object transition cannot allocate objects');
  const grant=claims.find(p=>p.id===c.grantId&&['bytes','object-allocation'].includes(p.kind)&&p.object);
  assert(grant,'object reservation missing');assert.equal(c.iteration,grant.iteration,'object occurrence changed');
  const previous=claims.filter(p=>p.kind==='object-state'&&p.grantId===c.grantId).at(-1);
  assert(previous?previous.state==='WRITING'&&['SEALED','FAILED'].includes(c.state):c.state==='WRITING','invalid object transition');
  if(c.state==='SEALED'){
   assert.deepEqual(c.receipt.object,grant.object,'object content differs');
   for(const k of ['device','inode','allocatedBytes'])assert(Number.isSafeInteger(c.receipt[k])&&c.receipt[k]>=0,'object allocation identity');
   assert(c.receipt.allocatedBytes<=grant.bytes,'object allocation exceeds reservation');
  }
 }else{
  assert([1,2,3].includes(c.phase),'provider phase');
  // The installed engine also has a real status-judgment phase. Reserve its
  // call rather than spending all eight on execution and report retries.
  const limit={1:4,2:3,3:1}[c.phase];
  assert(claims.filter(p=>p.kind==='provider-call'&&p.iteration===c.iteration&&p.phase===c.phase).length<limit,'provider attempts exhausted for phase');
 }
}
export function reserveQuota(directoryPath,headPath,binding,claim){
 const before=readQuotaJournal(directoryPath,headPath,binding),prior=before.claims.find(p=>p.id===claim.id);
 if(prior){assert.deepEqual(prior,claim,'quota idempotency payload differs');return {replayed:true,sequence:before.sequence};}
 validateClaim(claim,before.claims);assert(before.sequence<maxEvents,'quota event count exhausted');
 if(claim.kind==='bytes')assert(before.used[claim.class]+claim.bytes<=quotaLimits[claim.class],'quota exhausted '+claim.class);
 assert(before.objects+claim.objects<=quotaMaximumObjects,'quota object limit');
 const lock=join(headPath,'writer.lock'),fd=fs.openSync(lock,'wx',0o600);fs.closeSync(fd);sync(headPath);
 let committed=false;
 try{
  // The exclusive create fences competing owners; re-read all file identities
  // after it, without treating our own lock as an external unresolved writer.
  assert.equal(fs.readdirSync(directoryPath).length,before.sequence,'quota changed before lock');
  assert.equal(fs.readdirSync(headPath).length,before.sequence*2+1,'quota head changed before lock');
  const n=before.sequence+1,value={schemaVersion:1,binding,previous:before.previous,claim},sha256=hash(encode(value));
  publish(join(headPath,eventName(n,'intent')),{sequence:n,previous:before.previous,sha256});sync(headPath);
  publish(join(directoryPath,eventName(n,'claim')),value);sync(directoryPath);
  publish(join(headPath,eventName(n,'result')),{sequence:n,sha256});sync(headPath);committed=true;
  return {replayed:false,sequence:n,sha256};
 }finally{if(committed){fs.unlinkSync(lock);sync(headPath);}}
}
// Validate before opening an external writer. Invalid requests must not leave
// a durable intent or turn a harmless refusal into an unresolved transaction.
export function previewQuota(directoryPath,headPath,binding,claim){
 const before=readQuotaJournal(directoryPath,headPath,binding),prior=before.claims.find(p=>p.id===claim.id);
 if(prior){assert.deepEqual(prior,claim,'quota idempotency payload differs');return {before,replayed:true};}
 validateClaim(claim,before.claims);assert(before.sequence<maxEvents,'quota event count exhausted');
 if(claim.kind==='bytes')assert(before.used[claim.class]+claim.bytes<=quotaLimits[claim.class],'quota exhausted '+claim.class);
 assert(before.objects+claim.objects<=quotaMaximumObjects,'quota object limit');
 return {before,replayed:false,sequence:before.sequence+1,
  sha256:hash(encode({schemaVersion:1,binding,previous:before.previous,claim}))};
}
