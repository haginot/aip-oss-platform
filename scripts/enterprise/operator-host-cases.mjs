// Relocated from authenticated V225; private host services are injected.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';
import {createOperatorAllocation,boundedJSON,processReceiptLimit,packProcessReceipt,readProcessReceipt,sha256,startupReceiptLimits,startupDiagnosticPaths,captureStartupDiagnostic} from './operator-calibration.mjs';
import {readRetainedFile} from './retained-file.mjs';
const MiB=1024**2,sha=b=>createHash('sha256').update(b).digest('hex');
export async function runOperatorHostCases({repo,runtime,volume,here,counted,limit,exportReserve,cancelled,exportContract},services){
 assert.equal(limit,2*1024**3);assert.equal(exportReserve,128*MiB);
 const output=join(volume,'write/calibration'),hostRoot=join(here,'host-qualification');
 assert(exportContract&&Object.keys(exportContract).every(k=>['sourceOnly','activeIdentity','callerFiles'].includes(k)),'explicit external export contract');
 const allocation=createOperatorAllocation({here,output,sourceOnly:exportContract.sourceOnly,activeIdentity:exportContract.activeIdentity,callerFiles:exportContract.callerFiles});
 // Refuse existing overflow before even invoking an injected service. This
 // preliminary check includes all startup maxima and directory growth; exact
 // source-manifest admission follows before any export publication.
 allocation.stage('startup-preliminary');
 const {operatorRetainedRoots,validateHostDeadlineProfile,measureOwnedLiveRecords}=services;
 for(const fn of [operatorRetainedRoots,validateHostDeadlineProfile,measureOwnedLiveRecords])assert.equal(typeof fn,'function','frozen external service required');
 const load=services.load??(p=>import(pathToFileURL(join(repo,p))));
 const statfs=services.statfsSync??fs.statfsSync;
 let verifyReleaseSource,preparationEnvironment,runSuiteProcess,allocatedBytes,openCalibrationChunks,verifyCalibrationObject,calibrationInventory,validateCalibrationProof,currentContracts;
 let deadlines,canonical,manifest,binding,sourceRaw,sourcePacked,initialCapacity,retainedFailure=false;
 const receipts=[];
 const receipt=(path,value)=>receipts.push([path,boundedJSON(value,startupReceiptLimits[path],path)]);
 const diagnosticPath=startupDiagnosticPaths[0];
 // Capture failure independently of its thrown value and optional metadata.
 const capture=async prepare=>{
  let failure;
  try{return await captureStartupDiagnostic(join(here,diagnosticPath),prepare,{onFailure:value=>{failure=value;}});}
  catch(error){return failure??{failed:true,error,diagnostics:[]};}
 };
 const failStartup=failure=>{
  // Optional synchronous host observer receives bounded diagnostics even for
  // immutable Errors or primitive reasons. Observer failure is secondary.
  try{services.onStartupFailure?.({...failure});}catch{}
  throw failure.error;
 };
 let releaseSource,qualificationBinding,calibrationSuites,calibrationDeadline;
 // Load after the synchronous write window closes: module loaders have only
 // the read-only facade, so startup as a whole can capture at most two files.
 const loaded=await capture(()=>Promise.resolve().then(async()=>{
 // Await each load before starting the next. A rejected load must not leave
 // product-started siblings running after capture restores the fs facade.
 // This also preserves the original exception without waiting for unrelated
 // siblings that may never settle. Successful loads retain their fixed order.
 ({releaseSource,verifyReleaseSource}=await load('scripts/enterprise/release-source.mjs'));
 ({qualificationBinding}=await load('scripts/enterprise/native-qualification.mjs'));
 ({preparationEnvironment}=await load('scripts/enterprise/bootstrap-executables.mjs'));
 ({runSuiteProcess}=await load('scripts/enterprise/suite-process.mjs'));
 ({allocatedBytes}=await load('scripts/enterprise/retention.mjs'));
 ({openCalibrationChunks,verifyCalibrationObject,calibrationInventory}=await load('scripts/enterprise/calibration-chunks.mjs'));
 ({validateCalibrationProof}=await load('scripts/enterprise/calibration-proof.mjs'));
 ({currentContracts}=await load('scripts/enterprise/fresh-plan.mjs'));
 ({calibrationSuites,calibrationDeadline}=await load('scripts/enterprise/retention-calibration.mjs'));
 }));
 if(loaded.failed)failStartup(loaded);
 const prepared=await capture(()=>{
 const profile=JSON.parse(fs.readFileSync(join(here,'operator-limits.json'))),inputs=JSON.parse(fs.readFileSync(join(here,'operator-deadline-inputs.json')));
 deadlines=validateHostDeadlineProfile(profile,inputs);const {plan}=currentContracts(repo);
 assert.deepEqual(calibrationSuites(plan),inputs.suites,'original eight suite definitions changed');assert.equal(plan.contractDigest,inputs.contractDigest);
 assert.equal(calibrationDeadline(plan,repo),deadlines.calibrationProcessTimeoutMs,'actual product enclosing deadline differs');
 for(const [name,h]of Object.entries(inputs.sourceFileSha256))assert.equal(sha(fs.readFileSync(join(repo,name))),h,'deadline source changed');
 receipt('actual-deadline-readback.json',{time:new Date().toISOString(),...deadlines,sourceCandidateSha256:inputs.sourceCandidateSha256,originalEightSuitesExact:true,paidCallsMade:0,formalAcceptance:false});
 // Source generation precedes the diagnostic service, so even a helper
 // failure can only publish with the complete source reservation established.
 manifest=releaseSource(repo,runtime);binding=qualificationBinding(manifest);sourceRaw=boundedJSON(manifest,31*MiB,'startup source manifest').subarray(0,-1);
 sourcePacked=gzipSync(sourceRaw,{level:9});assert(gunzipSync(sourcePacked).equals(sourceRaw));
 // Exact source and prepared receipts are admitted together after capture.
 // Measuring source against unreduced startup maxima rejects eligible inputs.
 receipt('host-qualification/source-binding.json',{purpose:'ACTUAL_OPERATOR_TEST_INPUT_NOT_APPROVAL',binding,sourceManifestSha256:sha(sourceRaw),sourceManifestBytes:sourceRaw.length,sourceManifestGzipSha256:sha(sourcePacked)});
 const controls=fs.readdirSync(here).filter(n=>!['active','host-qualification'].includes(n)).map(n=>join(here,n));
 try{canonical=operatorRetainedRoots([...new Set([...counted.filter(p=>p!==here),...controls])],allocatedBytes,join(here,diagnosticPath));}
 catch(e){retainedFailure=true;throw e;}
 receipt('retained-root-descriptor.json',canonical.receipt);
 initialCapacity=boundedJSON(measureOwnedLiveRecords(counted,{run:here,volume,liveCapacityBytes:limit,exportReserveBytes:exportReserve,sourceReserveBytes:128*MiB}),MiB,'live capacity');
 assert.equal(JSON.parse(initialCapacity).status,'PASS','complete live active-record cap');
 });
 // Admission precedes ALL publication, including retained-helper failures.
 // Diagnostics also remain attached in memory if admission or I/O fails; the
 // original failure stays primary. No failure grants producer/cleanup authority.
 const diagnostics=prepared.diagnostics.map(([path,raw])=>{
  const relative=startupDiagnosticPaths.find(p=>join(here,p)===path);
  assert(relative,'exact startup diagnostic publication path');return [relative,raw];
 });
 if(prepared.failed&&!retainedFailure)failStartup(prepared);
 let budgetRaw,destinationBound;
 try{
  allocation.admitStartup(prepared.failed?diagnostics:[...receipts,...diagnostics],{diagnosticsOnly:prepared.failed,sourceManifest:sourcePacked});
  const budget=allocation.budget();destinationBound=budget.exportOverheadBytes;
  budgetRaw=boundedJSON(budget,4096,'budget');
  for(const [path,raw]of diagnostics)allocation.write(path,raw);
  if(!prepared.failed){
   for(const [path,raw]of receipts)allocation.write(path,raw);
   allocation.write('host-qualification/source-manifest.json.gz',sourcePacked);
   allocation.write('export-budget.json',budgetRaw);
   allocation.write('live-active-capacity.json',initialCapacity);
  }
 }catch(error){
  if(prepared.failed){
   try{prepared.error.startupPublicationError=error;}catch{}
   failStartup({...prepared,publicationError:error});
  }
  try{error.startupDiagnostics=prepared.diagnostics;}catch{}
  failStartup({failed:true,error,diagnostics:prepared.diagnostics});
 }
 if(prepared.failed)failStartup(prepared);
 allocation.stage('startup');
 const retainedPaths=[...canonical.paths,join(here,'actual-deadline-readback.json'),join(here,'retained-root-descriptor.json')];
 const started=Date.now();let lastAggregateCheck=Date.now();
 let producerActive=true;
 const recheck=()=>{
  canonical.recheck();assert(!cancelled(),'operator cancelled');
  if(Date.now()-lastAggregateCheck>=30000){const capacity=measureOwnedLiveRecords(counted,{run:here,volume,liveCapacityBytes:limit,exportReserveBytes:exportReserve,sourceReserveBytes:128*MiB});allocation.write('live-active-capacity.json.tmp',boundedJSON(capacity,MiB,'live capacity'));fs.renameSync(join(here,'live-active-capacity.json.tmp'),join(here,'live-active-capacity.json'));allocation.measure();assert.equal(capacity.status,'PASS','complete live active-record cap');lastAggregateCheck=Date.now();}assert(Date.now()-started<deadlines.wholeOperatorTimeoutMs,'derived finite model-free operator deadline');
  const host=statfs(here),disk=statfs(volume);assert(host.bavail*host.bsize>30*1024**3,'host free floor');
  assert(disk.blocks*disk.bsize<=limit);assert(disk.bavail*disk.bsize>=128*MiB,'calibration source reserve');
  assert(allocatedBytes(retainedPaths)+limit+exportReserve<=20*1024**3,'aggregate 20 GiB cap');
  const measured=allocation.measure();
  if(producerActive)assert(measured.chargedBytes<=destinationBound,'destination exceeded bound issued to calibration producer');
 };
 recheck();
 const argv=[manifest.bootstrapExecutables.node.target,join(repo,'scripts/enterprise/retention-calibration.mjs'),output,runtime,'--export-budget',join(here,'export-budget.json'),sha256(budgetRaw)];
 console.log(JSON.stringify({purpose:'ACTUAL_B00_CALIBRATION_STARTED_NOT_APPROVAL',argv,paidCallsMade:0,binding}));
 const result=await runSuiteProcess({argv,cwd:repo,env:{...preparationEnvironment(manifest.bootstrapExecutables),TMPDIR:join(volume,'write/tmp')},stdout:'pipe',stderr:'pipe',captureLimit:4*MiB,timeoutMs:deadlines.calibrationProcessTimeoutMs,recheck});
 producerActive=false;
 if(result.supervision.cleanupConfirmed)allocation.observeClosedSource(result.supervision);
 allocation.write('host-qualification/calibration.stdout.log',Buffer.from(result.stdoutBase64,'base64'));
 allocation.write('host-qualification/calibration.stderr.log',Buffer.from(result.stderrBase64,'base64'));
 const processRecord={...result,error:result.error?.message??null,argv,cwd:repo};
 const packedProcess=packProcessReceipt(processRecord);
 allocation.write('host-qualification/calibration.process.json',packedProcess);
 const restored=readProcessReceipt(readRetainedFile(join(hostRoot,'calibration.process.json'),{maxBytes:packedProcess.length}),
  (name,bytes)=>readRetainedFile(join(hostRoot,name),{maxBytes:bytes}));
 assert(restored.equals(boundedJSON(processRecord,processReceiptLimit,'process')),'calibration process readback');
 assert(result.supervision.cleanupConfirmed,'calibration producer cleanup unconfirmed; retain ownership');
 // Retain every persisted attempt, including failure receipts and orphaned objects.
 // If the producer could not seal its working tree, preserve the mounted original.
 assert(fs.existsSync(join(output,'calibration.json')),'Calibration producer stopped without sealed result: '+(result.error?.message??('exit='+result.status+' signal='+result.signal)));
 const value=JSON.parse(fs.readFileSync(join(output,'calibration.json')));
 assert(value.workingArchive&&!value.preservationError,'calibration working archive incomplete; retain original mounted evidence');
 if(value.status==='passed')assert.equal(value.packingReservations?.length,value.suites.length+1,'missing calibration pack bound');
 allocation.recordPackingBounds(value.packingReservations,destinationBound,16*MiB);
 const portable=openCalibrationChunks(output,value.workingArchive).verify();
 const workingOwner=JSON.parse(fs.readFileSync(join(output,'calibration-start.json'))).owner;
 let sourceIdentities;
 const verifySource=()=>{
  const st=fs.lstatSync(join(output,'working'));assert.deepEqual({dev:st.dev,ino:st.ino},workingOwner,'owned source replaced');
  const links=portable.manifest.entries.filter(e=>e.type==='link');
  const actual=calibrationInventory(output,'working',links).files.entries;
  const expected=portable.files.map(({path,bytes,sha256})=>({path,sha256,bytes})).sort((a,b)=>a.path.localeCompare(b.path,'en'));
  assert.deepEqual(actual,expected,'raw source changed after archive');
  const identities=[];function walk(p){const s=fs.lstatSync(p);identities.push({path:p,dev:s.dev,ino:s.ino,mode:s.mode,size:s.size,mtimeMs:s.mtimeMs,ctimeMs:s.ctimeMs});if(s.isDirectory())for(const n of fs.readdirSync(p).sort())walk(join(p,n));}walk(join(output,'working'));
  if(sourceIdentities)assert.deepEqual(identities,sourceIdentities,'raw source identity changed');else sourceIdentities=identities;
 };verifySource();
 for(const dir of ['chunks','manifests'])if(fs.existsSync(join(output,dir)))
  for(const name of fs.readdirSync(join(output,dir)))verifyCalibrationObject(output,dir+'/'+name);
 allocation.admitProofCopies();
 const evidence=allocation.copyProof();
 allocation.measure();
 const ref=p=>{const raw=fs.readFileSync(join(hostRoot,p));return{path:p,bytes:raw.length,sha256:sha(raw)};};
 const proof={record:ref('calibration.json'),working:ref(value.workingArchive.path),chunks:portable.objects.map(e=>ref(e.path))};
 allocation.write('host-qualification/calibration-proof.json',boundedJSON(proof,4*MiB,'proof'));
 let failure=result.error?.message??null,validation=null;
 try{assert.equal(result.status,0);assert.equal(result.signal,null);assert(result.capture.complete);validation=validateCalibrationProof(proof,manifest,currentContracts(repo).plan,p=>fs.readFileSync(join(hostRoot,p)));}
 catch(e){failure??=e.message;}
 verifyReleaseSource(repo,runtime,manifest);recheck();
 assert(gunzipSync(fs.readFileSync(join(hostRoot,'source-manifest.json.gz'))).equals(sourceRaw));
 const outcome={purpose:'ACTUAL_UNCHANGED_B00_RETENTION_CALIBRATION_NOT_APPROVAL',startedAt:new Date(started).toISOString(),finishedAt:new Date().toISOString(),binding,status:failure?'FAILED':'PASSED',failure,
  calibrationStatus:value.status,calibrationFailure:value.failure??null,suites:value.suites.map(s=>({id:s.id,exitCode:s.exitCode,error:s.error})),validation,proof,evidence,
  exactReadback:true,archivedFiles:portable.files.length,archivedRawBytes:portable.rawBytes,archivedStoredBytes:portable.storedBytes,allocatedExportBytes:allocation.measure().chargedBytes,exportReservationBytes:exportReserve,
  cases:[{caseId:'B00-calibration',failure}],paidCallsMade:0,formalEnterpriseAcceptance:false};
 allocation.write('host-qualification/operator-outcome.json',boundedJSON(outcome,8*MiB,'outcome'));console.log(JSON.stringify({purpose:outcome.purpose,status:outcome.status,suites:outcome.suites.length,failure,calibrationFailure:outcome.calibrationFailure,validation}));
 return {outcome,allocation,output,verifySource(){verifySource();allocation.verifyClosedSource();},recheck,deadlineAt:started+deadlines.wholeOperatorTimeoutMs,sourcePreserved:true,cleanupAuthorized:false};
}
