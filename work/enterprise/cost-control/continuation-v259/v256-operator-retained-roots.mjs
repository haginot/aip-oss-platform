// Canonical stored-record roots. No link target is traversed. At most one
// complete retry may follow allocation-only changes on finitely many regular
// inodes in the first observation (bounded by the 200,000 observation limit).
// Caller must hold cooperating UI/worker exclusion throughout measurement and
// use. Observed replacements reject; arbitrary same-account writes are not prevented.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,relative,isAbsolute,resolve,dirname} from 'node:path';
import {allocationIdentity,allocationTotal,appendAllocation,captureAllocation,writeAllocationDiagnostic} from './operator-allocation-observation.mjs';

const logical=e=>{const {blocks,...identity}=allocationIdentity(e);return identity;};
const inside=(p,root)=>{const r=relative(root,p);return r===''||(!r.startsWith('../')&&r!=='..'&&!isAbsolute(r));};
function compare(before,after,blocks=true){
 const map=new Map(before.map(e=>[e.path,e]));
 assert.equal(map.size,before.length,'duplicate observation path');
 assert.equal(after.length,before.length,'retained inventory changed');
 const seen=new Set(),changed=new Set();
 for(const e of after){
  assert(!seen.has(e.path),'duplicate observation path');seen.add(e.path);
  const prior=map.get(e.path);assert(prior,'retained inventory changed');
  assert.deepEqual(logical(e),logical(prior),'retained logical/stat identity changed');
  assert.equal(e.target,prior.target,'retained link target changed');
  if(e.blocks!==prior.blocks){assert.equal(e.mode&0o170000,0o100000,'non-file allocation changed');changed.add(e.dev+':'+e.ino);}
 }
 if(blocks)assert.equal(changed.size,0,'retained allocation changed again');
 return changed;
}
export function operatorRetainedRoots(roots,allocatedBytes,diagnosticPath){
 const input=[];for(const p of roots){assert(input.length<200000,'bounded retained roots exceeded');assert(typeof p==='string'&&Buffer.byteLength(p)<=4096,'bounded retained root path exceeded');input.push(p);}
 const original=[...new Set(input)].sort(),rootSet=new Set(original),summaries=[];let baseline,previous;
 // Output must not change the measured inventory. Existing files are preserved.
 if(diagnosticPath){
  assert(typeof diagnosticPath==='string'&&Buffer.byteLength(diagnosticPath+'.attempt-2.gz')<=4096,'bounded diagnostic path exceeded');
  const out=resolve(diagnosticPath),parent=fs.realpathSync(dirname(out));
  assert.equal(parent,dirname(out),'diagnostic parent must be canonical');
  assert(!original.some(p=>inside(out,p)),'diagnostic must be outside retained roots');
 }
 function scan(rows){
  for(let n=0;n<original.length;n++){
   assert.equal(fs.realpathSync(original[n]),original[n],'retained root changed');
   for(let parent=dirname(original[n]);parent!==original[n];){
    assert(!rootSet.has(parent),'overlapping retained roots');const next=dirname(parent);if(next===parent)break;parent=next;
   }
  }
  const links=[],splitDirectories=[],expanded=[];
  const walk=p=>{
   const st=fs.lstatSync(p),row=appendAllocation(rows,p,st);
   if(st.isSymbolicLink()){assert.equal(st.blocks,0,'allocated symlink needs a separately reviewed descriptor');row.target=fs.readlinkSync(p);links.push({path:p,target:row.target,identity:allocationIdentity(st)});}
   else if(st.isDirectory())for(const name of fs.readdirSync(p).sort())walk(join(p,name));
   else assert(st.isFile(),'unknown retained node type');
  };
  for(const p of original)walk(p);
  const byPath=new Map(rows.map(e=>[e.path,e])),splitSeen=new Set(),linkAncestors=new Set();
  // Visit each observed ancestor once, avoiding a links-by-inventory cross product.
  for(const link of links)for(let p=link.path;byPath.has(p)&&!linkAncestors.has(p);p=dirname(p)){linkAncestors.add(p);if(dirname(p)===p)break;}
  const split=p=>{
   assert(splitSeen.size<200000&&!splitSeen.has(p),'bounded split inventory exceeded');splitSeen.add(p);
   const row=byPath.get(p);assert(row,'retained inventory changed while splitting');
   if(!linkAncestors.has(p)){expanded.push(p);return;}
   if((row.mode&0o170000)===0o120000)return;
   assert.equal(row.mode&0o170000,0o040000);assert.equal(row.blocks,0,'allocated link ancestor cannot be omitted');
   const names=fs.readdirSync(p).sort();splitDirectories.push({path:p,identity:allocationIdentity(row),names});for(const name of names)split(join(p,name));
  };
  for(const p of original)split(p);
  return {links,splitDirectories,expanded,total:allocationTotal(rows)};
 }
 for(let number=1;number<=2;number++){
  const attempt={number,first:[],second:[],post:[],status:'BLOCK'};let result,error,retry=false;
  try{
   const current=scan(attempt.first);attempt.expectedPhysicalBytes=current.total;
   if(baseline)compare(baseline,attempt.first,false);else baseline=attempt.first;
   if(previous)compare(previous,attempt.first);
   const omitted=new Set([...current.links,...current.splitDirectories].map(e=>e.path));
   const included=attempt.first.filter(e=>!omitted.has(e.path));
   const includedByPath=new Map(included.map(e=>[e.path,e]));
   attempt.actualProductBytes=captureAllocation(allocatedBytes,current.expanded,attempt.second,new Set(includedByPath.keys()));
   attempt.actualTracePhysicalBytes=allocationTotal(attempt.second);
   assert.equal(attempt.actualProductBytes,attempt.actualTracePhysicalBytes,'product counter/trace parity failed');
   const changes=compare(included,attempt.second,false);attempt.changedInodes=changes.size;
   attempt.changedEntries=attempt.second.filter(e=>e.blocks!==includedByPath.get(e.path).blocks).length;
   const post=scan(attempt.post);compare(baseline,attempt.post,false);
   assert.deepEqual(post.expanded,current.expanded,'canonical roots changed');
   compare(attempt.second,attempt.post.filter(e=>!omitted.has(e.path)));
   compare(attempt.first.filter(e=>omitted.has(e.path)),attempt.post.filter(e=>omitted.has(e.path)));
   // Multi-inode and offsetting changes require the same complete retry as a
   // single change. No total/direction shortcut; every inode remains pinned.
   assert.equal(post.total,attempt.actualTracePhysicalBytes,'post/trace physical parity failed');
   if(changes.size){assert.equal(number,1,'bounded allocation retry exhausted');retry=true;previous=attempt.post;attempt.status='RETRY_ALLOCATION_ONLY';}
   else{
    assert.equal(attempt.actualProductBytes,current.total,'canonical descriptor must preserve every allocated physical block');
    attempt.status='EXACT_PARITY';
    const recheck=()=>{const rows=[];const next=scan(rows);compare(attempt.post,rows);assert.deepEqual(next.expanded,current.expanded);};
    result={paths:current.expanded,recheck,receipt:{purpose:'EXACT_PHYSICAL_RETAINED_RECORD_DESCRIPTOR_NOT_APPROVAL',originalRoots:original,
     canonicalPhysicalRoots:current.expanded,physicalBytes:current.total,zeroAllocationLinks:current.links,
     zeroAllocationSplitDirectories:current.splitDirectories,noLinkTargetTraversal:true,exactAllocatedByteParity:true}};
   }
  }catch(e){error=e;attempt.error=e.message;}
  const output=diagnosticPath?(number===1?diagnosticPath:diagnosticPath+'.attempt-2.gz'):undefined;
  let summary;
  try{summary=writeAllocationDiagnostic(attempt,output);}catch(e){
   // Retain the complete in-memory attempt when the bounded export cannot be
   // persisted. Never admit, retry, delete records or truncate diagnostics.
   e.allocationAttempt=attempt;e.allocationAttempts=summaries;if(error)e.cause=error;throw e;
  }
  summaries.push(summary);
  if(error){error.allocationAttempts=summaries;throw error;}
  if(retry)continue;
  result.receipt.allocationObservation=summary;result.receipt.allocationAttempts=summaries;return result;
 }
 assert.fail('bounded allocation retry exhausted');
}
