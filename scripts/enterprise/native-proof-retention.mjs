// Prospective transport of observations, including failures. No runtime tree,
// provider session, mounted payload or credential directory is an observation.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {hash} from './evidence.mjs';
import {encode,publishExclusive} from './product-transaction.mjs';

export const nativeProofLimits=Object.freeze({depth:6,files:512,nodes:2048,fileBytes:16*1024**2,bytes:32*1024**2});
const observation=/^(?:volume(?:-unit)?|http-(?:native|bounded)|fresh-http|file-limit|gate-[a-z-]+|snapshot-(?:run|watch|inspect)|release|not-a-mount)-[A-Za-z0-9-]+$/;
const proofName=/^(?:evidence|result|http-result|fresh-runtime-result|fresh-capacity-evidence|runtime-identity|runner|volume-lifecycle|quota-diagnosis|readonly-replay-child|readonly-replay-diagnosis|quota-failure-diagnosis|gate-output-diagnosis)\.json$/;
// gates.test.mjs uses fixture('gate-' + mode): mkdtemp adds six alphanumerics.
const gateMarker=/^gate-(?:normal|verbose|failure|timeout|worker-term|worker-kill|guardian-kill)-[A-Za-z0-9]{6}\/marker\.json$/;
// Producer fixture/mkdtemp roots: only their direct observation children.
const snapshotProof=/^snapshot-(?:run|watch|inspect)-[A-Za-z0-9]{6}\/(?:ready\.json|snapshot\.json|admission\.json|gate\.json(?:\.heartbeat)?|start|resume|done)$/;
const releaseProof=/^release-[A-Za-z0-9]{6}\/(?:gate\.json(?:\.heartbeat)?|released|release|done)$/;
const cleanup=/^cleanup-\d+-[a-f0-9-]+\.json$/;
const output=/^output-\d+-[a-f0-9-]+-\d+-(?:stdout|stderr)\.log$/;
const log=/^launch-\d+-\d+\.log$/;
const excluded=new Set(['home','global','tmp','project','old-project','one','two','.takt','node_modules','mount','credentials','sessions']);
const stamp=s=>[s.dev,s.ino,s.mode,s.nlink,s.uid,s.gid,s.size,s.mtimeMs,s.ctimeMs];
const owned=s=>assert.equal(s.uid,process.getuid(),'proof owner');
export function proofPath(path){
 assert(typeof path==='string'&&path.length>0&&!path.includes('\\')&&!path.includes('\0')&&path.split('/').every(p=>p&&p!=='.'&&p!=='..'),'proof path');
 assert(!path.startsWith('/'),'proof path');return path;
}
export function readNativeProof(root,path,limit=nativeProofLimits.fileBytes,io=fs){
 proofPath(path);assert.equal(io.realpathSync(root),root,'canonical proof root');
 assert(Number.isSafeInteger(limit)&&limit>=0&&limit<=nativeProofLimits.fileBytes,'proof read bound');
 let p=root;const ancestors=[[root,io.lstatSync(root)]];
 for(const part of path.split('/')){
  const parent=ancestors.at(-1)[1];owned(parent);assert(parent.isDirectory()&&!parent.isSymbolicLink(),'proof directory');
  p=join(p,part);const st=io.lstatSync(p);assert(!st.isSymbolicLink(),'proof symlink');ancestors.push([p,st]);
 }
 ancestors.pop();
 const before=io.lstatSync(p);assert(before.isFile()&&before.nlink===1,'independent regular proof required');
 owned(before);assert(before.size<=limit,'proof file byte limit');
 const fd=io.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  assert.deepEqual(stamp(io.fstatSync(fd)),stamp(before),'proof open race');
  const buffer=Buffer.alloc(before.size+1);let length=0;
  while(length<buffer.length){const n=io.readSync(fd,buffer,length,buffer.length-length,null);if(n===0)break;length+=n;}
  assert.equal(length,before.size,'proof read size');const raw=buffer.subarray(0,length);
  assert.deepEqual(stamp(io.fstatSync(fd)),stamp(before),'proof read race');
  assert.deepEqual(stamp(io.lstatSync(p)),stamp(before),'proof replacement race');
  for(const [path,st] of ancestors)assert.deepEqual(stamp(io.lstatSync(path)),stamp(st),'proof directory replacement race');return raw;
 }finally{io.closeSync(fd);}
}
export function readProofEntry(root,entry){
 assert(Number.isSafeInteger(entry.bytes)&&entry.bytes>=0&&entry.bytes<=nativeProofLimits.fileBytes,'proof bytes');
 const raw=readNativeProof(root,entry.storedPath??entry.path);
 assert.equal(raw.length,entry.bytes,'proof bytes changed');assert.equal(hash(raw),entry.sha256,'proof hash changed');return raw;
}
export function collectNativeProof(root,paths,limits=nativeProofLimits,io=fs){
 assert.equal(resolve(root),root);assert.equal(io.realpathSync(root),root,'canonical observations');
 const rootStat=io.lstatSync(root);owned(rootStat);assert(rootStat.isDirectory(),'observation root directory');
 for(const key of Object.keys(nativeProofLimits))assert(Number.isSafeInteger(limits[key])&&limits[key]>0&&limits[key]<=nativeProofLimits[key],'bounded proof limits');
 assert(Array.isArray(paths)&&new Set(paths).size===paths.length,'unique observation roots');
 const files=[],inventory=[],payloads=new Map();let bytes=0,nodes=0;
 const visit=(path,depth)=>{
  proofPath(path);assert(depth<=limits.depth,'proof depth limit');assert(++nodes<=limits.nodes,'proof node limit');
  const absolute=join(root,path),before=io.lstatSync(absolute);
  assert(!before.isSymbolicLink(),'observation symlink');owned(before);
  const name=path.split('/').at(-1);
  if(before.isDirectory()){
   assert.equal(io.realpathSync(absolute),absolute,'directory alias');
   if(excluded.has(name)||/^takt-/.test(name)){inventory.push({path,type:'excluded-directory'});return;}
   assert.equal(before.dev,rootStat.dev,'observation mount excluded');
   assert(observation.test(name)||name==='logs','unknown observation directory: '+path);
   inventory.push({path,type:'directory'});
   const entries=io.readdirSync(absolute).sort();
   for(const child of entries)visit(path+'/'+child,depth+1);
   assert.deepEqual(io.readdirSync(absolute).sort(),entries,'observation directory race');
   assert.deepEqual(stamp(io.lstatSync(absolute)),stamp(before),'observation directory race');
  }else{
   assert(before.isFile()&&before.nlink===1,'independent observation required');
   if(name==='bounded.sparseimage'){inventory.push({path,type:'excluded-image'});return;}
   // Scenario/config/workload bytes are not qualification evidence.
   if(['scenario.json','outside'].includes(name)){inventory.push({path,type:'excluded-input'});return;}
   assert(proofName.test(name)||gateMarker.test(path)||snapshotProof.test(path)||releaseProof.test(path)||cleanup.test(name)||output.test(name)||log.test(name),'unknown observation file: '+path);
   assert(files.length<limits.files,'proof file count limit');
   const raw=readNativeProof(root,path,limits.fileBytes,io);
   assert.deepEqual(stamp(io.lstatSync(absolute)),stamp(before),'observation replacement race');bytes+=raw.length;assert(bytes<=limits.bytes,'proof aggregate byte limit');
   const storedPath=path.endsWith('.log')?path+'.evidence':path;
   const e={path,storedPath,bytes:raw.length,sha256:hash(raw)};files.push(e);payloads.set(storedPath,raw);inventory.push({path,type:'file'});
  }
 };
 for(const path of [...paths].sort()){
  proofPath(path);assert(!path.includes('/')&&(observation.test(path)||cleanup.test(path)||output.test(path)),'approved native observation root required');visit(path,1);
 }
 assert.deepEqual(stamp(io.lstatSync(root)),stamp(rootStat),'observation root race');
 return {manifest:{schemaVersion:1,purpose:'BOUNDED_NATIVE_INVENTORY_READBACK_NOT_APPROVAL',limits,bytes,files,inventory,
  exactReadback:true,formalEnterpriseAcceptance:false},payloads};
}
export function retainNativeProof(root,paths,destination,limits=nativeProofLimits){
 assert.equal(resolve(destination),destination,'absolute retention destination');
 assert.equal(fs.realpathSync(dirname(destination)),dirname(destination),'canonical retention parent');
 assert(!fs.existsSync(destination),'new retention destination');
 assert(destination!==root&&!destination.startsWith(root+'/')&&!root.startsWith(destination+'/'),'independent proof destination');
 const {manifest,payloads}=collectNativeProof(root,paths,limits);
 fs.mkdirSync(destination,{mode:0o700});
 for(const [path,raw] of payloads){fs.mkdirSync(dirname(join(destination,path)),{recursive:true,mode:0o700});publishExclusive(destination,path,raw);}
 for(const entry of manifest.files)assert.deepEqual(readProofEntry(destination,entry),payloads.get(entry.storedPath),'independent retained readback');
 // Re-read source after export as well: no successful race/truncation receipt.
 for(const entry of manifest.files)assert.deepEqual(readNativeProof(root,entry.path,limits.fileBytes),payloads.get(entry.storedPath),'source changed during retention');
 publishExclusive(destination,'retention.json',encode(manifest));
 assert.deepEqual(JSON.parse(readNativeProof(destination,'retention.json')),manifest);return manifest;
}
