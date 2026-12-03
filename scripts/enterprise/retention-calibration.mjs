import {resolveExecutionSuiteDeadline,enclosingCalibrationDeadline} from './execution-deadlines.mjs';
// Runs the actual B00 definitions for storage calibration, outside formal
// enterprise progress. Its receipts can never serve as batch approvals.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {currentContracts} from './fresh-plan.mjs';
import {freshInputs} from './fresh-inputs.mjs';
import {hash,snapshot,confined,parseTap} from './evidence.mjs';
import {suitesFor,ownedSuiteOutput} from './gate-execution.mjs';
import {runSuiteProcess} from './suite-process.mjs';
import {bootstrapExecutables,preparationEnvironment} from './bootstrap-executables.mjs';
import {verifyFreshRuntime} from '../native-controls/fresh-runtime.mjs';
import {describeRuntime} from '../native-controls/describe-runtime.mjs';
import {encode,publishExclusive} from './product-transaction.mjs';
import {gateToolchain,gateEnvironment} from './gate-toolchain.mjs';
import {releaseSource,preparedFiles} from './release-source.mjs';
import {packCalibrationWorking,readCalibrationWorking,readCalibrationWorkingBytes,calibrationExportAllocation,calibrationReceiptAllocation} from './calibration-storage.mjs';
import {packCalibrationChunks,openCalibrationChunks,calibrationInventory,calibrationChunkLimits} from './calibration-chunks.mjs';
import {verifyPreparedDependencies} from './prepared-dependencies.mjs';
import {validateExportBudget,readExportBudget,boundedJSON,producerReceiptLimit,roundAllocation,exportLimit} from './operator-calibration.mjs';

export function calibrationSuites(plan){return suitesFor(plan,plan.batches.find(b=>b.id==='B00').issueIds);}
export function calibrationDeadline(plan,rootOrVerificationPlan){return enclosingCalibrationDeadline(calibrationSuites(plan),rootOrVerificationPlan);}
export function calibrationSuiteOutput(unitRoot){return ownedSuiteOutput(unitRoot);}
// While the child owns publication, the immutable destination budget remains
// outstanding. The live source records occupy additional blocks. Reserve each
// future source receipt until its exclusive publication has completed.
function futureSourceReceiptBytes(root,receipts) {
 const unit=Math.max(4096,fs.statfsSync(root).bsize);
 let bytes=0;
 for(const path of receipts){
  assert(!fs.existsSync(join(root,path)),'unexpected existing producer receipt: '+path);
  bytes+=roundAllocation(producerReceiptLimit(path),unit)+2*unit;
 }
 return bytes;
}
function admitSourceWrite(root,path,raw,budget,remaining) {
 if(budget?.schemaVersion!==2)return;
 const archives=['chunks','manifests'].map(n=>join(root,n)).filter(p=>fs.existsSync(p));
 const archiveBytes=archives.length?calibrationExportAllocation(archives).chargedBytes:0;
 const unit=Math.max(4096,fs.statfsSync(root).bsize);
 const sourceBytes=calibrationReceiptAllocation(root)+futureSourceReceiptBytes(root,remaining)+archiveBytes+roundAllocation(raw.length,unit)+2*unit;
 assert(sourceBytes+budget.exportOverheadBytes<=exportLimit,
  `source receipt reservation for ${path}: source=${sourceBytes} destination=${budget.exportOverheadBytes} limit=${exportLimit}`);
}
function publishReceipt(root,path,value,budget,remaining=[]) {
 const raw=budget?boundedJSON(value,producerReceiptLimit(path),path):encode(value);
 admitSourceWrite(root,path,raw,budget,remaining);publishExclusive(root,path,raw);
}
// Keep this boundary independent of source inventory: an invalid artifact must
// fail qualification without erasing the command's actual output and exit.
export function recordCalibrationSuite(outputRoot,value,n,suite,result,inputDigests,links=[],externalBudget,remaining=[]){
 const directory=value.incompleteSuite.directory;
 Object.assign(value.incompleteSuite,{exitCode:result.status,signal:result.signal,error:result.error?.message??null,
  capture:result.capture,supervision:result.supervision,finishedAt:new Date().toISOString()});
 const stdout=directory+'/stdout.tap',stderr=directory+'/stderr.log';
 if(!externalBudget)publishExclusive(outputRoot,`suite-${n}-execution.json`,encode(value.incompleteSuite));
 publishExclusive(outputRoot,stdout,Buffer.from(result.stdoutBase64,'base64'));
 publishExclusive(outputRoot,stderr,Buffer.from(result.stderrBase64,'base64'));
 if(externalBudget)publishReceipt(outputRoot,`suite-${n}-execution.json`,value.incompleteSuite,externalBudget,remaining);
 const row={id:suite.id,argv:suite.command,definitionHash:hash(JSON.stringify(suite)),exitCode:result.status,signal:result.signal,error:result.error?.message??null,
  capture:result.capture,supervision:result.supervision,directory,stdout,stderr,stdoutHash:hash(fs.readFileSync(join(outputRoot,stdout))),
  stderrHash:hash(fs.readFileSync(join(outputRoot,stderr))),
  ...(value.schemaVersion===3?calibrationInventory(outputRoot,directory,links):{files:snapshot(outputRoot,[directory])}),...inputDigests()};
 value.suites.push(row);delete value.incompleteSuite;
 assert.equal(row.exitCode,0);assert.equal(row.error,null);assert(row.capture.complete&&row.supervision.cleanupConfirmed);
 parseTap(result.stdout,suite.requiredAssertions);
 return row;
}
export function finalizeCalibration(outputRoot,owner,value,chunkOptions){
 if(value.status==='running')value.status='passed';
 try{
  const rows=[...value.suites,...(value.incompleteSuite?[value.incompleteSuite]:[])];
  value.workingArchive=value.schemaVersion===3?
   packCalibrationChunks(outputRoot,'working',owner,rows,{...chunkOptions,previous:chunkOptions?.retainSource?[]:value.suites.filter(s=>s.archive).map(s=>s.archive)}):
   packCalibrationWorking(outputRoot,owner,rows);
 }
 catch(error){value.status='failed';value.preservationError=error.message;}
 publishReceipt(outputRoot,'calibration.json',value,chunkOptions?.budget??(chunkOptions?.retainSource?{schemaVersion:1}:undefined));
 return value;
}
export function validateCalibration(sourceRoot,outputRoot,value,expected){
 const archived=value.workingArchive?(value.schemaVersion===3?openCalibrationChunks(outputRoot,value.workingArchive).verify():readCalibrationWorking(outputRoot,value.workingArchive)):null;
 return checkCalibration(outputRoot,value,expected,archived);
}
export function validateArchivedCalibration(value,expected,packed,readChunk){
 assert(value.workingArchive,'portable calibration requires exact working archive');
 const archived=value.schemaVersion===3?openCalibrationChunks(null,value.workingArchive,p=>p===value.workingArchive.path?packed:readChunk(p)).verify():readCalibrationWorkingBytes(packed,value.workingArchive);
 assert(Array.isArray(expected.preparedProjection)&&expected.preparedProjection.length,'reviewed calibration projection required');
 for(const e of expected.preparedProjection){
  const raw=archived.get('working/'+e.path);assert(raw,'calibration source file missing');
  assert.equal(raw.length,e.bytes);assert.equal(hash(raw),e.sha256,'calibration source file changed');
 }
 assert.equal(value.executionInputsDigest,hash(JSON.stringify({entries:expected.preparedProjection,runtimeDigest:expected.runtimeDigest})),
  'calibration materialized input digest changed');
 return checkCalibration(null,value,expected,archived);
}
function checkCalibration(outputRoot,value,expected,archived){
 assert([2,3].includes(value.schemaVersion));assert.equal(value.purpose,'ENGINEERING_B00_RETENTION_CALIBRATION');
 assert.equal(value.status,'passed','calibration has failed or incomplete suites');
 for(const key of ['sourceDigest','runtimeDigest'])assert.equal(value[key],expected[key],'calibration '+key);
 assert.deepEqual(value.suites.map(s=>s.id),expected.suites.map(s=>s.id),'complete exact B00 suite set');
 let upper=0;const unique=new Map();let totalRaw=0;
 const read=name=>archived?archived.get(name):fs.readFileSync(confined(outputRoot,name));
 for(const [n,row] of value.suites.entries()){
  const suite=expected.suites[n];assert.equal(row.definitionHash,hash(JSON.stringify(suite)));
  assert.deepEqual(row.argv,suite.command);assert.equal(row.exitCode,0);assert.equal(row.signal,null);assert.equal(row.error,null);
  assert(row.capture.complete&&row.supervision.cleanupConfirmed,'incomplete output or live suite process');
  assert.equal(row.inputsAfter,value.executionInputsDigest,'materialized source changed during calibration');
  assert.equal(row.sourceInputsAfter,value.sourceDigest,'source changed during calibration');
  const entries=archived?(value.schemaVersion===3?archived.files.filter(e=>e.path.startsWith(row.directory+'/')).map(({path,sha256,bytes})=>({path,sha256,bytes})):
   [...archived].filter(([p])=>p.startsWith(row.directory+'/')).map(([path,b])=>({path,sha256:hash(b),bytes:b.length}))).sort((a,b)=>a.path.localeCompare(b.path,'en')):null;
  assert.deepEqual(archived?{entries,digest:hash(JSON.stringify(entries))}:snapshot(outputRoot,[row.directory]),row.files,'calibration file set changed');
  const stdout=read(row.stdout).toString('utf8'),stderr=read(row.stderr);
  assert.equal(hash(stdout),row.stdoutHash);assert.equal(hash(stderr),row.stderrHash);
  parseTap(stdout,suite.requiredAssertions);
  upper=Math.max(upper,row.files.entries.reduce((sum,e)=>sum+e.bytes,0));
  for(const e of row.files.entries){totalRaw+=e.bytes;if(unique.has(e.sha256))assert.equal(unique.get(e.sha256),e.bytes);else unique.set(e.sha256,e.bytes);}
  if(value.schemaVersion===3){
   const links=archived.manifest.entries.filter(e=>e.type==='link'&&e.path.startsWith(row.directory+'/')).map(({path,target,canonicalTarget,dependencySha256})=>({path,target,canonicalTarget,dependencySha256}));
   assert.deepEqual(links,row.links,'calibration dependency links changed');
  }
 }
 assert(upper>0,'empty calibration');return {measuredRecordUpperBound:upper,suites:value.suites.length,
  ...(value.schemaVersion===3?{measuredOccurrenceRawBytes:totalRaw,measuredOccurrenceUniqueBytes:[...unique.values()].reduce((a,b)=>a+b,0),storedWorkingBytes:archived.storedBytes}: {})};
}
// Explicit dependency seams permit finite fixtures to execute this orchestration
// and its actual packing/recording call sites without a provider or full8 run.
export async function runCalibration(root,outputRoot,selectedRuntime=join(root,'node_modules/takt'),externalBudget,services={}){
 const {verifyFreshRuntime:verifyRuntime,describeRuntime:describe,freshInputs:inputs,currentContracts:contracts,
  bootstrapExecutables:executablesFor,gateToolchain:toolchainFor,releaseSource:sourceFor,preparedFiles:filesFor,
  verifyPreparedDependencies:verifyDependencies,runSuiteProcess:runProcess,gateEnvironment:environment,
  resolveExecutionSuiteDeadline:deadline}= {...{verifyFreshRuntime,describeRuntime,freshInputs,currentContracts,bootstrapExecutables,
   gateToolchain,releaseSource,preparedFiles,verifyPreparedDependencies,runSuiteProcess,gateEnvironment,resolveExecutionSuiteDeadline},...services};
 if(externalBudget!==undefined)externalBudget=validateExportBudget(externalBudget,outputRoot);
 root=fs.realpathSync(root);outputRoot=resolve(outputRoot);
 assert(!outputRoot.startsWith(root+'/')&&outputRoot!==root,'calibration output must be outside authored source');
 assert(!fs.existsSync(outputRoot),'calibration destination must be new');
 const runtime=fs.realpathSync(selectedRuntime);verifyRuntime(runtime);
 const runtimeDigest=hash(JSON.stringify(describe(runtime))),binding={verified:true,digest:runtimeDigest};
 const source=inputs(root,binding),executables=executablesFor(),plan=contracts(root).plan,toolchain=toolchainFor(root,executables);
 const definitions=calibrationSuites(plan),value={schemaVersion:3,purpose:'ENGINEERING_B00_RETENTION_CALIBRATION',
  sourceDigest:source.digest,runtimeDigest,executables,toolchain,status:'running',suites:[]};
 fs.mkdirSync(outputRoot);
 const working=join(outputRoot,'working'),manifest=sourceFor(root,runtime),files=filesFor(root,manifest);
 const free=fs.statfsSync(outputRoot),copyBytes=[...files.values()].reduce((n,b)=>n+b.length,0);
 assert(free.bavail*free.bsize>=128*1024**2+copyBytes+164*1024**2,'calibration materialization and next suite reserve');
 fs.mkdirSync(working);
 const stat=fs.lstatSync(working),owner={dev:stat.dev,ino:stat.ino};
 for(const [name,raw] of files){const p=confined(working,name);fs.mkdirSync(join(p,'..'),{recursive:true});fs.writeFileSync(p,raw);}
 // The selected next runtime may differ from the sealed engineering engine.
 // Build a small dependency projection; never rewrite the live node_modules.
 const dependencyRoot=join(outputRoot,'dependencies'),modules=join(dependencyRoot,'node_modules');
 fs.mkdirSync(modules,{recursive:true});
 for(const entry of manifest.preparedDependencies.entries)fs.symlinkSync(entry.target,join(modules,entry.name));
 fs.symlinkSync(modules,join(working,'node_modules'));
 const dependencySha256=hash(encode(manifest.preparedDependencies));
 // Exact recipes only: the main materialization and fresh-baseline's retained
 // nested working tree. A similarly named link elsewhere still refuses.
 const links=[{path:'working/node_modules',target:modules,canonicalTarget:fs.realpathSync(modules),dependencySha256},
  ...definitions.flatMap((suite,n)=>suite.path==='scripts/enterprise/baseline.mjs'?[{path:`working/evidence/enterprise/calibration/suite-${n}/artifacts/working/node_modules`,
   target:join(working,'node_modules'),canonicalTarget:fs.realpathSync(modules),dependencySha256}]:[])];
 const chunkOptions={links,verifyDependencies:()=>verifyDependencies(dependencyRoot,runtime,manifest.preparedDependencies),
  ...(externalBudget?{exportOverheadBytes:externalBudget.exportOverheadBytes,retainSource:true,budget:externalBudget}:{})};
 if(externalBudget?.schemaVersion===2){
  value.packingReservations=[];
  chunkOptions.onCapacity=receipt=>value.packingReservations.push(receipt);
 }
 chunkOptions.verifyDependencies();
 value.executionInputsDigest=inputs(working,binding).digest;
 value.materialization={purpose:'ENGINEERING_ONLY_UNREGISTERED_NO_PROGRESS',sourceManifestSha256:hash(encode(manifest)),bytes:copyBytes};
 // A failed child may leave a nested source tree with dependency symlinks.
 // Preserve its execution result before strict receipt inventory: inventory
 // failure must not erase the original failure or suppress calibration.json.
 const startValue={...value,owner,definitions,startedAt:new Date().toISOString()};
 const remainingReceipts=after=>['calibration.json',...definitions.slice(after).map((_,i)=>`suite-${after+i}-execution.json`)];
 publishReceipt(outputRoot,'calibration-start.json',startValue,externalBudget,remainingReceipts(0));
 try{for(const [n,suite] of definitions.entries()){
  const directory=`working/evidence/enterprise/calibration/suite-${n}`,absolute=join(outputRoot,directory);fs.mkdirSync(absolute,{recursive:true});
  value.incompleteSuite={id:suite.id,argv:suite.command,directory,startedAt:new Date().toISOString(),supervision:{cleanupConfirmed:false}};
  const env={...environment(working,executables,toolchain),...calibrationSuiteOutput(absolute)};
  const check=async()=>{
   assert.equal(inputs(root,binding).digest,source.digest,'calibration input changed');
   assert.equal(inputs(working,binding).digest,value.executionInputsDigest,'calibration materialization changed');
   const free=fs.statfsSync(outputRoot);assert(free.bavail*free.bsize>=128*1024**2,'calibration 128 MiB reserve');
  };
  const result=await runProcess({argv:suite.command,cwd:working,env,stdout:'pipe',stderr:'pipe',captureLimit:4*1024**2,
   timeoutMs:deadline(suite,root),recheck:check});
  try{recordCalibrationSuite(outputRoot,value,n,suite,result,()=>({inputsAfter:inputs(working,binding).digest,sourceInputsAfter:inputs(root,binding).digest}),links,externalBudget,remainingReceipts(n+1));}
  catch(error){value.status='failed';value.failure={suiteId:suite.id,error:error.message};}
  const row=value.suites.at(-1);
  if(row?.id===suite.id){
   // Keep the final working manifest's full existing maximum available while
   // admitting intermediate suites. Finalization replaces this future reserve
   // with its exact prospective manifest; it never charges that manifest twice.
   const suiteOptions=externalBudget?{...chunkOptions,exportOverheadBytes:chunkOptions.exportOverheadBytes+calibrationChunkLimits.manifest}:chunkOptions;
   if(externalBudget?.schemaVersion===2)suiteOptions.futureSourceReceiptBytes=futureSourceReceiptBytes(outputRoot,remainingReceipts(n+1));
   const st=fs.lstatSync(absolute);row.archive=packCalibrationChunks(outputRoot,directory,{dev:st.dev,ino:st.ino},[result],suiteOptions);
  }
  if(value.status==='failed')break;
 }}catch(error){value.status='failed';value.failure={suiteId:value.incompleteSuite?.id??null,stage:'recording-or-execution',error:error.message};}
 if(externalBudget?.schemaVersion===2)chunkOptions.futureSourceReceiptBytes=futureSourceReceiptBytes(outputRoot,['calibration.json']);
 finalizeCalibration(outputRoot,owner,value,chunkOptions);
 if(value.status==='passed')validateCalibration(root,outputRoot,value,{sourceDigest:source.digest,runtimeDigest,suites:definitions});
 return value;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 assert([3,4,7].includes(process.argv.length),'usage: retention-calibration.mjs NEW_OUTPUT_DIRECTORY [VERIFIED_NEXT_RUNTIME [--export-budget FILE SHA256]]');
 if(process.argv.length===7)assert.equal(process.argv[4],'--export-budget','unknown calibration option');
 const budget=process.argv.length===7?readExportBudget(process.argv[5],process.argv[6],process.argv[2]):undefined;
 const result=await runCalibration(resolve(import.meta.dirname,'../..'),process.argv[2],process.argv[3],budget);
 console.log(JSON.stringify({status:result.status,suites:result.suites.length,failure:result.failure}));
 if(result.status!=='passed')process.exitCode=1;
}
