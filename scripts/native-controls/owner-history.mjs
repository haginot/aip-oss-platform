// Lossless public write history. Only the central owner publishes these objects;
// private provider sessions and credentials never enter this public store.
// This preserves versions, but grants no permission to retire their live files.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createQuotaObjectStore} from './quota-object.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
export const historyChunkBytes=8*1024**2;
const bound=128*1024**2;
const name=c=>`owner-history-${c.sha256}.blob`;
const cost=c=>Math.ceil(c.bytes/4096)*4096+65536;
const ref=b=>({sha256:hash(b),bytes:b.length});
const exact=(v,keys)=>assert.deepEqual(Object.keys(v).sort(),keys.sort(),'write history fields');
function refs(value){
 assert(Array.isArray(value)&&value.length<=bound/historyChunkBytes,'write history chunk count');
 for(const c of value){exact(c,['sha256','bytes']);assert.match(c.sha256,/^[a-f0-9]{64}$/);assert(Number.isSafeInteger(c.bytes)&&c.bytes>0&&c.bytes<=historyChunkBytes,'write history chunk size');}
 return value.reduce((n,c)=>n+c.bytes,0);
}
export function validateWriteHistory(c,claims){
 const h=c.history;
 assert([1,2].includes(h.schemaVersion),'write history version');
 exact(h,['schemaVersion','previous','baseline','chunks','beforeBytes','beforeSha256',...(h.schemaVersion===2?['shared']:[])]);
 assert.equal(c.scope,'public','history is only for public owner records');
 assert(c.write&&['append','replace'].includes(c.operation),'history requires a file write');
 assert(Number.isSafeInteger(h.beforeBytes)&&h.beforeBytes>=0&&h.beforeBytes<=bound,'history prior extent');
 assert.match(h.beforeSha256,/^[a-f0-9]{64}$/);
 if(h.previous!==null){
  const prior=claims.find(p=>p.id===h.previous&&p.pathSha256===c.pathSha256&&p.history);
  assert(prior,'write history predecessor missing');assert.equal(h.baseline,null);
  assert(claims.some(p=>p.kind==='write-state'&&p.grantId===prior.id&&p.state==='SEALED'),'write history predecessor incomplete');
  assert.equal(h.beforeBytes,prior.write.expectedBytes);assert.equal(h.beforeSha256,prior.write.expectedSha256);
 }else assert.equal(refs(h.baseline),h.beforeBytes,'history baseline extent');
 const bytes=refs(h.chunks);
 assert.equal(c.write.expectedBytes,bytes+(c.operation==='append'?h.beforeBytes:0),'history output extent');
 const all=[...(h.baseline??[]),...h.chunks];let charged=all;
 if(h.schemaVersion===2){
  assert(Array.isArray(h.shared)&&h.shared.length<=32,'history shared references');
  const unique=new Map();for(const r of all){if(unique.has(r.sha256))assert.deepEqual(unique.get(r.sha256),r,'conflicting history extent');unique.set(r.sha256,r);}
  const position=claims.findIndex(p=>p.id===c.id),prior=position<0?claims:claims.slice(0,position),seen=new Set();
  for(const r of h.shared){
   exact(r,['sha256','bytes','grantId']);assert(!seen.has(r.sha256),'duplicate shared history');seen.add(r.sha256);
   assert.deepEqual(unique.get(r.sha256),{sha256:r.sha256,bytes:r.bytes},'unused shared history');
   const grant=prior.find(p=>p.id===r.grantId&&p.kind==='object-allocation'&&p.class==='provider');
   assert(grant,'shared history grant missing');
   assert.equal(grant.object?.contentSha256,r.sha256);assert.equal(grant.object?.contentBytes,r.bytes);
   assert.equal(grant.object.path.split('/').at(-1),name(r),'shared history object name');
   const parent=prior.find(p=>p.id===grant.parentId&&p.history&&p.scope==='public'&&p.class==='provider');
   assert(parent&&prior.some(p=>p.kind==='write-state'&&p.grantId===parent.id&&p.state==='SEALED'),'shared history writer incomplete');
   assert.equal(prior.filter(p=>p.kind==='object-state'&&p.grantId===grant.id).at(-1)?.state,'SEALED','shared history object incomplete');
  }
  charged=[...unique.values()].filter(r=>!seen.has(r.sha256));
 }
 assert(c.bytes>=Math.ceil(bytes/4096)*4096+65536+charged.reduce((n,r)=>n+cost(r),0),'history storage reservation');
}
function* fileChunks(path){
 const fd=fs.openSync(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{
  const s=fs.fstatSync(fd);assert(s.isFile()&&s.nlink===1&&s.size<=bound,'history baseline file');
  let offset=0;
  while(offset<s.size){
   const b=Buffer.alloc(Math.min(historyChunkBytes,s.size-offset));let used=0;
   while(used<b.length){const n=fs.readSync(fd,b,used,b.length-used,offset+used);assert(n>0,'history baseline truncated');used+=n;}
   offset+=b.length;yield b;
  }
  const after=fs.fstatSync(fd),named=fs.lstatSync(path);
  for(const key of ['dev','ino','size','mtimeMs','ctimeMs','nlink']){assert.equal(after[key],s[key],'history baseline changed');assert.equal(named[key],s[key],'history baseline replaced');}
 }finally{fs.closeSync(fd);}
}
function* dataChunks(data){for(let n=0;n<data.length;n+=historyChunkBytes)yield data.subarray(n,n+historyChunkBytes);}
// Explicit reader port for independently bound archived claims and objects.
// Live writers below always use the original inode-checking object store.
export function createOwnerHistoryReader({read,chunk}){
 function grant(id){const state=read(),c=state.claims.find(c=>c.id===id&&c.history);assert(c,'write history missing');validateWriteHistory(c,state.claims);return {c,state};}
 function* version(id,before=false){
  // Walk backwards without consuming the call stack for each append. Resolve
  // the entire chain before yielding bytes; a missing predecessor fails closed.
  const seen=new Set(),segments=[],state=read();
  const grants=new Map(state.claims.filter(c=>c.history).map(c=>[c.id,c]));
  const sealed=new Set(state.claims.filter(c=>c.kind==='write-state'&&c.state==='SEALED').map(c=>c.grantId));
  while(id!==null){
   assert(!seen.has(id),'write history cycle');seen.add(id);
   const c=grants.get(id);assert(c,'write history missing');validateWriteHistory(c,state.claims);
   if(!before)assert(sealed.has(id),'write version incomplete or failed');
   const h=c.history;
   if(!before)segments.push(h.chunks);
   if(!before&&c.operation!=='append')break;
   if(h.previous===null)segments.push(h.baseline);
   id=h.previous;before=false;
  }
  for(let n=segments.length-1;n>=0;n--)for(const r of segments[n])yield chunk(r);
 }
 function verify(id,before){
  const {c}=grant(id),digest=createHash('sha256');let bytes=0;
  for(const b of version(id,before)){digest.update(b);bytes+=b.length;}
  assert.equal(bytes,before?c.history.beforeBytes:c.write.expectedBytes,'write history reconstructed extent');
  assert.equal(digest.digest('hex'),before?c.history.beforeSha256:c.write.expectedSha256,'write history reconstructed hash');
 }
 // Verify each planned version once, retaining hash states rather than growing
 // log buffers. Failed/interrupted writes retain their input history but never
 // become sealed versions or valid predecessors for a later write.
 function verifyAll(){
  const state=read(),versions=new Map(),counts={sealed:0,failed:0,unresolved:0};
  const append=(digest,refs)=>{
   let bytes=0;
   for(const r of refs){const b=chunk(r);assert.equal(b.length,r.bytes,'history chunk extent');assert.equal(hash(b),r.sha256,'history chunk hash');digest.update(b);bytes+=b.length;}
   return bytes;
  };
  for(const c of state.claims.filter(c=>c.history)){
   assert(!versions.has(c.id),'duplicate write history');validateWriteHistory(c,state.claims);
   const h=c.history;let before;
   if(h.previous===null){const digest=createHash('sha256');before={digest,bytes:append(digest,h.baseline)};}
   else {before=versions.get(h.previous);assert(before?.sealed,'history predecessor missing, out of order or incomplete');}
   assert.equal(before.bytes,h.beforeBytes,'history baseline reconstructed extent');
   assert.equal(before.digest.copy().digest('hex'),h.beforeSha256,'history baseline reconstructed hash');
   const digest=c.operation==='append'?before.digest.copy():createHash('sha256');
   const bytes=(c.operation==='append'?before.bytes:0)+append(digest,h.chunks);
   assert.equal(bytes,c.write.expectedBytes,'history planned version extent');
   assert.equal(digest.copy().digest('hex'),c.write.expectedSha256,'history planned version hash');
   const terminal=state.claims.filter(s=>s.kind==='write-state'&&s.grantId===c.id);
   assert(terminal.length<=1,'ambiguous history completion');
   const outcome=terminal[0]?.state;assert(outcome===undefined||['SEALED','FAILED'].includes(outcome),'unknown history completion');
   counts[outcome==='SEALED'?'sealed':outcome==='FAILED'?'failed':'unresolved']++;
   versions.set(c.id,{digest,bytes,sealed:outcome==='SEALED'});
  }
  return counts;
 }
 return {verify,verifyAll,*readVersion(id){verify(id,false);yield* version(id);},*readBefore(id){verify(id,true);yield* version(id,true);}};
}
export function createOwnerHistory({directory,read,reserve}){
 assert.equal(fs.realpathSync(directory),directory,'history directory alias');
 let publishing;
 const store=createQuotaObjectStore({read,reserve,authorize:path=>{
  assert.equal(join(directory,path.split('/').at(-1)),path,'history object path');
  assert.match(path.split('/').at(-1),/^owner-history-[a-f0-9]{64}\.blob$/);
  return {class:'provider',parentId:publishing?.id??'readonly',iteration:publishing?.iteration??1};
 }});
 const reader=createOwnerHistoryReader({read,chunk:c=>store.read(join(directory,name(c)),c)});
 const {verify}=reader;
 return {
  prepare(path,data,operation,prior){
   assert(['append','replace'].includes(operation));assert(data.length<=bound,'write history input bound');
   const claims=read().claims,pathSha256=hash(path);
   // Nested creation reserves after its enclosing append, but completes first.
   // The last verified completion identifies the current bytes, not grant order.
   const versions=new Map(claims.filter(c=>c.pathSha256===pathSha256&&c.history).map(c=>[c.id,c]));
   const completion=claims.filter(c=>c.kind==='write-state'&&c.state==='SEALED'&&versions.has(c.grantId)).at(-1);
   const previous=completion?versions.get(completion.grantId):undefined;
   const chunks=[...dataChunks(data)].map(ref),baseline=[];
   if(!previous&&prior.bytes)for(const b of fileChunks(path))baseline.push(ref(b));
   const all=[...baseline,...chunks],unique=[...new Map(all.map(r=>[r.sha256,r])).values()],shared=[];
   for(const r of unique){
    const grant=claims.find(c=>c.object?.path===join(directory,name(r)));
    if(!grant)continue;
    store.read(grant.object.path,r); // Exact sealed bytes, inode and allocated extent.
    shared.push({...r,grantId:grant.id});
   }
   const compact=shared.length>0||unique.length!==all.length;
   const history={schemaVersion:compact?2:1,previous:previous?.id??null,baseline:previous?null:baseline,chunks,beforeBytes:prior.bytes,beforeSha256:prior.sha256,
    ...(compact?{shared}:{})};
   if(previous){assert.equal(previous.write.expectedBytes,prior.bytes,'public file changed outside history');assert.equal(previous.write.expectedSha256,prior.sha256,'public file changed outside history');verify(previous.id,false);}
   return {history,bytes:unique.filter(r=>!shared.some(s=>s.sha256===r.sha256)).reduce((n,c)=>n+cost(c),0),capture(c){
    assert(!publishing,'concurrent history publication');publishing=c;
    try{
     const save=(b,r)=>{assert.deepEqual(ref(b),r,'history input changed');const p=join(directory,name(r));
      if(read().claims.some(c=>c.object?.path===p))assert.deepEqual(store.read(p,r),b,'history object changed');else store.publish(p,b);};
     let n=0;if(baseline.length)for(const b of fileChunks(path))save(b,baseline[n++]);assert.equal(n,baseline.length);
     n=0;for(const b of dataChunks(data))save(b,chunks[n++]);
     verify(c.id,true);
    }finally{publishing=undefined;}
   }};
  },
  readVersion:reader.readVersion,readBefore:reader.readBefore,
 };
}
