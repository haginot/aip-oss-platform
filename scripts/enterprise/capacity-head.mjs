// Owner-only monotonic authority, outside the replaceable ledger projection.
// No model environment variable or ledger field selects the authority root.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {hash} from './evidence.mjs';
import {encode,present,productTransaction} from './product-transaction.mjs';
import {readRetainedFile} from './retained-file.mjs';
export const capacityHeadRoot='/Users/haginota/.local/state/aip-takt-recovery/fresh-capacity-heads-v2';
function ownerDirectory(path){
 const s=fs.lstatSync(path);assert(s.isDirectory()&&!s.isSymbolicLink(),'capacity head directory');
 assert.equal(fs.realpathSync(path),path,'capacity head alias');assert.equal(s.uid,process.getuid(),'capacity head owner');
 assert.equal(s.mode&0o077,0,'capacity head must be owner-only');
}
export function capacityHeadPath(ledgerRoot){
 ownerDirectory(capacityHeadRoot);
 const root=fs.realpathSync(ledgerRoot);
 assert(!root.startsWith(capacityHeadRoot+'/')&&root!==capacityHeadRoot,'head and projection must be separate');
 return join(capacityHeadRoot,hash(root));
}
export function hasCapacityHead(ledgerRoot){
 if(!present(capacityHeadRoot))return false;
 return present(capacityHeadPath(ledgerRoot));
}
// Exported adapter for shared contract tests; production selects only the fixed
// external namespace above. An untrusted projection cannot provision a head.
export function readHeadAt(path,ledgerRoot){
 ownerDirectory(path);
 const names=fs.readdirSync(path).filter(n=>n!=='evidence').sort();
 let head=null,pending=null;
 for(const name of names){
  assert(/^\d{8}-(intent|result)\.json$/.test(name),'unknown capacity head record');
  const raw=readRetainedFile(join(path,name),{maxBytes:4096,exact:false,label:'external capacity head'}),r=JSON.parse(raw);
  assert.deepEqual(raw,encode(r),'noncanonical capacity head');assert.equal(r.ledgerRoot,ledgerRoot);
  assert.equal(r.purpose,'EXTERNAL_CAPACITY_HEAD');
  if(name.endsWith('-intent.json')){
   assert.equal(pending,null,'unresolved capacity head intent');
   assert.equal(r.sequence,(head?.sequence??0)+1,'external capacity sequence');
   assert.equal(r.previousHeadSha256,head?.sha256??null,'external capacity chain');
   assert.match(r.afterSha256,/^[a-f0-9]{64}$/);assert.match(r.operationSha256,/^[a-f0-9]{64}$/);
   if(head)assert.equal(r.beforeSha256,head.afterSha256,'external head rollback');
   pending={...r,sha256:hash(raw)};
  }else{
   assert(pending,'capacity result without intent');assert.equal(r.sequence,pending.sequence);
   assert.equal(r.intentSha256,pending.sha256,'capacity result differs');
   head={...pending,sha256:hash(raw)};pending=null;
  }
 }
 return {head,pending};
}
export function assertCapacityHead(ledgerRoot,raw){
 const path=capacityHeadPath(ledgerRoot),{head,pending}=readHeadAt(path,fs.realpathSync(ledgerRoot));
 assert(!present(join(path,'evidence/enterprise/gate.lock'))&&!pending,'capacity external writer unresolved');
 assert(head,'capacity external head missing');assert.equal(head.afterSha256,hash(raw),'entire capacity ledger rolled back');
}
export async function commitWithHeadAt(path,ledgerRoot,before,after,operation,write){
 ownerDirectory(path);ledgerRoot=fs.realpathSync(ledgerRoot);
 const beforeSha256=before===null?null:hash(before),afterSha256=hash(after),operationSha256=hash(encode(operation));
 const pre=readHeadAt(path,ledgerRoot);
 const validate=({head,pending})=>{
  if(pending){assert.equal(pending.operationSha256,operationSha256,'different pending capacity operation');
   assert.equal(pending.afterSha256,afterSha256,'pending capacity target differs');
   assert([pending.beforeSha256,pending.afterSha256].includes(beforeSha256),'pending capacity projection differs');}
  else if(head){
   assert.equal(head.afterSha256,beforeSha256,'entire capacity ledger rolled back');
  }
 };
 validate(pre);
 if(!pre.head&&!pre.pending&&before!==null)assert.equal(JSON.parse(before).schemaVersion,1,'missing external head for current ledger');
 return productTransaction(path,{purpose:'EXTERNAL_CAPACITY_HEAD',ledgerRoot},async lease=>{
  let state=readHeadAt(path,ledgerRoot);validate(state);
  if(!state.pending&&state.head&&beforeSha256===afterSha256)return write();
  if(!state.pending){
   const sequence=(state.head?.sequence??0)+1;
   const intent={purpose:'EXTERNAL_CAPACITY_HEAD',ledgerRoot,sequence,previousHeadSha256:state.head?.sha256??null,
    beforeSha256,afterSha256,operationSha256};
   await lease.publish(String(sequence).padStart(8,'0')+'-intent.json',encode(intent));
   state=readHeadAt(path,ledgerRoot);
  }
  const result=await write();
  const pending=state.pending;
  await lease.publish(String(pending.sequence).padStart(8,'0')+'-result.json',encode({purpose:'EXTERNAL_CAPACITY_HEAD',
   ledgerRoot,sequence:pending.sequence,intentSha256:pending.sha256}));
  return result;
 });
}
