// Operator-only test runner. It creates one 64 MiB fixture through the original
// volume helper, never a second engineering volume or formal enterprise state.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {resolve,join,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {releaseSource,verifyReleaseSource} from '../../scripts/enterprise/release-source.mjs';
import {qualificationBinding,hostCases,validateHostTap} from '../../scripts/enterprise/native-qualification.mjs';
import {hostRelocation,validateHostRequest} from '../../scripts/enterprise/host-relocation.mjs';
import {hash,confined} from '../../scripts/enterprise/evidence.mjs';
import {encode,publishExclusive} from '../../scripts/enterprise/product-transaction.mjs';
import {runSuiteProcess} from '../../scripts/enterprise/suite-process.mjs';
import {preparationEnvironment} from '../../scripts/enterprise/bootstrap-executables.mjs';
import {allocatedBytes} from '../../scripts/enterprise/retention.mjs';
import {hostExportAllocatedBytes} from './host-export-allocation.mjs';
import {coordinationAuthority,bindFixtureCoordination} from './fixture-coordination.mjs';
import {collectNativeProof,retainNativeProof,readNativeProof,readProofEntry,nativeProofLimits} from '../../scripts/enterprise/native-proof-retention.mjs';
import {capacityPolicyVersion,capacityPolicyDigest} from '../../scripts/enterprise/capacity-policy.mjs';

const root=resolve(import.meta.dirname,'../..'),MiB=1024**2;
function mutateExport(reservation,manifest,run){
 const authority=coordinationAuthority(manifest,path=>fs.readFileSync(new URL('../../'+path,import.meta.url)));
 const lease=bindFixtureCoordination(authority)(reservation);
 try{lease.exclusive();return run();}finally{lease.close();}
}
// Charge the original physical fixture and independent copy to ONE reservation.
// Per-node allocation slack and publication slack are reserved before copying.
export function hostExportBudget(reservation,bytes,phase='copy',releaseBinding){
 assert.equal(fs.realpathSync(reservation),reservation,'canonical export reservation');
 assert(fs.lstatSync(reservation).isDirectory(),'export reservation directory');
 assert(Number.isSafeInteger(bytes)&&bytes>0&&bytes<=128*MiB,'bounded export reservation');
 assert(['fixture','copy','published'].includes(phase),'export allocation phase');
 const unit=Math.max(4096,fs.statfsSync(reservation).bsize);
 const copyAllowance=nativeProofLimits.bytes+(nativeProofLimits.nodes+nativeProofLimits.files+8)*unit+2*MiB;
 const publicationAllowance=6*MiB,allocated=hostExportAllocatedBytes(reservation,releaseBinding);
 const outstanding=(phase==='fixture'?72*MiB:0)+(phase==='published'?0:copyAllowance)+publicationAllowance;
 assert(allocated+outstanding<=bytes,'fixture plus retained proof allocation exceeds existing export reservation');
 return {allocatedBytes:allocated,copyAllowance,publicationAllowance,outstandingBytes:outstanding,reservationBytes:bytes};
}

// Filesystem transport after supervision/cleanup; never an approval authority.
export function exportHostProof({output,reservation,failure=null,releaseBinding}){
 const errors=[],destination=join(output,'retained-proof');let retention=null,allocation=null;
 try{
  assert.equal(fs.realpathSync(output),output,'canonical host output');
  assert.equal(fs.realpathSync(reservation.root),reservation.root,'canonical export reservation');
  assert(output.startsWith(reservation.root+'/'),'proof outside export reservation');
  const observations=confined(output,'observations'),paths=fs.readdirSync(observations).sort();
  const collected=collectNativeProof(observations,paths);
  assert(collected.manifest.files.length>0,'empty native observations cannot qualify');
  const logs=['stdout.tap','stderr.log'].map(path=>{
   const raw=readNativeProof(output,path,4*MiB);
   return {entry:{path,bytes:raw.length,sha256:hash(raw)},raw};
  });
  assert(logs.reduce((n,l)=>n+l.raw.length,0)<=4*MiB,'combined capture bound');
  assert(collected.manifest.files.length+logs.length<=nativeProofLimits.files,'proof file count including capture');
  assert(collected.manifest.inventory.length+logs.length<=nativeProofLimits.nodes,'proof node count including capture');
  assert(collected.manifest.bytes+logs.reduce((n,l)=>n+l.raw.length,0)<=nativeProofLimits.bytes,'proof aggregate byte limit including capture');
  allocation=hostExportBudget(reservation.root,reservation.bytes,'copy',releaseBinding);
  mutateExport(reservation.root,releaseBinding,()=>{
  const manifest=retainNativeProof(observations,paths,destination);
  assert.deepEqual(manifest,collected.manifest,'observations changed before retention');
  retention={destination,manifest,receipt:null,logs:logs.map(l=>l.entry),exactReadback:false};
  for(const {entry,raw} of logs)publishExclusive(destination,entry.path,raw);
  // Re-read every original and retained byte after all copying, before success.
  for(const entry of manifest.files){
   const raw=collected.payloads.get(entry.storedPath);
   assert.deepEqual(readProofEntry(destination,entry),raw);
   assert.deepEqual(readNativeProof(observations,entry.path),raw);
  }
  for(const {entry,raw} of logs){
   assert.deepEqual(readProofEntry(destination,entry),raw);
   assert.deepEqual(readNativeProof(output,entry.path,4*MiB),raw);
  }
  const receipt=readNativeProof(destination,'retention.json');
  assert.deepEqual(JSON.parse(receipt),manifest);
  retention.receipt={path:'retention.json',bytes:receipt.length,sha256:hash(receipt)};
  });
  allocation=hostExportBudget(reservation.root,reservation.bytes,'published',releaseBinding);
  retention.exactReadback=true;
 }catch(error){errors.push(error.message);failure??=error.message;}
 return {failure,errors,retention,allocation,status:failure?'FAILED':'PASSED'};
}
export async function qualifyHost(spec,output){
 assert.equal(process.platform,'darwin');assert([1,2].includes(spec.schemaVersion));assert.equal(spec.purpose,'OPERATOR_NATIVE_QUALIFICATION_REQUEST');
 const policy=capacityPolicyVersion(spec.schemaVersion);
 if(spec.schemaVersion===2)assert.equal(spec.capacityPolicySha256,capacityPolicyDigest(2),'host capacity policy changed');
 assert(Object.hasOwn(hostCases,spec.caseId),'unknown host case');
 output=resolve(output);assert(!fs.existsSync(output),'new host evidence destination required');
 const parent=fs.realpathSync(dirname(output)),reservation=fs.realpathSync(spec.exportReservation.root);
 assert.equal(resolve(spec.exportReservation.root),reservation,'export reservation alias');
 assert.equal(parent,dirname(output),'host destination alias');assert(output.startsWith(reservation+'/'),'outside operator export reservation');
 assert(!reservation.startsWith(root+'/')&&reservation!==root,'host observation must be outside authored source');
 assert(spec.exportReservation.bytes>0&&spec.exportReservation.bytes<=policy.engineeringExportLimit,'engineering export reservation exceeds policy');
 const runtime=fs.realpathSync(spec.schemaVersion===2?spec.runtime:join(root,'node_modules/takt')),manifest=releaseSource(root,runtime);
 validateHostRequest(spec,spec.caseId,manifest);
 // The operator provides its complete current retained-root inventory. Its
 // authenticity is assessed in the independent qualification review; this test
 // runner does not promote the list to a production capacity authority.
 assert(Array.isArray(spec.retainedPaths)&&spec.retainedPaths.length>0,'retained-root inventory absent');
 assert(Array.isArray(spec.liveDomains)&&spec.liveDomains.length===1,'one live engineering domain required');
 const domain=spec.liveDomains[0],domainPath=fs.realpathSync(domain.path),disk=fs.statfsSync(domainPath);
 assert.equal(fs.statSync(root).dev,fs.statSync(domainPath).dev,'source outside engineering domain');
 assert.notEqual(fs.statSync(domainPath).dev,fs.statSync(dirname(domainPath)).dev,'engineering hard mount required');
 assert(domain.bytes<=policy.engineeringLimit&&disk.blocks*disk.bsize<=domain.bytes,'engineering domain exceeds reservation');
 assert(!reservation.startsWith(domainPath+'/'),'host fixture must not recursively enter engineering image');
 const active=allocatedBytes(spec.retainedPaths)+domain.bytes+spec.exportReservation.bytes;
 assert(active<=20*1024**3,'retained + live + export exceed 20 GiB');
 const admission=()=>{
  const owned=fs.statfsSync(domainPath);assert(owned.bavail*owned.bsize>=(128+100)*MiB,'128 MiB reserve plus one runtime copy required');
  hostExportBudget(reservation,spec.exportReservation.bytes,'fixture',manifest);
 };
 const generated=hostRelocation(spec.caseId,root,output,p=>fs.readFileSync(confined(root,p)),{spec,manifest});
 mutateExport(reservation,manifest,()=>{fs.mkdirSync(output);for(const [name,bytes] of generated.files)publishExclusive(output,name,bytes);});
 const argv=[manifest.bootstrapExecutables.node.target,'--test','--test-concurrency=1',generated.path],startedAt=new Date().toISOString();
 const before=qualificationBinding(manifest);
 let result={status:null,signal:null,capture:{complete:false},supervision:{cleanupConfirmed:false},stdout:'',stdoutBase64:'',stderrBase64:''},failure=null,after=null;
 try{
 assert.deepEqual(before,spec.binding,'host request source/runtime/executable binding');
 admission();
 result=await runSuiteProcess({argv,cwd:root,env:preparationEnvironment(manifest.bootstrapExecutables),stdout:'pipe',stderr:'pipe',
  timeoutMs:180000,captureLimit:4*MiB,recheck:async()=>{
   const current=fs.statfsSync(domainPath);assert(current.bavail*current.bsize>=128*MiB,'engineering reserve breached');
   hostExportBudget(reservation,spec.exportReservation.bytes,'copy',manifest);
  }});
 failure=result.error?.message??null;
 if(result.status!==0||result.signal!==null)failure??=`host process failed: status=${result.status} signal=${result.signal}`;
 if(!result.capture.complete||!result.supervision.cleanupConfirmed)failure??='host capture or cleanup incomplete';
 }catch(error){failure??=error.message;}
 try{mutateExport(reservation,manifest,()=>{publishExclusive(output,'stdout.tap',Buffer.from(result.stdoutBase64,'base64'));
 publishExclusive(output,'stderr.log',Buffer.from(result.stderrBase64,'base64'));
 });
 }catch(error){failure??=error.message;}
 try{verifyReleaseSource(root,runtime,manifest);after=qualificationBinding(manifest);assert.equal(result.status,0);assert.equal(result.signal,null);
  assert(result.capture.complete&&result.supervision.cleanupConfirmed);validateHostTap(result.stdout,hostCases[spec.caseId].name);
 }catch(error){failure??=error.message;}
 const exported=exportHostProof({output,reservation:{root:reservation,bytes:spec.exportReservation.bytes},failure,releaseBinding:manifest});
 failure=exported.failure;
 const entries=exported.retention?.manifest.files.map(e=>({path:'observations/'+e.path,bytes:e.bytes,sha256:e.sha256}))??[];
 const artifacts={digest:hash(JSON.stringify(entries)),entries};
 const report={schemaVersion:1,purpose:'ACTUAL_OPERATOR_HOST_QUALIFICATION_NOT_APPROVAL',caseId:spec.caseId,sourcePath:generated.sourcePath,
  sourceSha256:generated.sourceSha256,bodySha256:generated.bodySha256,imports:generated.imports,harnessFiles:[...generated.files].map(([path,raw])=>({path,bytes:raw.length,sha256:hash(raw)})),
  startedAt,finishedAt:new Date().toISOString(),argv,cwd:root,bindingBefore:before,bindingAfter:after,activeReservationBytes:active,
  exitCode:result.status,signal:result.signal,capture:result.capture,supervision:result.supervision,failure,artifacts,proofExport:exported,status:failure?'FAILED':'PASSED'};
 const reportBytes=encode(report);assert(reportBytes.length<=2*MiB,'host report bound');
 mutateExport(reservation,manifest,()=>publishExclusive(output,'result.json',reportBytes));return report;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{assert.equal(process.argv.length,4,'usage: host-qualification.mjs SPEC_JSON NEW_HOST_OUTPUT');
  const result=await qualifyHost(JSON.parse(fs.readFileSync(process.argv[2])),process.argv[3]);console.log(JSON.stringify({status:result.status,failure:result.failure}));if(result.status!=='PASSED')process.exitCode=1;
 }catch(error){console.error('host qualification: '+error.message);process.exitCode=1;}
}
