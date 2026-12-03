import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,dirname,relative,resolve,isAbsolute} from 'node:path';
import {gzipSync,gunzipSync} from 'node:zlib';
import {randomUUID} from 'node:crypto';
import {hash,confined} from './evidence.mjs';
import {readCapacityLedger,validateReservations,remainingWorkload} from './capacity-ledger.mjs';
import {currentContracts} from './fresh-plan.mjs';
import {readCapacityCalibration} from './capacity-calibration.mjs';
import {readRetainedFile} from './retained-file.mjs';
import {readSourceStorage,decodeSourceStorage} from '../native-controls/source-storage.mjs';
const GiB=1024**3,MiB=1024**2;
export const capacityPolicy=Object.freeze({activeLimit:20*GiB,historicalLimit:10*GiB,hotLimit:8*GiB,engineeringLimit:768*MiB,
 exportLimit:128*MiB,coldLimit:44*GiB,physicalReserve:4*GiB,hotHighWater:6*GiB,workingReserve:2*GiB,records:5149});
function size(n,label){assert(Number.isSafeInteger(n)&&n>=0,`invalid ${label}`);return n;}
// Pure arithmetic is shared by inspection and admission; measurements are never
// silently filled with targets. Missing observations refuse launch.
export function forecastCapacity(m){
 for(const k of ['historicalActive','hotCapacity','engineeringCapacity','exportCapacity','otherActive','coldUsed','physicalAvailable',
 'physicalOutstanding','remainingRecords','measuredRecordUpperBound','uniqueSourceReserve','hotUsed','nextWorkingBytes','failureReserve'])size(m[k],k);
 assert(m.remainingRecords<=capacityPolicy.records,'unreviewed record budget');
 assert(m.measuredRecordUpperBound>0,'actual B00 record measurement required');
 assert(m.failureReserve>=MiB,'emergency failure reserve required');
 const active=m.historicalActive+m.hotCapacity+m.engineeringCapacity+m.exportCapacity+m.otherActive;
 const coldForecast=m.coldUsed+m.remainingRecords*m.measuredRecordUpperBound+m.uniqueSourceReserve;
 const reasons=[];
 if(active>capacityPolicy.activeLimit)reasons.push('aggregate active records/reservations exceed 20 GiB');
 if(m.historicalActive>capacityPolicy.historicalLimit)reasons.push('verified quiescent archival transition still required');
 if(m.hotCapacity>capacityPolicy.hotLimit||m.exportCapacity>capacityPolicy.exportLimit)reasons.push('unreviewed hot/export reservation');
 if(coldForecast>capacityPolicy.coldLimit)reasons.push('whole-run compressed retention forecast exceeds 44 GiB');
 if(m.hotUsed+m.nextWorkingBytes+m.failureReserve>m.hotCapacity)reasons.push('next closure and failure reserve do not fit');
 if(m.physicalAvailable<m.physicalOutstanding+(coldForecast-m.coldUsed)+capacityPolicy.physicalReserve)reasons.push('physical capacity forecast does not fit');
 return {admitted:reasons.length===0,active,coldForecast,reasons,measurements:m};
}
export function assertCapacity(m){const result=forecastCapacity(m);assert(result.admitted,result.reasons.join('; '));return result;}
// The descriptor is bound by independent review; observations still must be read
// from each actual filesystem. Two paths on one device cannot double reserve it.
export function measureDomains(domains){
 const devices=new Set();
 return domains.map(d=>{
  const path=fs.realpathSync(d.path),stat=fs.statSync(path),v=fs.statfsSync(path);
  assert(!devices.has(stat.dev),'duplicate physical domain reservation');devices.add(stat.dev);
  assert.notEqual(stat.dev,fs.statSync(dirname(path)).dev,'domain must be a mounted hard-cap filesystem');
  const actualCapacity=v.blocks*v.bsize;assert(actualCapacity<=d.reservedBytes,'domain exceeds reviewed hard reservation');
  return {...d,path,device:stat.dev,actualCapacity,available:v.bavail*v.bsize};
 });
}
// A signed descriptor selects paths and upper bounds, never favorable current
// usage values. Rewalk live allocation and statfs at every admission boundary.
export function allocatedBytes(paths){
 const seen=new Set(),roots=paths.map(p=>fs.realpathSync(p)).sort();
 for(let n=1;n<roots.length;n++)assert(roots[n]!==roots[n-1]&&!roots[n].startsWith(roots[n-1]+'/'),'overlapping allocation roots');
 function walk(path){
  const st=fs.lstatSync(path);assert(!st.isSymbolicLink(),'allocation symlinks must be resolved in the reviewed descriptor');
  const key=st.dev+':'+st.ino;if(seen.has(key))return 0;seen.add(key);
  let bytes=st.blocks*512;assert(Number.isSafeInteger(bytes),'allocated blocks unavailable');
  if(st.isDirectory())for(const name of fs.readdirSync(path))bytes+=walk(join(path,name));
  return bytes;
 }
 return roots.reduce((n,p)=>n+walk(p),0);
}
export function admitLiveCapacity(root,descriptor,calibrationRoot=root){
 if(descriptor.schemaVersion===3)return admitStageCapacity(root,descriptor,calibrationRoot);
 assert.equal(descriptor.schemaVersion,2,'live capacity ledger schema required');
 assert.equal(descriptor.purpose,'FRESH_LIVE_CAPACITY');
 assert(!('measurements' in descriptor),'caller-supplied usage is not live capacity evidence');
 const domains=measureDomains(descriptor.domains),roles=new Set();
 for(const d of domains){assert(['hot','engineering','export'].includes(d.role),'unknown capacity role');assert(!roles.has(d.role),'duplicate capacity role');roles.add(d.role);}
 assert.deepEqual([...roles].sort(),['engineering','export','hot'],'every live hard reservation must be explicitly accounted');
 assert(domains.find(d=>d.role==='engineering').reservedBytes<=capacityPolicy.engineeringLimit,'unreviewed engineering reservation');
 const hot=domains.find(d=>d.role==='hot');assert(hot&&hot.device===fs.statSync(root).dev,'project is not on the reserved hot domain');
 const calibrationRaw=fs.readFileSync(confined(calibrationRoot,descriptor.calibration.path));
 assert.equal(hash(calibrationRaw),descriptor.calibration.sha256,'calibration changed');
 const calibration=JSON.parse(calibrationRaw);
 assert.equal(calibration.purpose,'ENGINEERING_B00_RETENTION_CALIBRATION');assert.equal(calibration.status,'passed');
 assert(calibration.records.length>0,'empty B00 calibration');
 let measured=0;
 for(const record of calibration.records){
  let size=0;
  for(const e of record.files){const raw=fs.readFileSync(confined(calibrationRoot,e.path));assert.equal(hash(raw),e.sha256);size+=raw.length;}
  measured=Math.max(measured,size);
 }
 assert(measured>0&&measured<=descriptor.recordUpperBound,'calibrated record exceeds reviewed upper bound');
 const physical=fs.statfsSync(fs.realpathSync(descriptor.physicalRoot));
 const m={historicalActive:allocatedBytes(descriptor.historicalPaths),hotCapacity:hot.reservedBytes,
  engineeringCapacity:domains.find(d=>d.role==='engineering')?.reservedBytes??0,
  exportCapacity:domains.find(d=>d.role==='export')?.reservedBytes??0,
  otherActive:allocatedBytes(descriptor.otherActivePaths),coldUsed:allocatedBytes(descriptor.coldPaths),
  physicalAvailable:physical.bavail*physical.bsize,
  physicalOutstanding:domains.reduce((n,d)=>n+Math.max(0,d.reservedBytes-(d.actualCapacity-d.available)),0),
  remainingRecords:capacityPolicy.records,measuredRecordUpperBound:descriptor.recordUpperBound,
  uniqueSourceReserve:descriptor.uniqueSourceReserve,hotUsed:hot.actualCapacity-hot.available,
  nextWorkingBytes:descriptor.nextWorkingBytes,failureReserve:descriptor.failureReserve};
 assert(hot.available>=m.nextWorkingBytes+m.failureReserve,'live hot free space below working/failure reserve');
 return {...assertCapacity(m),domains,calibrationSha256:hash(calibrationRaw)};
}
// Version 2 remains the strict historical contract above. Version 3 admits
// exactly the live stage and counts child allocations only within their parent.
export function admitStageCapacity(root,descriptor,calibrationRoot=root){
 return stageCapacity(root,descriptor,null,null);
}
// Before materialization the destination has no contracts or progress. The
// caller supplies the authenticated portable projection, never a guessed plan
// from the volume parent. All live reservation and calibration checks remain.
export function admitPreparationCapacity(root,descriptor,files,calibrationRoot){
 assert.equal(descriptor.schemaVersion,3,'portable preparation requires stage-aware capacity');
 const raw=files.get('work/enterprise/plan.json');assert(raw,'portable plan absent');
 assert(!files.has('work/enterprise/progress.json'),'preparation cannot import progress');
 return stageCapacity(root,descriptor,decodeSourceStorage(files.get('evidence/fresh-release/source.json')),JSON.parse(raw));
}
// Stage-3 arithmetic is shared with qualification tests; live admission alone
// obtains the measurements from mounts, the ledger and authenticated calibration.
function stageDescriptor(d){
 assert.equal(d.schemaVersion,3);assert.equal(d.purpose,'FRESH_LIVE_CAPACITY');
 assert.equal(d.stage,'REGULAR','regular capacity stage required');
 for(const [key,label] of Object.entries({recordUpperBound:'record upper bound',uniqueSourceReserve:'unique source reserve',
  nextWorkingBytes:'next working bytes',failureReserve:'failure reserve'}))size(d[key],label);
 assert(d.recordUpperBound>0,'positive record upper bound required');
 assert(d.failureReserve>=MiB,'emergency failure reserve required');
}
const safeSum=(values,label)=>size(values.reduce((n,v)=>n+v,0),label);
export function forecastStageCapacity(d,m){
 stageDescriptor(d);
 for(const key of ['historicalActive','otherActive','reserved','hotCapacity','coldUsed','remainingRecords',
  'measuredRecordUpperBound','physicalAvailable','physicalOutstanding','hotAvailable'])size(m[key],key);
 assert(m.hotCapacity>0&&m.measuredRecordUpperBound>0&&m.remainingRecords>0,'positive capacity, calibration and workload required');
 assert(m.hotAvailable<=m.hotCapacity,'available space exceeds hot capacity');
 const active=safeSum([m.historicalActive,m.otherActive,m.reserved],'active capacity total');
 assert(m.historicalActive<=capacityPolicy.historicalLimit,'verified quiescent archival transition still required');
 assert(active<=capacityPolicy.activeLimit,'aggregate active exceeds 20 GiB');
 size(d.recordUpperBound,'record upper bound');
 assert(d.recordUpperBound>=m.measuredRecordUpperBound,'record cap below measured B00');
 assert(d.recordUpperBound>=m.hotCapacity,'BLOCKED_CAPACITY_QUALIFICATION: record bound is below the actual enforced hard domain');
 const records=size(m.remainingRecords*d.recordUpperBound,'remaining record bytes');
 const coldGrowth=safeSum([records,d.uniqueSourceReserve],'additional cold bytes');
 const coldForecast=safeSum([m.coldUsed,coldGrowth],'total cold bytes');
 // The reviewed stage-3 envelope limits additional cold growth. Existing cold
 // bytes remain measured and reported, and never count as physical free space.
 assert(coldGrowth<=capacityPolicy.coldLimit,'remaining whole-run growth exceeds cold envelope');
 assert(m.hotAvailable>=safeSum([d.nextWorkingBytes,d.failureReserve],'working and failure bytes'),'working/failure reserve unavailable');
 const needed=safeSum([m.physicalOutstanding,coldGrowth,capacityPolicy.physicalReserve],'physical required bytes');
 assert(m.physicalAvailable>=needed,'physical forecast does not fit');
 return {admitted:true,active,coldForecast,coldGrowth};
}
function stageCapacity(root,descriptor,preparationSource,preparationPlan){
 stageDescriptor(descriptor);
 assert(!('measurements' in descriptor),'caller-supplied usage is not live capacity evidence');
 const {value:ledger,sha256:ledgerSha256}=readCapacityLedger(descriptor.ledgerRoot);
 assert.equal(ledger.stage,descriptor.stage,'capacity stage mismatch');
 assert.equal(ledger.stage,'REGULAR','regular launch requires detached engineering and regular reservation');
 const {reserved,live,retained}=validateReservations(ledger),hot=live.find(r=>r.role==='hot');assert(hot,'hot reservation absent');
 assert.equal(fs.statSync(root).dev,hot.domain.device,'project outside admitted hot domain');
 const inside=(p,base)=>p===base||p.startsWith(base+'/');
 const roots=[...descriptor.historicalPaths,...descriptor.otherActivePaths].map(p=>fs.realpathSync(p));
 for(const p of roots)assert(!live.some(r=>r.domain&&inside(p,r.domain.path)),'allocation root overlaps counted domain');
 const historicalActive=allocatedBytes(descriptor.historicalPaths),otherActive=allocatedBytes(descriptor.otherActivePaths);
 assert(historicalActive<=capacityPolicy.historicalLimit,'verified quiescent archival transition still required');
 const active=historicalActive+otherActive+reserved;assert(active<=capacityPolicy.activeLimit,'aggregate active exceeds 20 GiB');
 const plan=preparationPlan??currentContracts(root).plan;
 let records=[],approvals={};
 const progressPath=join(root,'work/enterprise/progress.json');
 if(preparationPlan)assert(!fs.existsSync(progressPath),'preparation parent contains existing progress');
 if(!preparationPlan&&fs.existsSync(progressPath)){
  const progress=JSON.parse(fs.readFileSync(progressPath));assert.equal(progress.entryMode,'fresh-project');
  assert.equal(progress.runBinding.project,fs.realpathSync(root),'progress capacity binding');
  records=fs.readFileSync(progress.runBinding.logPath,'utf8').trim().split('\n').map(JSON.parse);approvals=progress.approvals;
 }
 const workload=remainingWorkload(plan,records,approvals,descriptor.workloadLimits);
 const sourceRaw=preparationPlan?preparationSource:readSourceStorage(confined(root,'evidence/fresh-release/source.json'));
 const measured=readCapacityCalibration(sourceRaw,descriptor.calibration,plan);
 // The mounted hard domain is currently the only enforced aggregate output
 // ceiling. A caller's smaller outputBounds label is not a quota. Until a
 // finer real quota is qualified, the forecast must reserve this full bound.
 const coldUsed=allocatedBytes(descriptor.coldPaths);
 const physical=fs.statfsSync(fs.realpathSync(descriptor.physicalRoot)),space=fs.statfsSync(hot.domain.path);
 const available=space.bavail*space.bsize;
 const outstanding=live.filter(r=>!r.parent).reduce((n,r)=>n+(r.domain?Math.max(0,r.bytes-(fs.statfsSync(r.domain.path).blocks-fs.statfsSync(r.domain.path).bavail)*fs.statfsSync(r.domain.path).bsize):r.bytes),0)
  +retained.reduce((n,r)=>n+r.bytes,0);
 const forecast=forecastStageCapacity(descriptor,{historicalActive,otherActive,reserved,hotCapacity:hot.bytes,coldUsed,
  remainingRecords:workload.remainingRecords,measuredRecordUpperBound:measured.measuredRecordUpperBound,
  physicalAvailable:physical.bavail*physical.bsize,physicalOutstanding:outstanding,hotAvailable:available});
 assert.equal(readCapacityLedger(descriptor.ledgerRoot).sha256,ledgerSha256,'ledger changed during capacity admission');
 return {...forecast,workload,ledgerSha256,calibrationSha256:measured.calibrationSha256};
}
function syncDir(p){const fd=fs.openSync(p,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
export function inspectStoredBlob(root,raw,maxCompressedBytes){
 size(maxCompressedBytes,'compressed reservation');
 if(!fs.existsSync(root))return null;
 const sha256=hash(raw),path=`objects/${sha256}.gz`,absolute=confined(root,path);
 if(!fs.existsSync(absolute))return null;
 const packed=readRetainedFile(absolute,{maxBytes:maxCompressedBytes,exact:false,label:'compressed object'});
 const back=gunzipSync(packed,{maxOutputLength:raw.length+1});assert.deepEqual(back,raw,'compressed readback failed');
 return {path,sha256,bytes:raw.length,compressedBytes:packed.length,compressedSha256:hash(packed)};
}
export function storeBlob(root,raw,maxCompressedBytes){
 const existing=inspectStoredBlob(root,raw,maxCompressedBytes);if(existing)return existing;
 const sha256=hash(raw),compressed=gzipSync(raw,{level:9});
 assert(compressed.length<=size(maxCompressedBytes,'compressed reservation'),'compressed object exceeds reservation');
 const path=`objects/${sha256}.gz`,absolute=confined(root,path);
 fs.mkdirSync(dirname(absolute),{recursive:true});
 if(!fs.existsSync(absolute)){
  const temp=absolute+'.'+randomUUID()+'.tmp',fd=fs.openSync(temp,'wx',0o400);
  try{fs.writeFileSync(fd,compressed);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  try{fs.linkSync(temp,absolute);syncDir(dirname(absolute));}catch(e){if(e.code!=='EEXIST')throw e;}finally{fs.unlinkSync(temp);}
 }
 const result=inspectStoredBlob(root,raw,maxCompressedBytes);assert(result,'published compressed object disappeared');return result;
}
// Strict, read-only, explicit lookup. Does not invoke old archive.py (which opens
// a lock even on lookup), search newest files, or grant authenticity to old bytes.
// These are in-memory reader limits, not a claim that all historical payloads
// fit. Larger objects remain hot until a separately qualified reader exists.
export const relocationReadLimits=Object.freeze({descriptorBytes:64*1024,manifestBytes:16*MiB,rawBytes:128*MiB,storedBytes:128*MiB});
function relocationPath(path){
 assert(typeof path==='string'&&path&&!isAbsolute(path)&&!path.includes('\\')&&!path.includes('\0')&&
  path.split('/').every(p=>p&&p!=='.'&&p!=='..'),'invalid exact relocation path');
}
export class EvidenceReadPort {
 constructor(root,manifest,expectedManifestSha256){
  relocationPath(manifest);assert.match(expectedManifestSha256,/^[a-f0-9]{64}$/,'relocation manifest digest');
  this.root=fs.realpathSync(root);
  const raw=readRetainedFile(confined(this.root,manifest),{maxBytes:relocationReadLimits.manifestBytes,exact:false,label:'relocation manifest'});
  assert.equal(hash(raw),expectedManifestSha256,'relocation manifest changed');
  const map=JSON.parse(raw);assert.equal(map.schemaVersion,1);assert.equal(map.purpose,'EXACT_EVIDENCE_RELOCATION');
  assert(Array.isArray(map.entries),'relocation entries required');
  this.entries=new Map();const stored=new Map();
  // Validate the entire map before any payload is opened, including entries
  // that are not the caller's current lookup. Shared content is allowed only
  // when every description agrees on its encoding, extent and raw digest.
  for(const e of map.entries){
   relocationPath(e.original);relocationPath(e.path);
   assert.match(e.sha256,/^[a-f0-9]{64}$/,'relocation raw digest');
   size(e.bytes,'relocation raw length');assert(e.bytes<=relocationReadLimits.rawBytes,'relocation raw reservation');
   const compressed=Object.hasOwn(e,'compressedSha256');
   assert.equal(compressed,Object.hasOwn(e,'compressedBytes'),'incomplete relocation encoding');
   if(compressed){assert.match(e.compressedSha256,/^[a-f0-9]{64}$/,'relocation compressed digest');size(e.compressedBytes,'relocation stored length');assert(e.compressedBytes>0,'empty compressed relocation');}
   assert((compressed?e.compressedBytes:e.bytes)<=relocationReadLimits.storedBytes,'relocation stored reservation');
   const description={sha256:e.sha256,bytes:e.bytes,compressedSha256:e.compressedSha256,compressedBytes:e.compressedBytes};
   if(stored.has(e.path))assert.deepEqual(stored.get(e.path),description,'conflicting relocation object');
   else stored.set(e.path,description);
   assert(!this.entries.has(e.original),'ambiguous evidence relocation');this.entries.set(e.original,e);
  }
 }
 read(original,expectedSha256){
  const e=this.entries.get(original);assert(e,'missing exact evidence relocation');assert.equal(e.sha256,expectedSha256,'unexpected original hash');
  size(e.bytes,'archive raw length');const length=e.compressedBytes??e.bytes;
  const raw=readRetainedFile(confined(this.root,e.path),{maxBytes:length,label:'archive bytes changed'});assert.equal(hash(raw),e.compressedSha256??e.sha256,'archive bytes changed');
  assert.equal(raw.length,e.compressedBytes??e.bytes,'archive size changed');
  const value=e.compressedSha256?gunzipSync(raw,{maxOutputLength:e.bytes+1}):raw;
  assert.equal(value.length,e.bytes);assert.equal(hash(value),expectedSha256,'archive readback mismatch');return value;
 }
}
// Produce a reviewable operation, never move/delete historical files here.
export function archivalProposal(root,entries,authorityReferences,quiescence){
 assert.equal(quiescence.status,'PROVEN_QUIESCENT','writer quiescence required');
 assert(quiescence.exclusionHeld&&quiescence.processes.length===0&&quiescence.groups.length===0,'positive descendant exclusion required');
 const references=new Set(authorityReferences), protectedNames=['progress.json','plan.json','index.json','receipt.json','model-smoke.json','adapter-trace.json'];
 const files=[];
 for(const p of entries){
  assert(!references.has(p)&&!protectedNames.some(n=>p===n||p.endsWith('/'+n)),'authority/protected file cannot be archived');
  const absolute=confined(root,p),st=fs.lstatSync(absolute);assert(st.isFile()&&!st.isSymbolicLink(),'enumerate exact regular files only');
  assert(p.startsWith('evidence/enterprise/preparation/')||p.startsWith('evidence/enterprise/runs/'),'archive candidate outside reviewed scope');
  files.push({path:p,dev:st.dev,ino:st.ino,bytes:st.size,sha256:hash(fs.readFileSync(absolute))});
 }
 assert.equal(new Set(files.map(e=>e.path)).size,files.length,'duplicate archive candidate');
 return {schemaVersion:1,purpose:'PROPOSED_QUIESCENT_ARCHIVAL_NOT_EXECUTED',operationId:randomUUID(),files,
  physicalFreeBytesGainedBySameFilesystemMove:0,requiresIndependentReadback:true,quiescence};
}

// Shared verification keeps historical readers independent of the baseline runner.
export const baselineStore='evidence/enterprise/baseline-content';
export const bundleLimits=Object.freeze({rawBytes:128*1024**2,fileBytes:32*1024**2,compressedBytes:128*1024**2});
export const bundleNames=new Set(['baseline-before.bundle.json','baseline-after.bundle.json']);
const exact=(value,keys)=>assert.deepEqual(Object.keys(value).sort(),keys.sort(),'baseline bundle fields');
function logical(path,scope){
 assert(typeof path==='string'&&path.startsWith('evidence/')&&(scope==='outputs'||!path.startsWith('evidence/enterprise/')),'baseline payload namespace');
 assert(path.split('/').every(p=>p&&p!=='.'&&p!=='..')&&!path.includes('\\'),'baseline payload path');
}
export function verifyBaselineBundle(root,bundle){
 exact(bundle,['schemaVersion','purpose','scope','store','entries','digest']);
 assert(['inputs','outputs'].includes(bundle.scope),'baseline bundle scope');
 assert.equal(bundle.schemaVersion,1);assert.equal(bundle.purpose,'BASELINE_PAYLOADS_NOT_APPROVAL');assert.equal(bundle.store,baselineStore);
 assert(Array.isArray(bundle.entries));assert.equal(hash(JSON.stringify(bundle.entries)),bundle.digest,'baseline bundle digest');
 const names=new Set();let bytes=0,compressed=0;
 for(const e of bundle.entries){
  exact(e,['original','path','sha256','bytes','compressedBytes','compressedSha256']);logical(e.original,bundle.scope);
  assert(!names.has(e.original),'duplicate baseline payload');names.add(e.original);
  assert(/^[a-f0-9]{64}$/.test(e.sha256)&&/^[a-f0-9]{64}$/.test(e.compressedSha256),'baseline payload hash');
  assert.equal(e.path,`objects/${e.sha256}.gz`,'baseline content address');
  assert(Number.isSafeInteger(e.bytes)&&e.bytes>=0&&e.bytes<=bundleLimits.fileBytes,'baseline payload length');
  assert(Number.isSafeInteger(e.compressedBytes)&&e.compressedBytes>0,'baseline compressed length');
  bytes+=e.bytes;compressed+=e.compressedBytes;assert(bytes<=bundleLimits.rawBytes&&compressed<=bundleLimits.compressedBytes,'baseline bundle reservation');
  const path=confined(root,bundle.store+'/'+e.path),st=fs.lstatSync(path);assert(st.isFile()&&st.nlink===1,'baseline object type');
  assert.equal(st.size,e.compressedBytes,'baseline object length');
  const packed=readRetainedFile(path,{maxBytes:e.compressedBytes,label:'baseline object'});assert.equal(hash(packed),e.compressedSha256,'baseline object changed');
  const raw=gunzipSync(packed,{maxOutputLength:e.bytes+1});assert.equal(raw.length,e.bytes);assert.equal(hash(raw),e.sha256,'baseline readback');
 }
 return bundle;
}
export function validateBaselineBundles(root,outputs){
 for(const e of outputs.entries){
  if(!bundleNames.has(e.path.split('/').at(-1)))continue;
  const raw=fs.readFileSync(confined(root,e.path));assert.equal(hash(raw),e.sha256,'baseline manifest changed');
  verifyBaselineBundle(root,JSON.parse(raw));
 }
}
