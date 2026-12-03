// Shared export contract. This grants neither enterprise approval nor cleanup
// authority. External mode keeps the original working tree until its owner has
// authenticated the complete, final publication.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {calibrationProofAllocation} from './calibration-storage.mjs';
import {readRetainedFile} from './retained-file.mjs';
import {present,publishExclusive} from './product-transaction.mjs';
export const MiB=1024**2, exportLimit=128*MiB;
export const sha256=b=>createHash('sha256').update(b).digest('hex');
export const roundAllocation=(n,unit=4096)=>Math.ceil(n/unit)*unit;
// suite-process retains at most 4 MiB TOTAL across the two streams. JSON can
// escape each input byte into six ASCII bytes, and also contains base64 copies.
// The final MiB bounds all non-stream metadata (checked by the writer).
export const processReceiptLimit=6*4*MiB+4*Math.ceil(4*MiB/3)+MiB;
export const producerReceiptLimits=Object.freeze({start:MiB,result:16*MiB,execution:256*1024});
export const startupDiagnosticPaths=Object.freeze([
 "host-qualification/allocation-diagnostic.json.gz",
 "host-qualification/allocation-diagnostic.json.gz.attempt-2.gz"
]);
export const startupReceiptLimits=Object.freeze({
 'actual-deadline-readback.json':MiB,
 'retained-root-descriptor.json':4*MiB,
 'host-qualification/source-binding.json':MiB,
 ...Object.fromEntries(startupDiagnosticPaths.map(p=>[p,16*MiB]))
});
// Capture only the two exact synchronous helper outputs, never publish here.
// Async module loading may be guarded read-only; it receives no diagnostic
// capability after yielding. prepare must await every load it starts before
// settling; the host loader does this sequentially, including on failure.
// Saved facade methods also expire on return.
// Caller holds cooperating UI/worker exclusion through measurement and use.
// This is not a sandbox for arbitrary JS, native code or saved real fs handles.
let startupCaptureActive=false;
export async function captureStartupDiagnostic(path,prepare,{onFailure}={}){
 assert(!startupCaptureActive,'startup capture already active');
 assert(typeof path==='string'&&path===resolve(path)&&!path.includes('\\')&&!path.includes('\0')&&Buffer.byteLength(path+'.attempt-2.gz')<=4096,'canonical bounded startup diagnostic path');
 const paths=[path,path+'.attempt-2.gz'],entries=new Map(),handles=new Map(),originals=new Map(),promiseOriginals=new Map();
 let error,value,violation,failed=false,synchronous=false,active=true;
 const replace=(name,fn)=>{originals.set(name,fs[name]);fs[name]=fn;};
 const refuse=(message='unadmitted startup service mutation')=>{violation??=Error(message);throw violation;};
 const check=condition=>{if(!condition)refuse();};
 const open=fs.openSync,close=fs.closeSync,sync=fs.fsyncSync;
 startupCaptureActive=true;
 try{
  replace('openSync',(p,flags,...args)=>{
   check(active);
   if(paths.includes(p)){
    check(synchronous);
    if(entries.has(p)||flags!=='wx'||(p===paths[1]&&!entries.get(paths[0])?.closed))refuse('exclusive startup diagnostic');
    let parent=dirname(p);while(!fs.existsSync(parent))parent=dirname(parent);
    assert.equal(fs.realpathSync(parent),parent,'canonical startup diagnostic parent');
    try{fs.lstatSync(p);refuse('startup output already exists: '+p);}catch(e){if(e.code!=='ENOENT')throw e;}
    const entry={path:p,fd:Symbol('startup diagnostic'),closed:false};entries.set(p,entry);handles.set(entry.fd,entry);return entry.fd;
   }
   if(flags==='r'||flags==='rs'||flags===fs.constants.O_RDONLY)return open(p,flags,...args);
   return refuse();
  });
  replace('writeFileSync',(p,b)=>{
   const entry=handles.get(p);check(active&&synchronous&&entry&&!entry.closed&&entry.raw===undefined);
   if(!Buffer.isBuffer(b)||b.length>=16*MiB)refuse('startup diagnostic serialized limit');
   entry.raw=Buffer.from(b);
  });
  replace('fsyncSync',p=>{check(active);const entry=handles.get(p);if(entry)check(synchronous&&!entry.closed);else sync(p);});
  replace('closeSync',p=>{check(active);const entry=handles.get(p);if(entry){check(synchronous&&!entry.closed);entry.closed=true;}else close(p);});
  for(const name of ['appendFile','write','writev','mkdir','mkdtemp','rename','rm','rmdir','unlink','truncate','ftruncate','copyFile','cp','link','symlink','chmod','fchmod','chown','fchown','lchown','utimes','futimes','lutimes']){
   for(const suffix of ['','Sync'])if(fs[name+suffix])replace(name+suffix,()=>refuse());
   if(fs.promises[name]){promiseOriginals.set(name,fs.promises[name]);fs.promises[name]=()=>refuse();}
  }
  for(const name of ['open','writeFile','createWriteStream'])replace(name,()=>refuse());
  for(const name of ['open','writeFile']){promiseOriginals.set(name,fs.promises[name]);fs.promises[name]=()=>refuse();}
  let pending;try{synchronous=true;pending=prepare();}finally{synchronous=false;}
  value=await pending;
 }catch(e){failed=true;error=e;}finally{
  active=false;
  for(const [name,fn]of originals)fs[name]=fn;for(const [name,fn]of promiseOriginals)fs.promises[name]=fn;
  startupCaptureActive=false;
 }
 const diagnostics=[...entries.values()].filter(e=>e.raw!==undefined).map(e=>[e.path,e.raw]);
 const incomplete=[...entries.values()].some(e=>!e.closed||e.raw===undefined);
 // Keep the original helper exception (including allocationAttempt/cause) and
 // every bounded buffer even when a later write violates the capture policy.
 if(!failed&&(violation||incomplete)){failed=true;error=violation??Error("startup diagnostic must be written and closed");}
 // Metadata is a compatibility convenience, never the failure transport.
 // Frozen/read-only errors and primitive rejections retain their exact identity.
 if(failed){
  try{if(error!==null&&(typeof error==="object"||typeof error==="function"))error.startupDiagnostics=diagnostics;}catch{}
  // Notify after fs restoration, including when policy requires a rejection.
  // An observer cannot replace the first reason by throwing its own error.
  try{onFailure?.({failed,error,diagnostics});}catch{}
 }
 if(violation||incomplete)throw error;
 return {value,raw:entries.get(path)?.raw,failed,error,diagnostics};
}
const fixedReservations=Object.freeze([
 ['host-qualification/calibration.process.json',MiB],
 ['host-qualification/calibration.stdout.log',4*MiB],['host-qualification/calibration.stderr.log',4*MiB],
 ['host-qualification/calibration-proof.json',4*MiB],['host-qualification/operator-outcome.json',8*MiB],
 ['live-active-capacity.json',MiB],['live-active-capacity.json.tmp',MiB],
 ['export-budget.json',4096],['allocation-final.json',MiB],
 ['host-qualification/calibration-start.json',producerReceiptLimits.start],['host-qualification/calibration.json',producerReceiptLimits.result],
 ...Array.from({length:8},(_,n)=>[`host-qualification/suite-${n}-execution.json`,producerReceiptLimits.execution])
].map(Object.freeze));
// A numerically valid but smaller budget cannot cover even the mandatory
// receipts. Actual admission adds existing operator files, caller reservations,
// the exact source manifest and directory growth on top of this lower bound.
export const minimumExternalOverhead=fixedReservations.reduce((n,[,bytes])=>n+roundAllocation(bytes),0);
const relative=p=>typeof p==='string'&&p.length<=512&&!p.includes('\\')&&!p.includes('\0')&&p.split('/').every(x=>x&&x!=='.'&&x!=='..');
export function boundedJSON(value,maxBytes,label){
 assert(Number.isSafeInteger(maxBytes)&&maxBytes>0&&maxBytes<32*MiB,'finite receipt bound');
 const chunks=[],ancestors=new Set();let bytes=0,nodes=0;
 const append=s=>{const b=Buffer.from(s);bytes+=b.length;assert(bytes<=maxBytes,label+' serialized receipt limit; source must remain owned');chunks.push(b);};
 const string=s=>{assert(s.length<=maxBytes-bytes,label+' string bound');append(JSON.stringify(s));};
 function emit(v,depth){
  assert(depth<=64&&++nodes<=1000000,label+' serialization structure bound');
  if(v===null){append('null');return;}
  if(typeof v==='string'){string(v);return;}
  if(typeof v==='boolean'||typeof v==='number'){append(JSON.stringify(v));return;}
  assert(v&&typeof v==='object'&&!ancestors.has(v),label+' JSON value/cycle');
  assert(!v.toJSON,'explicit plain receipt values required');ancestors.add(v);
  if(Array.isArray(v)){append('[');for(let i=0;i<v.length;i++){if(i)append(',');emit(v[i]===undefined?null:v[i],depth+1);}append(']');}
  else {assert(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null,label+' plain receipt object');append('{');let first=true;
   for(const key of Object.keys(v)){if(v[key]===undefined)continue;if(!first)append(',');first=false;string(key);append(':');emit(v[key],depth+1);}append('}');}
  ancestors.delete(v);
 }emit(value,0);append('\n');return Buffer.concat(chunks,bytes);
}
// The two raw logs are already retained independently. A large process record
// refers to those exact bytes. Keep small and historical JSON byte-compatible.
const streams = ['stdout','stderr'];
export function packProcessReceipt(record) {
 const original = boundedJSON(record, processReceiptLimit, 'process');
 const template = {...record}, refs = {};
 let total = 0;
 for (const name of streams) {
  const raw = Buffer.from(record[name+'Base64'], 'base64');
  assert.equal(raw.toString('base64'), record[name+'Base64'], 'process log encoding');
  assert.equal(raw.toString('utf8'), record[name], 'process log text');
  total += raw.length;
  refs[name] = {bytes:raw.length, sha256:sha256(raw)};
  template[name] = template[name+'Base64'] = null;
 }
 assert(total <= 4*MiB, 'combined process capture bound');
 if (original.length <= MiB) return original;
 return boundedJSON({encoding:'calibration-process-log-refs-v1', template, refs,
  bytes:original.length, sha256:sha256(original)}, MiB, 'process metadata');
}
export function readProcessReceipt(raw, readLog) {
 assert(Buffer.isBuffer(raw) && raw.length <= processReceiptLimit, 'process receipt bound');
 const value = JSON.parse(raw);
 if (!Object.hasOwn(value, 'encoding')) {
  let total=0;
  for(const name of streams){
   const bytes=Buffer.from(value[name+'Base64'],'base64');total+=bytes.length;
   assert(total<=4*MiB && bytes.toString('base64')===value[name+'Base64'] && bytes.toString('utf8')===value[name],'legacy process log binding');
   assert(readLog('calibration.'+name+'.log',bytes.length).equals(bytes),'legacy process log readback');
  }
  return raw;
 }
 assert.equal(value.encoding, 'calibration-process-log-refs-v1');
 assert(raw.length <= MiB && Number.isSafeInteger(value.bytes) && value.bytes > 0 && value.bytes <= processReceiptLimit);
 const record = value.template;
 let total = 0;
 for (const name of streams) {
  const ref = value.refs[name];
  assert(Number.isSafeInteger(ref.bytes) && ref.bytes >= 0 && (total += ref.bytes) <= 4*MiB);
  assert.equal(record[name], null); assert.equal(record[name+'Base64'], null);
  const log = readLog('calibration.'+name+'.log', ref.bytes);
  assert(Buffer.isBuffer(log) && log.length === ref.bytes && sha256(log) === ref.sha256, 'process log readback');
  record[name] = log.toString('utf8'); record[name+'Base64'] = log.toString('base64');
 }
 const restored = boundedJSON(record, value.bytes, 'restored process');
 assert.equal(restored.length, value.bytes); assert.equal(sha256(restored), value.sha256, 'process identity');
 return restored;
}
export function producerReceiptLimit(path){
 if(path==='calibration-start.json')return producerReceiptLimits.start;
 if(path==='calibration.json')return producerReceiptLimits.result;
 assert(/^suite-[0-7]-execution\.json$/.test(path),'unknown producer receipt');return producerReceiptLimits.execution;
}
export function validateExportBudget(value,outputRoot){
 assert.deepEqual(Object.keys(value).sort(),['exportOverheadBytes','outputRoot','purpose','schemaVersion','sha256']);
 const {sha256:digest,...body}=value;
 assert.equal(digest,sha256(Buffer.from(JSON.stringify(body))),'export budget authentication');
 assert([1,2].includes(body.schemaVersion));assert.equal(body.purpose,'COMPLETE_OPERATOR_EXPORT_WITH_SOURCE_CUSTODY');
 assert.equal(body.outputRoot,resolve(outputRoot),'export budget output binding');
 assert(Number.isSafeInteger(body.exportOverheadBytes)&&body.exportOverheadBytes>=minimumExternalOverhead&&body.exportOverheadBytes<=exportLimit,'finite external export budget covering mandatory receipts');
 return Object.freeze({...value});
}
export function readExportBudget(path,digest,outputRoot){
 assert.match(digest??'',/^[a-f0-9]{64}$/,'export budget digest required');
 const st=fs.lstatSync(path);assert(st.isFile()&&st.nlink===1&&st.size<=4096,'export budget regular bounded file');
 const raw=fs.readFileSync(path);assert.equal(sha256(raw),digest,'export budget file authentication');
 return validateExportBudget(JSON.parse(raw),outputRoot);
}
function identity(p){const s=fs.lstatSync(p);return {dev:s.dev,ino:s.ino};}
function fileDigest(path){const h=createHash('sha256'),fd=fs.openSync(path,'r'),buffer=Buffer.alloc(MiB);try{let n;while((n=fs.readSync(fd,buffer,0,buffer.length,null))>0)h.update(buffer.subarray(0,n));}finally{fs.closeSync(fd);}return h.digest('hex');}
function sourceInventory(path){
 const rows=[];
 function walk(p,rel){const s=fs.lstatSync(p);assert(s.isDirectory()||s.isFile(),'source-only input must be physical');
  assert(s.isDirectory()||s.nlink===1,'source-only hardlink');
  rows.push({path:rel,...identity(p),bytes:s.size,sha256:s.isFile()?fileDigest(p):null});
  assert(rows.length<=100000,'source-only inventory bound');
  if(s.isDirectory())for(const n of fs.readdirSync(p).sort())walk(join(p,n),rel+'/'+n);
 }walk(path,'.');return rows;
}
export function sourceOnlyBinding(here,name){
 assert(relative(name)&&!name.includes('/'),'source-only direct child');
 assert(name==='inherited'||name.endsWith('.mjs')||['operator-limits.json','operator-deadline-inputs.json'].includes(name),'not a source-only dependency name');
 const entries=sourceInventory(join(here,name));return {name,sha256:sha256(Buffer.from(JSON.stringify(entries))),entries};
}
// Every unknown file is exportable. Exclusions are explicit frozen dependencies
// and the separately charged owned live image, never a list of desired outputs.
export function createOperatorAllocation({here,output,sourceOnly=[],activeIdentity,callerFiles}){
 here=resolve(here);output=resolve(output);
 assert.equal(fs.realpathSync(here),here,'canonical operator root');
 let ancestor=output;while(!fs.existsSync(ancestor))ancestor=dirname(ancestor);
 assert.equal(fs.realpathSync(ancestor),ancestor,'canonical source ancestors required');
 assert(!output.startsWith(here+'/')&&!here.startsWith(output+'/')&&here!==output,'disjoint source/export roots required');
 assert(Array.isArray(callerFiles)&&callerFiles.length>0&&callerFiles.length<=128,'bounded caller terminal/result/final manifest contract required');
 const excluded=new Map();
 for(const entry of sourceOnly){assert(!excluded.has(entry.name),'duplicate source-only binding');assert.deepEqual(sourceOnlyBinding(here,entry.name),entry,'source-only binding changed');excluded.set(entry.name,entry);}
 if(fs.existsSync(join(here,'active'))){assert(fs.lstatSync(join(here,'active')).isDirectory(),'physical active root required');assert.deepEqual(identity(join(here,'active')),activeIdentity,'owned live image root identity required');excluded.set('active',{identity:activeIdentity});}
 const unit=Math.max(4096,fs.statfsSync(here).bsize),round=n=>roundAllocation(n,unit);
 const rootIdentity=identity(here),future=new Map(),proofRoot=join(here,'host-qualification');
 const add=(path,maxBytes)=>{assert(relative(path)&&!future.has(path),'unique relative reservation path');assert(![...future.keys()].some(p=>p.startsWith(path+'/')||path.startsWith(p+'/')),'overlapping future paths');assert(Number.isSafeInteger(maxBytes)&&maxBytes>0&&maxBytes<32*MiB,'bounded future receipt');assert(!excluded.has(path.split('/')[0]),'export reservation overlaps source-only dependency');future.set(path,maxBytes);};
 for(const [path,maxBytes] of fixedReservations)add(path,maxBytes);
 for(const [path,maxBytes] of Object.entries(startupReceiptLimits))add(path,maxBytes);
 for(const e of callerFiles)add(e.path,e.maxBytes);
 assert(callerFiles.some(e=>e.role==='terminal')&&callerFiles.some(e=>e.role==='result')&&callerFiles.some(e=>e.role==='manifest'),'caller terminal, result and final manifest required');
 let sealed=false, monitorClosed=false, source=null;
 const stages=[],packingBounds=[], transfers=new Map(), settled=new Map(), writing=new Set();
 let highWaterBytes=0, transferOverlapBytes=0;
 const preparedStartup=new Map();
 function checkExclusions(){assert.deepEqual(identity(here),rootIdentity,'operator root replaced');for(const [name,e]of excluded){
  if(name==='active')assert.deepEqual(identity(join(here,name)),e.identity,'active root replaced');
  else assert.deepEqual(sourceOnlyBinding(here,name),e,'source-only input changed');
 }}
 function roots(){checkExclusions();return fs.readdirSync(here).sort().filter(n=>!excluded.has(n)).map(n=>join(here,n));}
 // Once the source closes, even an already-full destination needs an exact
 // current charge in the refusal. Inventory metadata with the export walk's
 // inode, file and entry bounds; measure() enforces the combined byte limit.
 function base(){
  const paths=roots(),root=fs.lstatSync(here),seen=new Set();
  const directoryBytes=Math.max(unit,round(root.size),root.blocks*512);
  let chargedBytes=directoryBytes,logicalBytes=0,allocatedBytes=0,files=0,directories=0;
  function walk(path,parentDevice,parentUnit){
   const st=fs.lstatSync(path),id=st.dev+':'+st.ino;
   assert(st.isDirectory()||st.isFile(),'export regular file or directory required');
   assert(!seen.has(id),'overlapping export roots or hardlinks');seen.add(id);
   assert(seen.size<=100000,'export entry reservation');
   const allocationUnit=st.dev===parentDevice?parentUnit:Math.max(4096,fs.statfsSync(path).bsize);
   allocatedBytes+=st.blocks*512;
   chargedBytes+=Math.max(st.isDirectory()?allocationUnit:0,roundAllocation(st.size,allocationUnit),st.blocks*512);
   if(!source)assert(chargedBytes<=exportLimit,'combined calibration/operator export reservation');
   if(st.isDirectory()){
    directories++;
    for(const name of fs.readdirSync(path))walk(join(path,name),st.dev,allocationUnit);
   }else{
    assert(st.nlink===1&&st.size<32*MiB,'export per-file reservation');files++;logicalBytes+=st.size;
   }
  }
  for(const path of paths)walk(path,null,unit);
  return {chargedBytes,files,directories,logicalBytes,allocatedBytes,directoryBytes,roots:paths};
 }
 function receiptIdentity(path) {
  const st=fs.lstatSync(join(here,path));assert(st.isFile()&&st.nlink===1,'settled receipt inode');
  return [st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs];
 }
 function destinationProofUnit(){return fs.existsSync(proofRoot)?Math.max(4096,fs.statfsSync(proofRoot).bsize):unit;}
 function outstanding(reservations=future,copies=transfers) {
  const byProducer={},missingDirs=new Set();
  const proofUnit=destinationProofUnit();
  const units=new Map([['.',unit],['host-qualification',proofUnit]]);
  function directoryUnit(dir){
   if(!units.has(dir)){
    const absolute=join(here,dir);
    units.set(dir,fs.existsSync(absolute)?Math.max(4096,fs.statfsSync(absolute).bsize):directoryUnit(dirname(dir)));
   }
   return units.get(dir);
  }
  const copyBytesByAllocationUnit={};
  let proofFileBytes=0,missingProofFileBytes=0,peakStagedFileBytes=0,stagingEntryBytes=0,directoryGrowthBytes=0;
  for(const [path,max] of reservations) {
   if(monitorClosed && ['live-active-capacity.json','live-active-capacity.json.tmp'].includes(path))continue;
   if(settled.has(path)){assert.deepEqual(receiptIdentity(path),settled.get(path),'settled receipt changed: '+path);continue;}
   const target=join(here,path),fileUnit=directoryUnit(dirname(path)),fileCharge=roundAllocation(max,fileUnit);
   const exists=fs.existsSync(target);let existing=0;
   if(exists) {
    const st=fs.lstatSync(target);
    assert(st.isFile()&&st.nlink===1&&st.size<=max,'existing reserved receipt exceeds bound: '+path);
    if(writing.has(path)||path==='live-active-capacity.json')existing=Math.max(roundAllocation(st.size,fileUnit),st.blocks*512);
   }
   const copy=copies.has(path);
   if(copy){
    proofFileBytes+=fileCharge;
    if(!exists){
     missingProofFileBytes+=fileCharge;
     copyBytesByAllocationUnit[fileUnit]=(copyBytesByAllocationUnit[fileUnit]??0)+fileCharge;
    }
    peakStagedFileBytes=Math.max(peakStagedFileBytes,fileCharge);
    stagingEntryBytes=Math.max(stagingEntryBytes,fileUnit);
   }
   const producer=copy?'proof-copy':path;
   byProducer[producer]=(byProducer[producer]??0)+Math.max(0,fileCharge-existing);
   if(max===0&&!copy)continue;
   directoryGrowthBytes+=fileUnit;
   for(let d=dirname(path);d!=='.';d=dirname(d))if(!fs.existsSync(join(here,d)))missingDirs.add(d);
  }
  if(copies.size)for(const dir of source.directories) {
   const path=join('host-qualification',dir.path);
   if(!fs.existsSync(join(here,path)))missingDirs.add(path);
  }
  for(const path of missingDirs)directoryGrowthBytes+=directoryUnit(path);
  // Serial publication stages the reserved payload in the final directory.
  // linkSync adds a name for that same inode. Leftover inodes are in base().
  directoryGrowthBytes+=stagingEntryBytes;
  const reservedBytes=Object.values(byProducer).reduce((a,b)=>a+b,directoryGrowthBytes);
  return {byProducer,directoryGrowthBytes,proofFileBytes,missingProofFileBytes,stagingEntryBytes,peakStagedFileBytes,proofUnit,copyBytesByAllocationUnit,reservedBytes};
 }
 // Replace producer maxima with exact copy obligations on a private map. The
 // same projection explains an earlier stop at the closed-source stage without
 // weakening that stage's existing guard or admitting any destinations.
 function proofReservations(copies) {
  const reservations=new Map(future);
  for(const [path,file] of copies)reservations.set(path,file.bytes);
  for(let i=0;i<8;i++){
   const path=`host-qualification/suite-${i}-execution.json`;
   if(!copies.has(path))reservations.delete(path);
  }
  return reservations;
 }
 function closedCopies(){return new Map(source.files.map(file=>['host-qualification/'+file.path,file]));}
 function refuseProofCapacity(destination,currentStageRequiredBytes,remaining){
  const {proofFileBytes,missingProofFileBytes,stagingEntryBytes,peakStagedFileBytes,reservedBytes}=remaining;
  const outstandingReservationBytes=reservedBytes-missingProofFileBytes-stagingEntryBytes;
  const proofCopyRequiredBytes=destination+source.chargedBytes+reservedBytes;
  const requiredBytes=Math.max(currentStageRequiredBytes,proofCopyRequiredBytes);
  verifyClosedSource();
  const admission={code:'PROOF_COPY_CAPACITY',stage:transfers.size?'proof-copy':'closed-source',
   provenance:{sourceRoot:output,destinationRoot:proofRoot,destinationChargeRoot:here,
    retainedSource:'closed calibrationProofAllocation inventory, reverified',
    closedInventorySha256:sha256(Buffer.from(JSON.stringify(source))),
    incrementalDestination:'absent independent regular file lengths rounded per file at destination',
    destinationCharge:'current export inventory including retained staging files',
    reservations:'prospective ledger including producer maxima and directory growth',
    staging:'serial publishExclusive temporary inode linked to final name; staged payload included in proof files'},
   retainedSourceChargeBytes:source.chargedBytes,incrementalDestinationPhysicalLowerBoundBytes:missingProofFileBytes,
   unsettledExistingCopyReservationBytes:proofFileBytes-missingProofFileBytes,
   currentDestinationChargeBytes:destination,stagingEntryBytes,peakStagedFileBytesIncludedInCopy:peakStagedFileBytes,
   outstandingReservationBytes,allocationUnitBytes:remaining.proofUnit,copyBytesByAllocationUnit:remaining.copyBytesByAllocationUnit,
   currentStageReservationBytes:currentStageRequiredBytes-destination-source.chargedBytes,
   availableForProofFilesBytes:Math.max(0,exportLimit-source.chargedBytes-destination-outstandingReservationBytes-stagingEntryBytes),
   currentStageRequiredBytes,proofCopyRequiredBytes,requiredBytes,limitBytes:exportLimit,deficitBytes:requiredBytes-exportLimit,
   sourcePreserved:true,cleanupAuthorized:false};
  throw Object.assign(Error('combined calibration/operator export reservation: '+JSON.stringify(admission)),{code:admission.code,admission});
 }
 function measure(reserve=true) {
  const measured=base(), remaining=reserve?outstanding():{byProducer:{},directoryGrowthBytes:0,reservedBytes:0};
  const sourceProofBytes=source?.chargedBytes??0;
  const chargedBytes=measured.chargedBytes+sourceProofBytes+remaining.reservedBytes;
  if(chargedBytes>exportLimit && source && reserve){
   if(transfers.size)refuseProofCapacity(measured.chargedBytes,chargedBytes,remaining);
   const copies=closedCopies();
   refuseProofCapacity(measured.chargedBytes,chargedBytes,outstanding(proofReservations(copies),copies));
  }
  assert(chargedBytes<=exportLimit,'combined calibration/operator export reservation: '+JSON.stringify({destination:measured.chargedBytes,source:sourceProofBytes,outstanding:remaining.reservedBytes,chargedBytes,limit:exportLimit}));
  highWaterBytes=Math.max(highWaterBytes,chargedBytes);
  return {...measured,destinationChargedBytes:measured.chargedBytes,sourceProofBytes,...remaining,chargedBytes,limit:exportLimit};
 }
 function stage(name) {
  const {destinationChargedBytes,sourceProofBytes,reservedBytes,directoryGrowthBytes,byProducer,chargedBytes}=measure();
  stages.push({stage:name,destinationChargedBytes,sourceProofBytes,reservedBytes,directoryGrowthBytes,byProducer,chargedBytes,transferOverlapBytes:name==='before-proof-copy'?transferOverlapBytes:0});
 }
 function recordPackingBounds(rows,destinationBound,manifestLimit) {
  assert(Array.isArray(rows)&&rows.length<=9,'bounded calibration pack forecasts');
  for(const row of rows){
   for(const n of Object.values(row))assert(Number.isSafeInteger(n)&&n>=0,'pack reservation operand');
   assert([destinationBound,destinationBound+manifestLimit].includes(row.exportOverheadBytes),'pack destination budget');
   assert.equal(row.sourceProofBound,row.objectBytes+row.directoryBytes+row.sourceReceiptBytes);
   assert.equal(row.simultaneousBound,row.sourceProofBound+row.exportOverheadBytes);
   assert.equal(row.limit,exportLimit);assert(row.simultaneousBound<=exportLimit,'pack reservation exceeded');
   packingBounds.push({...row});highWaterBytes=Math.max(highWaterBytes,row.simultaneousBound);
  }
 }
 function observeClosedSource(supervision) {
  assert(!source && supervision?.cleanupConfirmed,'calibration producer still owns proof');
  source=closedInventory();
  stage('after-calibration');
 }
 // Once the producer is quiescent, bind each destination obligation to a
 // particular source snapshot. Both physical copies remain charged throughout.
 function admitProofCopies() {
  assert(source && !transfers.size,'closed proof source required');
  const prior=new Map(future);
  verifyClosedSource();
  try {
   const proofUnit=destinationProofUnit();
   assert(source.files.some(e=>e.path==='calibration.json'),'sealed calibration result required');
   verifyProofDirectories();
   for(const [path,file] of closedCopies()) {
    assert(!present(join(here,path)),'proof destination already exists: '+path);
    if(future.has(path)){
     assert(file.bytes<=producerReceiptLimit(file.path),'producer receipt bound');
     transferOverlapBytes+=roundAllocation(file.bytes,proofUnit);
    }
    else assert(file.path.startsWith('chunks/')||file.path.startsWith('manifests/'),'unexpected proof source: '+file.path);
    transfers.set(path,file);
   }
   const reservations=proofReservations(transfers);
   future.clear();for(const [p,n] of reservations)future.set(p,n);
   stage('before-proof-copy');
  }catch(error){future.clear();for(const [p,n] of prior)future.set(p,n);transfers.clear();transferOverlapBytes=0;throw error;}
 }
 function verifyProofDirectories(){
  for(const dir of source.directories){
   assert(['','chunks','manifests'].includes(dir.path),'unexpected proof directory');
   const st=fs.lstatSync(join(proofRoot,dir.path),{throwIfNoEntry:false});
   assert(!st||st.isDirectory(),'proof destination directory');
  }
 }
 function copyProof() {
  assert(transfers.size && !sealed,'admitted proof copy required');
  verifyClosedSource();measure();verifyProofDirectories();
  // A retry may find a published name from a previous attempt. Authenticate
  // every existing target before modifying even an earlier, missing sibling.
  for(const [path,file] of transfers){
   const target=join(here,path);
   if(present(target))assert.equal(sha256(readRetainedFile(target,{maxBytes:file.bytes})),file.sha256,'proof destination readback');
  }
  for(const dir of source.directories){
   const path=join(here,'host-qualification',dir.path);
   fs.mkdirSync(path,{recursive:true,mode:0o700});assert(fs.lstatSync(path).isDirectory(),'proof destination directory');
  }
  for(const [path,file] of transfers){
   const raw=readRetainedFile(join(output,file.path),{maxBytes:file.bytes});
   assert.equal(sha256(raw),file.sha256,'proof changed before copy');
   if(!settled.has(path)&&!fs.existsSync(join(here,path))){
    // An interrupted staging file remains measured on retry. Publication to
    // the canonical name is exclusive and never overwrites existing evidence.
    measure();publishExclusive(here,path,raw);
   }
   const target=join(here,path);
   assert(readRetainedFile(target,{maxBytes:file.bytes}).equals(raw),'proof destination readback');
   settled.set(path,receiptIdentity(path));measure();
  }
  verifyClosedSource();
  return source.files.map(({path,bytes,sha256})=>({path,bytes,sha256}));
 }
 function closedInventory(){
  const inventory=calibrationProofAllocation(output);
  for(const entries of [inventory.files,inventory.directories])
   for(const entry of entries)entry.mode=fs.lstatSync(join(output,entry.path)).mode;
  return inventory;
 }
 function verifyClosedSource() {
  if(source)assert.deepEqual(closedInventory(),source,'retained proof source changed');
 }
 function write(path,raw){
  assert(!sealed&&!monitorClosed,'export is sealed');assert(future.has(path),'unreserved final write: '+path);
  assert(Buffer.isBuffer(raw)&&raw.length<=future.get(path),'bounded export write: '+path);
  assert(!transfers.has(path),'proof transfer requires authenticated copy');
  if(preparedStartup.has(path))assert(raw.equals(preparedStartup.get(path)),'prepared startup bytes changed: '+path);
  measure();const target=join(here,path);fs.mkdirSync(dirname(target),{recursive:true,mode:0o700});
  let fd,owner;
  try{
   fd=fs.openSync(target,"wx",0o600);writing.add(path);
   let failed=false,firstError;
   try{owner=fs.fstatSync(fd);fs.writeFileSync(fd,raw);fs.fsyncSync(fd);}
   catch(error){failed=true;firstError=error;}
   try{fs.closeSync(fd);}catch(error){if(!failed){failed=true;firstError=error;}}
   if(failed)throw firstError;
   assert(fs.readFileSync(target).equals(raw),"export write readback");measure();
  }catch(error){
   // Only the exclusive inode created for prepared startup bytes is disposable.
   // Keep earlier diagnostics and every foreign/original file; never mask I/O.
   if(preparedStartup.has(path)&&owner)try{
    const current=fs.lstatSync(target);
    if(current.isFile()&&current.nlink===1&&current.dev===owner.dev&&current.ino===owner.ino)fs.unlinkSync(target);
   }catch{}
   throw error;
  }finally{writing.delete(path);}
  if(!['live-active-capacity.json','live-active-capacity.json.tmp'].includes(path)){future.set(path,raw.length);settled.set(path,receiptIdentity(path));}
  preparedStartup.delete(path);
 }
 return {here,output,future,roots,measure,write,stage,recordPackingBounds,observeClosedSource,admitProofCopies,copyProof,verifyClosedSource,
  admitStartup(receipts,{diagnosticsOnly=false,sourceManifest}={}){
   const prepared=new Map(receipts);assert.equal(prepared.size,receipts.length,'unique startup receipts');
   // Budget and initial capacity are exclusive startup writes too. Their
   // fixed reservations remain intact; reject collisions before publication.
   for(const p of [...Object.keys(startupReceiptLimits),'export-budget.json','live-active-capacity.json'])
    assert(!fs.existsSync(join(here,p)),'startup output already exists: '+p);
   for(const [p,max]of Object.entries(startupReceiptLimits)){
    const raw=prepared.get(p);
    assert(Buffer.isBuffer(raw)||((diagnosticsOnly||startupDiagnosticPaths.includes(p))&&raw===undefined),'complete startup receipts');
    assert(!raw||raw.length<=max,'bounded startup receipt');
   }
   assert([...prepared.keys()].every(p=>Object.hasOwn(startupReceiptLimits,p)&&(!diagnosticsOnly||startupDiagnosticPaths.includes(p))),'only startup receipts');
   const prior=new Map(future);
   const sourcePath='host-qualification/source-manifest.json.gz';
   if(sourceManifest!==undefined){
    assert(Buffer.isBuffer(sourceManifest)&&sourceManifest.length>0&&sourceManifest.length<32*MiB,'bounded prepared source manifest');
    assert(!fs.existsSync(join(here,sourcePath)),'startup output already exists: '+sourcePath);
   }
   try{
    if(sourceManifest!==undefined)add(sourcePath,sourceManifest.length);
    for(const p of Object.keys(startupReceiptLimits))future.set(p,prepared.get(p)?.length??0);
    measure();
   }catch(e){future.clear();for(const [p,n]of prior)future.set(p,n);throw e;}
   // Keep the admitted bytes, not a later reserialization or mutable caller buffer.
   for(const [p,raw]of prepared)preparedStartup.set(p,Buffer.from(raw));
   if(sourceManifest!==undefined)preparedStartup.set(sourcePath,Buffer.from(sourceManifest));
  },
  reserveSourceManifest(bytes){add('host-qualification/source-manifest.json.gz',bytes);},
  budget(){const body={schemaVersion:2,purpose:'COMPLETE_OPERATOR_EXPORT_WITH_SOURCE_CUSTODY',outputRoot:output,exportOverheadBytes:measure().chargedBytes};
   const value={...body,sha256:sha256(Buffer.from(JSON.stringify(body)))};validateExportBudget(value,output);return value;},
  finalize(){
   for(const e of callerFiles)assert(fs.existsSync(join(here,e.path)),'missing caller final write: '+e.path);
   verifyClosedSource();
   if(source){
    for(const [path,max] of future)if(max>0&&!['live-active-capacity.json','live-active-capacity.json.tmp','allocation-final.json'].includes(path))
     assert(settled.has(path),'unfinished receipt producer: '+path);
    assert(!fs.existsSync(join(here,'live-active-capacity.json.tmp')),'unfinished capacity journal');
    monitorClosed=true;
   }
   stage('finalization');
   // Preallocate the receipt itself at its exact reserved maximum. Its final
   // serialization replaces these bytes in the SAME inode with identical size;
   // thus the persisted post-final measurement includes its own allocation.
   const target=join(here,'allocation-final.json'),fd=fs.openSync(target,'wx',0o600);
   let after;
   try{
    fs.writeFileSync(fd,Buffer.alloc(MiB,32));fs.fsyncSync(fd);
    after=measure(false);
    function collect(){const entries=[];function inventory(p){const st=fs.lstatSync(p),path=p.slice(here.length+1);assert(relative(path),'bounded export manifest path');
     if(p===target)return;
     entries.push({path,...identity(p),mode:st.mode,mtimeMs:st.mtimeMs,ctimeMs:st.ctimeMs,type:st.isDirectory()?'directory':'file',bytes:st.size,allocatedBytes:st.blocks*512,
      ...(st.isFile()?{sha256:fileDigest(p)}:{})});assert(entries.length<=100000,'final inventory bound');
     if(st.isDirectory())for(const n of fs.readdirSync(p).sort())inventory(join(p,n));
    }for(const p of roots())inventory(p);return entries;}
    const entries=collect();
    const raw=boundedJSON({schemaVersion:1,purpose:'COMPLETE_DISJOINT_FINAL_EXPORT_NOT_APPROVAL',afterFinalWrites:after,stages,packingBounds,highWaterBytes,entries,
     self:{path:'allocation-final.json',bytes:MiB,hash:'returned by adapter; no recursive self hash'},
     sourcePreserved:true,cleanupAuthorized:false,formalEnterpriseAcceptance:false},MiB,'allocation');
    const padded=Buffer.alloc(MiB,32);raw.copy(padded);assert.equal(fs.writeSync(fd,padded,0,padded.length,0),padded.length,'final receipt short write');fs.fsyncSync(fd);
    assert(fs.readFileSync(target).equals(padded),'final receipt readback');
    assert.deepEqual(measure(false),after,'allocation changed during final receipt write');
    assert.deepEqual(collect(),entries,'export identities or bytes changed during final receipt write');
   }finally{fs.closeSync(fd);}
   sealed=true;return {receipt:'allocation-final.json',sha256:sha256(fs.readFileSync(target)),afterFinalWrites:after,stages,packingBounds,highWaterBytes,sourcePreserved:true,cleanupAuthorized:false};
  }};
}
