// Synchronous observations, never a filesystem snapshot or an approval.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';

const fields=['dev','ino','mode','nlink','size','mtimeMs','ctimeMs','blocks'];
const pathBytes=new WeakMap();
export const allocationIdentity=st=>Object.fromEntries(fields.map(k=>[k,st[k]]));
export function allocationTotal(entries){
 const seen=new Map();let total=0;
 for(const e of entries){
  for(const k of fields)assert(Number.isFinite(e[k]),'allocation stat unavailable');
  for(const k of ['dev','ino','mode','nlink','size','blocks'])assert(Number.isSafeInteger(e[k])&&e[k]>=0,'invalid allocation stat');
  const bytes=e.blocks*512;assert(Number.isSafeInteger(bytes),'allocated blocks unavailable');
  const key=e.dev+':'+e.ino;
  if(seen.has(key))assert.deepEqual(allocationIdentity(e),seen.get(key),'inconsistent hardlink observation');
  else {seen.set(key,allocationIdentity(e));total+=bytes;assert(Number.isSafeInteger(total),'allocation total overflow');}
 }
 return total;
}
export function appendAllocation(entries,path,st){
 assert(entries.length<200000,'bounded allocation observations exceeded');
 assert(typeof path==='string'&&Buffer.byteLength(path)<=4096,'bounded allocation path exceeded');
 const bytes=(pathBytes.get(entries)??0)+Buffer.byteLength(path);
 assert(bytes<32*1024**2,'bounded allocation path bytes exceeded');pathBytes.set(entries,bytes);
 const row={path,...allocationIdentity(st)};entries.push(row);return row;
}
export function captureAllocation(allocatedBytes,paths,second,allowed){
 const original=fs.lstatSync;
 try{
  fs.lstatSync=function(path,...args){
   if(allowed)assert(allowed.has(String(path)),'counter path outside observed inventory');
   const st=original.call(fs,path,...args);appendAllocation(second,String(path),st);return st;
  };
  const actual=allocatedBytes(paths);
  assert(Number.isSafeInteger(actual)&&actual>=0,'invalid allocated byte counter');
  return actual;
 }finally{fs.lstatSync=original;}
}
// Lossless dictionary encoding preserves ordered rows, duplicates and partial
// scans. Link targets are recorded separately from the stat dictionary.
export function writeAllocationDiagnostic(attempt,output){
 const {first,second,post,...metadata}=attempt;
 let encodedBytes=Buffer.byteLength(JSON.stringify(metadata))+1024;
 const charge=value=>{encodedBytes+=Buffer.byteLength(JSON.stringify(value))+1;assert(encodedBytes<64*1024**2,'bounded allocation diagnostic raw limit');};
 const paths=[],identities=[],pathMap=new Map(),identityMap=new Map();
 const intern=(map,list,value)=>{const key=JSON.stringify(value);if(!map.has(key)){charge(value);map.set(key,list.length);list.push(value);}return map.get(key);};
 const value=v=>typeof v==='number'&&!Number.isFinite(v)?{nonfinite:String(v)}:v===undefined?{missing:true}:v;
 const encode=rows=>rows.map(e=>{const row=[intern(pathMap,paths,e.path),intern(identityMap,identities,fields.map(k=>value(e[k]))),...(e.target===undefined?[]:[e.target])];charge(row);return row;});
 const scans={};for(const key of ['first','second','post'])scans[key]=encode(attempt[key]??[]);
 const receipt={schemaVersion:3,purpose:'EXACT_ALLOCATION_ATTEMPT_NOT_APPROVAL',time:new Date().toISOString(),
  ...metadata,...scans,columns:fields,paths,identities,paidCallsMade:0,formalEnterpriseAcceptance:false};
 const raw=Buffer.from(JSON.stringify(receipt));assert(raw.length<64*1024**2,'bounded allocation diagnostic raw limit');
 const packed=gzipSync(raw,{level:6});assert(packed.length<16*1024**2,'bounded allocation diagnostic export limit');
 if(output){const fd=fs.openSync(output,'wx',0o600);try{fs.writeFileSync(fd,packed);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
 return {time:receipt.time,expectedPhysicalBytes:attempt.expectedPhysicalBytes??null,actualProductBytes:attempt.actualProductBytes??null,
  changedEntries:attempt.changedEntries??0,firstEntries:attempt.first?.length??0,secondEntries:attempt.second?.length??0,postEntries:attempt.post?.length??0,
  diagnosticBytes:packed.length,diagnosticSha256:createHash('sha256').update(packed).digest('hex'),diagnosticPath:output??null,
  ...(!output?{diagnosticGzip:packed}:{}),
  status:attempt.status,error:attempt.error??null};
}
// Preserve the existing standalone synchronous capture API. Admission belongs
// to operatorRetainedRoots; this function does not waive the caller's parity check.
export function allocationObservation(first,allocatedBytes,paths,output){
 const attempt={first,second:[]};let error;
 try{attempt.expectedPhysicalBytes=allocationTotal(first);attempt.actualProductBytes=captureAllocation(allocatedBytes,paths,attempt.second);
  attempt.actualTracePhysicalBytes=allocationTotal(attempt.second);
  const before=new Map(first.map(e=>[e.path,e]));
  attempt.changedEntries=attempt.second.filter(e=>!before.has(e.path)||fields.some(k=>before.get(e.path)[k]!==e[k])).length;
 }catch(e){error=e;attempt.error=e.message;}
 const summary=writeAllocationDiagnostic(attempt,output);if(error)throw error;
 return {actual:attempt.actualProductBytes,summary};
}
