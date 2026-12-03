import {runOperatorHostCases} from "../../scripts/enterprise/operator-host-cases.mjs";
import {captureStartupDiagnostic} from "../../scripts/enterprise/operator-calibration.mjs";
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {gzipSync,gunzipSync} from 'node:zlib';
import {runOperatorHostCasesAdapter} from '../../scripts/enterprise/operator-host-cases-adapter.mjs';
import {calibrationExportAllocation} from '../../scripts/enterprise/calibration-storage.mjs';
import {readExportBudget,processReceiptLimit,roundAllocation,MiB,sha256,sourceOnlyBinding,startupDiagnosticPaths} from '../../scripts/enterprise/operator-calibration.mjs';
import {runSuiteProcess} from '../../scripts/enterprise/suite-process.mjs';
import {calibrationFixture,loadActualModule,fixtureTests} from './retention-calibration.test.mjs';
const baseline=process.env.ALLOCATION_BASELINE==='1',repo=resolve(import.meta.dirname,'../..');
const test=fixtureTests(join(repo,'tests/enterprise/operator-host-cases.test.mjs'));
export async function operatorFixture(t,{ballast=false,failSuite=false,count=2}={}){
 const f=await calibrationFixture(t,{count,failSuite}),here=join(f.root,'operator'),volume=join(f.root,'volume');fs.mkdirSync(here);fs.mkdirSync(join(volume,'write/tmp'),{recursive:true});
 const output=join(volume,'write/calibration'),manifest={bootstrapExecutables:{node:{target:process.execPath}},preparedDependencies:{entries:[]}};
 fs.writeFileSync(join(here,'operator-limits.json'),'{}');fs.writeFileSync(join(here,'operator-deadline-inputs.json'),JSON.stringify({suites:f.suites,contractDigest:f.plan.contractDigest,sourceFileSha256:{},sourceCandidateSha256:'fixture'}));
 if(ballast){for(let n=0;n<4;n++)fs.writeFileSync(join(here,'top-'+n),Buffer.alloc(31*MiB,70));fs.writeFileSync(join(here,'top-tail'),Buffer.alloc(3*MiB,70));}
 const calls=[],retained={paths:[],receipt:{fixture:true},recheck(){calls.push('canonical.recheck');}},statfsSync=p=>p===here?{bavail:40*1024**3/4096,bsize:4096}:{blocks:2*1024**3/4096,bsize:4096,bavail:1024**3/4096};
 const modules={
  'scripts/enterprise/release-source.mjs':{releaseSource:()=>manifest,verifyReleaseSource:()=>calls.push('verifyReleaseSource')},
  'scripts/enterprise/native-qualification.mjs':{qualificationBinding:()=>({fixture:true})},
  'scripts/enterprise/bootstrap-executables.mjs':{preparationEnvironment:()=>({...process.env})},
  'scripts/enterprise/suite-process.mjs':{runSuiteProcess:async options=>{
   calls.push({argv:options.argv});await options.recheck();
   const budget=options.argv.length===7?readExportBudget(options.argv[5],options.argv[6],output):undefined;
   const value=await f.producer.runCalibration(f.source,output,f.runtime,budget);
   const result=await runSuiteProcess({argv:[process.execPath,'-e',`console.log(${JSON.stringify(JSON.stringify({status:value.status}))});process.exitCode=${value.status==='passed'?0:1}`],cwd:f.root,env:process.env,stdout:'pipe',stderr:'pipe',captureLimit:4*MiB,timeoutMs:5000,recheck:async()=>{}});
   fs.writeFileSync(join(f.root,'operator-child.json'),JSON.stringify({argv:options.argv,...result,error:result.error?.message??null},null,2));return result;
  }},
  'scripts/enterprise/retention.mjs':await import('../../scripts/enterprise/retention.mjs'),
  'scripts/enterprise/calibration-chunks.mjs':await import('../../scripts/enterprise/calibration-chunks.mjs'),
  'scripts/enterprise/calibration-proof.mjs':{validateCalibrationProof:()=>{calls.push('validateCalibrationProof');return {fixture:true};}},
  'scripts/enterprise/fresh-plan.mjs':{currentContracts:()=>({plan:f.plan})},
  'scripts/enterprise/retention-calibration.mjs':f.producer
 };
 const services={operatorRetainedRoots:()=>retained,validateHostDeadlineProfile:()=>({calibrationProcessTimeoutMs:10000,wholeOperatorTimeoutMs:20000}),
  measureOwnedLiveRecords:()=>({status:'PASS',fixture:true}),statfsSync,load:async p=>{assert(modules[p],p);return modules[p];}};
 const callerFiles=[{path:'terminal.json',role:'terminal',maxBytes:MiB},{path:'result.json',role:'result',maxBytes:MiB},{path:'final-manifest.json',role:'manifest',maxBytes:MiB}];
 const options={repo:f.source,runtime:f.runtime,volume,here,counted:[],limit:2*1024**3,exportReserve:128*MiB,cancelled:()=>false,
  exportContract:{sourceOnly:['operator-limits.json','operator-deadline-inputs.json'].map(n=>sourceOnlyBinding(here,n)),callerFiles}};
 const finalRecords=async outcome=>callerFiles.map(e=>({path:e.path,value:{status:outcome.status,fixture:true}}));
 let run=()=>runOperatorHostCasesAdapter(options,services,finalRecords);
 if(baseline){const old=await loadActualModule('scripts/enterprise/operator-host-cases.mjs',{before:resolve('../allocation-scratch/operator-basis.mjs'),
   mocks:{'node:fs':{default:{...fs,statfsSync}},'./operator-retained-roots.mjs':{operatorRetainedRoots:services.operatorRetainedRoots},
    '../tools/model-free-deadline-policy-v3.mjs':{validateHostDeadlineProfile:services.validateHostDeadlineProfile},'./owned-live-capacity.mjs':{measureOwnedLiveRecords:services.measureOwnedLiveRecords}},
   dynamic:url=>{const p=new URL(url).pathname.slice(f.source.length+1);assert(modules[p],p);return modules[p];}});run=()=>old.runOperatorHostCases(options);}
 return {...f,here,volume,output,options,services,calls,run,finalRecords,modules,retained};
}
// Observe the actual entry boundary, including directory metadata and source
// identities. Evidence snapshots live outside the measured export tree.
function startupSnapshot(root,excluded=[]){
 const entries=[];let chargedBytes=0;
 function walk(p,rel){const s=fs.lstatSync(p),charge=excluded.includes(rel)?0:Math.max(s.isDirectory()?4096:0,Math.ceil(s.size/4096)*4096,s.blocks*512);
  chargedBytes+=charge;entries.push({path:rel,dev:s.dev,ino:s.ino,mode:s.mode,bytes:s.size,blocks:s.blocks,mtimeMs:s.mtimeMs,ctimeMs:s.ctimeMs,charge,sha256:s.isFile()?sha256(fs.readFileSync(p)):null});
  if(s.isDirectory())for(const n of fs.readdirSync(p).sort())walk(join(p,n),rel?rel+'/'+n:n);
 }walk(root,'');return {chargedBytes,entries};
}
export async function startupAttempt(f){
 const exclusions=f.options.exportContract?.sourceOnly?.map(e=>e.name)??[],before=startupSnapshot(f.here,exclusions),sourceBefore={repo:startupSnapshot(f.source),volume:startupSnapshot(f.volume)};
 fs.writeFileSync(join(f.root,'startup-before.json'),JSON.stringify({before,sourceBefore},null,2));
 let error,result;try{result=await f.run();}catch(e){error=e;}
 const after=startupSnapshot(f.here,exclusions),sourceAfter={repo:startupSnapshot(f.source),volume:startupSnapshot(f.volume)},producerCalls=f.calls.filter(c=>c.argv).length;
 fs.writeFileSync(join(f.root,'startup-after.json'),JSON.stringify({after,sourceAfter,producerCalls,error:error?.message??null,result},null,2));
 return {before,after,sourceBefore,sourceAfter,producerCalls,error,result};
}
test('R1 actual adapter rejects near and exact cap with zero export mutation',{skip:baseline},async t=>{
 for(const slack of [4096,0])await t.test('slack-'+slack,async t=>{
  const f=await operatorFixture(t,{count:1});
  fs.mkdirSync(join(f.output,'working'),{recursive:true});fs.writeFileSync(join(f.output,'working/prior-evidence'),'source custody must survive admission refusal');
  for(let n=0;n<4;n++){const p=join(f.here,'retained-'+n);fs.writeFileSync(p,'');fs.truncateSync(p,31*MiB);}
  const tail=join(f.here,'retained-tail');fs.writeFileSync(tail,'');
  const used=startupSnapshot(f.here,f.options.exportContract.sourceOnly.map(e=>e.name)).chargedBytes;
  fs.truncateSync(tail,128*MiB-slack-used);
  let servicesCalled=0;
  for(const name of ['operatorRetainedRoots','validateHostDeadlineProfile','measureOwnedLiveRecords','load']){
   const original=f.services[name];f.services[name]=(...args)=>{servicesCalled++;return original(...args);};
  }
  const r=await startupAttempt(f);t.diagnostic(JSON.stringify({before:r.before.chargedBytes,after:r.after.chargedBytes,producerCalls:r.producerCalls,servicesCalled,error:r.error?.message}));
  assert.equal(r.before.chargedBytes,128*MiB-slack);assert.match(r.error?.message??'',/reservation/);
  assert.equal(r.producerCalls,0);assert.deepEqual(r.sourceAfter,r.sourceBefore);assert.deepEqual(r.after,r.before);
  assert.equal(servicesCalled,0,'initial refusal must precede injected service effects');
 });
});
test('R1 actual startup bounds all three serializers before publication',{skip:baseline},async t=>{
 for(const kind of ['deadline','retained','binding','cycle','escaping','source'])await t.test(kind,async t=>{
  const f=await operatorFixture(t,{count:1});
  if(kind==='deadline'){const old=f.services.validateHostDeadlineProfile;f.services.validateHostDeadlineProfile=(...a)=>({...old(...a),oversize:'x'.repeat(MiB)});}
  if(kind==='retained')f.retained.receipt.oversize='x'.repeat(4*MiB);
  if(kind==='binding')f.modules['scripts/enterprise/native-qualification.mjs'].qualificationBinding=()=>({oversize:'x'.repeat(MiB)});
  if(kind==='cycle')f.retained.receipt.self=f.retained.receipt;
  if(kind==='escaping')f.retained.receipt.escaped='\0'.repeat(MiB);
  if(kind==='source')f.modules['scripts/enterprise/release-source.mjs'].releaseSource=()=>({oversize:'x'.repeat(31*MiB)});
  const r=await startupAttempt(f);assert.match(r.error?.message??'',/bound|limit|cycle/);assert.equal(r.producerCalls,0);
  assert.deepEqual(r.after,r.before);assert.deepEqual(r.sourceAfter,r.sourceBefore);
 });
});
function diagnosticService(f,bytes,{fail=false}={}){
 f.services.operatorRetainedRoots=(roots,counter,path)=>{
  const fd=fs.openSync(path,'wx',0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  if(fail)throw Error('finite retained counter failure');return f.retained;
 };
}
test('R1 actual adapter rejects immediate startup destination collisions without mutation',{skip:baseline},async t=>{
 for(const path of ['export-budget.json','live-active-capacity.json'])await t.test(path,async t=>{
  const f=await operatorFixture(t,{count:1});
  fs.mkdirSync(join(f.output,'working'),{recursive:true});
  fs.writeFileSync(join(f.output,'working/prior-evidence'),'prior source custody must remain unchanged');
  fs.writeFileSync(join(f.here,path),'prior evidence');
  const prior=fs.lstatSync(join(f.here,path));assert(prior.isFile());assert.equal(prior.nlink,1);
  diagnosticService(f,gzipSync(Buffer.from('finite startup diagnostic')));
  const methods={...fs},promises={...fs.promises},r=await startupAttempt(f);
  for(const [name,value]of Object.entries(methods))assert.equal(fs[name],value,name);
  for(const [name,value]of Object.entries(promises))assert.equal(fs.promises[name],value,name);
  assert.match(r.error?.message??'',/startup output already exists/);
  assert(r.error.message.includes(path));assert.equal(r.producerCalls,0);
  assert.deepEqual(r.sourceAfter,r.sourceBefore);
  assert.deepEqual(r.after,r.before,'collision refusal must precede diagnostic, receipt and directory publication');
 });
});
test('R1 diagnostics use admitted bounded publication on success and retained-helper failure',{skip:baseline},async t=>{
 for(const kind of ['success','maximum','failure','oversize','receipt-after-diagnostic','prior-diagnostic'])await t.test(kind,async t=>{
  const f=await operatorFixture(t,{count:1}),diagnostic=kind==='oversize'?Buffer.alloc(16*MiB):kind==='maximum'?Buffer.alloc(16*MiB-1,68):gzipSync(Buffer.from('finite diagnostic'));
  diagnosticService(f,diagnostic,{fail:kind==='failure'});
  if(kind==='receipt-after-diagnostic')f.retained.receipt.oversize='x'.repeat(4*MiB);
  if(kind==='prior-diagnostic'){fs.mkdirSync(join(f.here,'host-qualification'));fs.writeFileSync(join(f.here,'host-qualification/allocation-diagnostic.json.gz'),'prior evidence');}
  const r=await startupAttempt(f);
  if(kind==='success'||kind==='maximum'){assert.equal(r.result.status,'PASSED');assert.equal(r.result.cleanupAuthorized,false);assert(fs.readFileSync(join(f.here,'host-qualification/allocation-diagnostic.json.gz')).equals(diagnostic));}
  else if(kind==='failure'){
   assert.match(r.error.message,/finite retained/);assert.equal(r.producerCalls,0);
   assert(fs.readFileSync(join(f.here,'host-qualification/allocation-diagnostic.json.gz')).equals(diagnostic));
   assert.deepEqual(r.after.entries.filter(e=>!r.before.entries.some(b=>b.path===e.path)).map(e=>e.path),['host-qualification','host-qualification/allocation-diagnostic.json.gz']);
   assert(r.after.chargedBytes<=128*MiB);assert.deepEqual(r.sourceAfter,r.sourceBefore);
  }else{assert.match(r.error?.message??'',/limit|bound|already exists/);assert.equal(r.producerCalls,0);assert.deepEqual(r.after,r.before);assert.deepEqual(r.sourceAfter,r.sourceBefore);}
 });
});
test('R1 startup service side effects cannot bypass admission',{skip:baseline},async t=>{
 for(const kind of ['load','load-diagnostic','deadline','retained','capacity','async-write','mkdir','overwrite'])await t.test(kind,async t=>{
  const f=await operatorFixture(t,{count:1}),target=join(f.here,'unreserved-service-output');
  fs.writeFileSync(target,'prior evidence');
  const effect=()=>{if(kind==='load-diagnostic'){const fd=fs.openSync(join(f.here,startupDiagnosticPaths[0]),'wx');try{fs.writeFileSync(fd,Buffer.from('unexpected module diagnostic'));}finally{fs.closeSync(fd);}}else if(kind==='mkdir')fs.mkdirSync(join(f.here,'unreserved-directory'));else if(kind==='async-write')return fs.promises.writeFile(target,'changed');else fs.writeFileSync(target,'changed');};
  const name=kind.startsWith('load')?'load':kind==='deadline'?'validateHostDeadlineProfile':kind==='capacity'?'measureOwnedLiveRecords':'operatorRetainedRoots';
  f.services[name]=effect;
  const r=await startupAttempt(f);assert.match(r.error?.message??'',/unadmitted startup service mutation/);assert.equal(r.producerCalls,0);assert.deepEqual(r.after,r.before);assert.deepEqual(r.sourceAfter,r.sourceBefore);
 });
});
test('R1 actual startup rejects an incomplete caller contract before any service',{skip:baseline},async t=>{
 const f=await operatorFixture(t,{count:1});f.options.exportContract.callerFiles.pop();
 f.services.load=()=>{throw Error('services must not run');};const r=await startupAttempt(f);
 assert.match(r.error?.message??'',/terminal, result and final manifest required/);assert.deepEqual(r.after,r.before);assert.equal(r.producerCalls,0);
});
test('actual external operator invokes bounded producer and measures top-level final writes',async t=>{
 const f=await operatorFixture(t),result=await f.run(),argv=f.calls.find(c=>c.argv)?.argv;
 assert.equal(argv[4],'--export-budget','actual external operator never passed budget');
 assert.equal(result.status,'PASSED');assert(result.publication.afterFinalWrites.chargedBytes<=128*MiB);
 assert(result.sourcePreserved&&result.cleanupAuthorized===false);assert(fs.existsSync(join(f.output,'working/fixture.mjs')));
 const final=JSON.parse(fs.readFileSync(join(f.here,'allocation-final.json')));assert.equal(final.formalEnterpriseAcceptance,false);
 assert.deepEqual(final.stages.map(s=>s.stage),['startup-preliminary','startup','after-calibration','before-proof-copy','finalization']);
 const [,,closed,copy,finished]=final.stages;
 assert(closed.sourceProofBytes>0);assert.equal(copy.sourceProofBytes,closed.sourceProofBytes);assert.equal(finished.sourceProofBytes,copy.sourceProofBytes);
 assert(copy.byProducer['proof-copy']>0);assert.equal(finished.byProducer['proof-copy'],undefined);
 for(const s of final.stages){assert.equal(s.chargedBytes,s.sourceProofBytes+s.destinationChargedBytes+s.reservedBytes);assert(s.chargedBytes<=final.highWaterBytes);}
 assert(final.highWaterBytes<=128*MiB);
 assert(f.calls.includes('validateCalibrationProof'));assert(f.calls.includes('verifyReleaseSource'));
 assert(result.publication.afterFinalWrites.roots.includes(join(f.here,'terminal.json')));
 t.diagnostic(JSON.stringify({argv,publication:result.publication}));
});
test('actual operator refuses top-level overflow before invoking producer',async t=>{
 const f=await operatorFixture(t,{ballast:true});
 await assert.rejects(f.run,/combined calibration\/operator|reservation/);
});
test('external adapter preserves raw source after copy, final-write and callback failures',{skip:baseline},async t=>{
 for(const failure of ['copy','terminal','allocation','callback','foreign-final'])await t.test(failure,async t=>{
  const f=await operatorFixture(t,{count:1});let injected=false;
  const open=fs.openSync;const mock=t.mock.method(fs,'openSync',function(p,flags,...rest){
   if((failure==='copy'&&String(p).startsWith(join(f.here,'host-qualification/chunks/')))||
      (failure==='terminal'&&p===join(f.here,'terminal.json'))||(failure==='allocation'&&p===join(f.here,'allocation-final.json'))){injected=true;throw Object.assign(Error('injected '+failure),{code:'EIO'});}return open.call(this,p,flags,...rest);
  });
  const final=async outcome=>{if(failure==='callback')throw Error('injected callback');if(failure==='foreign-final')fs.writeFileSync(join(f.here,'terminal.json'),'foreign');return f.finalRecords(outcome);};
  try{await assert.rejects(runOperatorHostCasesAdapter(f.options,f.services,final),/injected|EEXIST/);}finally{mock.mock.restore();}
  assert(fs.existsSync(join(f.output,'working/fixture.mjs')));assert(fs.existsSync(join(f.output,'calibration.json')));
  if(['copy','terminal','allocation'].includes(failure))assert(injected);
 });
});
test('adapter preserves failed producer status and complete failed evidence',{skip:baseline},async t=>{
 const f=await operatorFixture(t,{failSuite:true,count:1});const result=await f.run();assert.equal(result.status,'FAILED');
 assert.equal(result.calibrationStatus,'failed');assert.equal(result.suites[0].exitCode,17);assert(fs.existsSync(join(f.output,'working/fixture.mjs')));
 assert(fs.existsSync(join(f.here,'host-qualification/suite-0-execution.json')));
});
test('real operator rejects hardlinks, sparse oversized files and overlapping source/export roots',{skip:baseline},async t=>{
 for(const fault of ['hardlink','sparse','overlap'])await t.test(fault,async t=>{
  const f=await operatorFixture(t,{count:1});
  if(fault==='hardlink'){fs.writeFileSync(join(f.here,'a'),'owned');fs.linkSync(join(f.here,'a'),join(f.here,'b'));}
  if(fault==='sparse'){fs.writeFileSync(join(f.here,'large'),'');fs.truncateSync(join(f.here,'large'),32*MiB);}
  if(fault==='overlap'){
   f.options.here=join(f.volume,'write');for(const p of ['operator-limits.json','operator-deadline-inputs.json'])fs.copyFileSync(join(f.here,p),join(f.options.here,p));
   f.options.exportContract.sourceOnly=['operator-limits.json','operator-deadline-inputs.json'].map(p=>sourceOnlyBinding(f.options.here,p));
  }
  await assert.rejects(runOperatorHostCasesAdapter(f.options,f.services,f.finalRecords),/per-file|hardlink|disjoint/);
  assert(!f.calls.some(c=>c.argv),'refusal precedes producer invocation');
 });
});
test('actual adapter reserves maximum terminal/result/manifest growth near boundary and refuses one block over',{skip:baseline},async t=>{
 for(const over of [false,true])await t.test(over?'one-block-over':'near-boundary',async t=>{
  const f=await operatorFixture(t,{count:1});
  const final=async(outcome,{allocation})=>{
   let left=128*MiB-allocation.chargedBytes+(over?4096:0),n=0;
   assert(left>0&&left%4096===0);
   while(left){const size=Math.min(left,31*MiB);fs.writeFileSync(join(f.here,'late-accounted-'+n++),Buffer.alloc(size,71));left-=size;}
   return f.options.exportContract.callerFiles.map(e=>({path:e.path,raw:Buffer.alloc(e.maxBytes,32)}));
  };
  if(over)await assert.rejects(runOperatorHostCasesAdapter(f.options,f.services,final),/combined/);
  else{const result=await runOperatorHostCasesAdapter(f.options,f.services,final);assert(result.publication.afterFinalWrites.chargedBytes>120*MiB);
   assert(result.publication.afterFinalWrites.chargedBytes<=128*MiB);const receipt=JSON.parse(fs.readFileSync(join(f.here,'allocation-final.json')));
   assert.deepEqual(receipt.afterFinalWrites,result.publication.afterFinalWrites);t.diagnostic(JSON.stringify(result.publication));}
  assert(fs.existsSync(join(f.output,'working/fixture.mjs')));
 });
});
test('adapter detects changed raw source after final caller writes without granting cleanup',{skip:baseline},async t=>{
 const f=await operatorFixture(t,{count:1});
 await assert.rejects(runOperatorHostCasesAdapter(f.options,f.services,async outcome=>{
  fs.writeFileSync(join(f.output,'working/new-output'),'preserve newly detected bytes');return f.finalRecords(outcome);
 }),/raw source changed/);
 assert.equal(fs.readFileSync(join(f.output,'working/new-output'),'utf8'),'preserve newly detected bytes');
});

test('fresh actual runtime readonly operator reaches only a finite sentinel',
 {skip:!process.env.STARTUP_HOST_INPUTS},async t=>{
 const cases=['default','configured','invalid-config','missing-cli','collision-budget','collision-capacity',
  ...(process.env.STARTUP_OWNER_RUN?['owned-capacity-refusal']:[])];
 const code=String.raw`
import fs from 'node:fs';import assert from 'node:assert/strict';import {join,resolve} from 'node:path';import {pathToFileURL} from 'node:url';import {createHash} from 'node:crypto';
const root=process.cwd(),[scenario]=process.argv.slice(1),load=p=>import(pathToFileURL(join(root,p)));
const {runOperatorHostCasesAdapter}=await load('scripts/enterprise/operator-host-cases-adapter.mjs');
const {sourceOnlyBinding}=await load('scripts/enterprise/operator-calibration.mjs');
const {runSuiteProcess}=await load('scripts/enterprise/suite-process.mjs');
const original=process.env.STARTUP_HOST_INPUTS;
const {operatorRetainedRoots}=await import(pathToFileURL(join(original,'operator-retained-roots.mjs')));
const ownedCapacity=process.env.STARTUP_OWNER_RUN?await import(pathToFileURL(join(original,'owned-live-capacity.mjs'))):undefined;
const {validateHostDeadlineProfile}=await import(pathToFileURL(join(root,'work/enterprise/cost-control/continuation-v241/model-free-deadline-policy-v3.mjs')));
const base=fs.mkdtempSync(join(process.env.STARTUP_ARTIFACTS,'operator-'+scenario+'-')),here=join(base,'operator'),volume=resolve(root,'../..');
for(const name of ['operator','config','tmp','retained'])fs.mkdirSync(join(base,name));
process.env.TAKT_CONFIG_DIR=join(base,'config');delete process.env.TAKT_CODEX_CLI_PATH;process.env.TMPDIR=join(base,'tmp');
if(scenario==='configured')fs.writeFileSync(join(base,'config/config.yaml'),'codex_cli_path: /usr/bin/true');
if(scenario==='invalid-config')fs.writeFileSync(join(base,'config/config.yaml'),'codex_cli_path: [');
if(scenario==='missing-cli')fs.writeFileSync(join(base,'config/config.yaml'),'codex_cli_path: /absent-finite-cli');
fs.writeFileSync(join(base,'retained/prior-evidence'),'preserve retained source');
for(const n of ['operator-limits.json','operator-deadline-inputs.json'])fs.copyFileSync(join(original,n),join(here,n));
if(scenario.startsWith('collision'))fs.writeFileSync(join(here,scenario==='collision-budget'?'export-budget.json':'live-active-capacity.json'),'prior receipt');
const identity=p=>{const s=fs.lstatSync(p);return {dev:s.dev,ino:s.ino,mode:s.mode,nlink:s.nlink,bytes:s.size,blocks:s.blocks,mtimeMs:s.mtimeMs,ctimeMs:s.ctimeMs};};
function snapshot(base,source=false){const entries=[];function walk(rel=''){const p=join(base,rel);const s=fs.lstatSync(p);entries.push({path:rel,...identity(p),sha256:s.isFile()?createHash('sha256').update(fs.readFileSync(p)).digest('hex'):null,target:s.isSymbolicLink()?fs.readlinkSync(p):undefined});
if(s.isDirectory())for(const n of fs.readdirSync(p).sort()){const q=join(rel,n);if(source&&['.git','node_modules','.native-controls-runtime','.takt/runs','.takt/quality-gates'].includes(q))continue;walk(q);}}walk();return entries;}
const before={export:snapshot(here),source:snapshot(root,true),retained:snapshot(join(base,'retained')),temp:snapshot(join(base,'tmp')),config:snapshot(join(base,'config'))};
fs.writeFileSync(join(base,'before.json'),JSON.stringify(before));
const methods={...fs},promises={...fs.promises};let producerCalls=0,helperCalls=0,error,producer,requestedArgv;
const services={
 operatorRetainedRoots(...args){helperCalls++;return operatorRetainedRoots(...args);},validateHostDeadlineProfile,
 // The fixture is inside the existing reserved volume, not a new mounted
 // supervisor image. This is explicitly finite test capacity, not acceptance
 // of host ownership or the historical aggregate measurement.
 measureOwnedLiveRecords(){
  if(scenario==='owned-capacity-refusal'){
   const run=process.env.STARTUP_OWNER_RUN,meta=JSON.parse(fs.readFileSync(join(run,'active/run.json')));
   return ownedCapacity.measureOwnedLiveRecords([],{run,volume:meta.volume,liveCapacityBytes:2*1024**3,exportReserveBytes:128*1024**2,sourceReserveBytes:128*1024**2});
  }
  const s=fs.statfsSync(volume);assert(s.bavail*s.bsize>=128*1024**2);return {status:'PASS',finiteFixture:true,free:s.bavail*s.bsize};
 },
 statfsSync(p){return fs.statfsSync(p===here?'/Users/haginota':volume);},
 async load(p){if(p!=='scripts/enterprise/suite-process.mjs')return load(p);return {runSuiteProcess:async options=>{
  producerCalls++;requestedArgv=options.argv;await options.recheck();
  const argv=[process.execPath,'-e','process.stdout.write("FINITE_STARTUP_SENTINEL\\n")'];
  const startedAt=new Date().toISOString();producer=await runSuiteProcess({argv,cwd:base,env:options.env,stdout:'pipe',stderr:'pipe',captureLimit:65536,timeoutMs:5000,recheck:()=>{}});
  producer={...producer,error:producer.error?.message??null,argv,startedAt,finishedAt:new Date().toISOString()};
  assert.equal(producer.status,0);assert(producer.supervision.cleanupConfirmed);throw Error('FINITE_STARTUP_SENTINEL_COMPLETE');
 }};}
};
const callerFiles=[{path:'terminal.json',role:'terminal',maxBytes:1024**2},{path:'result.json',role:'result',maxBytes:1024**2},{path:'manifest.json',role:'manifest',maxBytes:1024**2}];
try{await runOperatorHostCasesAdapter({repo:root,runtime:fs.realpathSync(join(root,'node_modules/takt')),volume,here,counted:[here,join(base,'retained')],limit:2*1024**3,exportReserve:128*1024**2,cancelled:()=>false,exportContract:{sourceOnly:['operator-limits.json','operator-deadline-inputs.json'].map(n=>sourceOnlyBinding(here,n)),callerFiles}},services,()=>{throw Error('sentinel must stop before final records');});}catch(e){error={message:e.message,stack:e.stack};}
const after={export:snapshot(here),source:snapshot(root,true),retained:snapshot(join(base,'retained')),temp:snapshot(join(base,'tmp')),config:snapshot(join(base,'config'))};
fs.writeFileSync(join(base,'after.json'),JSON.stringify(after));
const fsRestored=Object.entries(methods).every(([k,v])=>fs[k]===v)&&Object.entries(promises).every(([k,v])=>fs.promises[k]===v);
const restoration=fs.mkdtempSync(join(base,'restore-'));fs.writeFileSync(join(restoration,'file'),'restored');fs.rmSync(restoration,{recursive:true});
fs.writeFileSync(join(base,'attempt.json'),JSON.stringify({scenario,error,producerCalls,helperCalls,producer,requestedArgv,fsRestored,formalEnterpriseAcceptance:false},null,2));
assert(fsRestored);for(const k of ['source','retained','temp','config'])assert.deepEqual(after[k],before[k],k+' changed');
if(scenario==='default'||scenario==='configured'){assert.equal(error?.message,'FINITE_STARTUP_SENTINEL_COMPLETE');assert.equal(producerCalls,1);assert.equal(helperCalls,1);assert(fs.existsSync(join(here,'host-qualification/allocation-diagnostic.json.gz')));}
else{assert.equal(producerCalls,0);assert.deepEqual(after.export,before.export);assert.match(error?.message??'',scenario.startsWith('collision')?/startup output already exists/:scenario==='invalid-config'?/sequence|parse|indent/:scenario==='owned-capacity-refusal'?/actual owning supervisor/:/path does not exist/);}
console.log(JSON.stringify({scenario,base,error:error?.message,producerCalls,helperCalls,fsRestored,sourceUnchanged:true,tempUnchanged:true,formalEnterpriseAcceptance:false}));
`;
 fs.mkdirSync(process.env.STARTUP_ARTIFACTS,{recursive:true});
 for(const scenario of cases)await t.test(scenario,()=>{
  const argv=[process.execPath,'--input-type=module','-e',code,scenario],startedAt=new Date().toISOString();
  const r=spawnSync(argv[0],argv.slice(1),{cwd:repo,env:process.env,timeout:90000,maxBuffer:4*MiB}),finishedAt=new Date().toISOString();
  t.diagnostic(JSON.stringify({scenario,argv,startedAt,finishedAt,status:r.status,signal:r.signal,error:r.error?.message??null,stdoutBase64:r.stdout?.toString('base64'),stderrBase64:r.stderr?.toString('base64')}));
  assert.equal(r.status,0,r.stderr?.toString());
 });
});

// Exact frozen V256 bytes are copied, hash-checked against the authenticated
// V257 review and artifact readback, and imported unchanged. These fixtures use
// real product capture, allocatedBytes and host admission/publication. Only the
// selected st_blocks transitions are mocked; they do not prove host drift.
async function approvedStartupFixture(t,mode){
 const f=await operatorFixture(t,{count:1}),refs=join(repo,'work/enterprise/cost-control/continuation-v259');
 const reviewRaw=fs.readFileSync(join(refs,'v257-INDEPENDENT_REVIEW.json'));
 const readback=JSON.parse(fs.readFileSync(join(refs,'v257-review-artifact-readback.json')));
 assert.equal(sha256(reviewRaw),readback.records.find(e=>e.path==='INDEPENDENT_REVIEW.json').sha256);
 const review=JSON.parse(reviewRaw),helpers=join(f.root,'approved-helpers');fs.mkdirSync(helpers);
 for(const [name,digest]of Object.entries(review.helperSha256s)){
  const raw=fs.readFileSync(join(refs,'v256-'+name));assert.equal(sha256(raw),digest);fs.writeFileSync(join(helpers,name),raw);assert.equal(sha256(fs.readFileSync(join(helpers,name))),digest);
 }
 const {operatorRetainedRoots}=await import(pathToFileURL(join(helpers,'operator-retained-roots.mjs')));
 const records=join(f.root,'retained-records');fs.mkdirSync(records);const files=['a','b','c'].map(n=>join(records,n));for(const p of files)fs.writeFileSync(p,'retained original');
 fs.mkdirSync(join(f.here,'host-qualification'));f.options.counted=[records];
 const reads=new Map(),original=fs.lstatSync;let observations=0;
 const cause=Error('second observation sentinel');
 const install=()=>{fs.lstatSync=function(p,...args){const st=original.call(fs,p,...args);if(files.includes(String(p))&&mode!=='stable-real-host'){
  const n=(reads.get(String(p))??0)+1;reads.set(String(p),n);st.blocks=n===1?100:90;
  if(mode==='retry-drift'&&n>=5)st.blocks=80;
  if(mode==='replacement'&&n>=5)st.ino+=100000;
  if(n>=5){const invalid={'invalid-blocks':NaN,'negative-blocks':-1,'fractional-blocks':0.5,'overflow-blocks':Number.MAX_SAFE_INTEGER};if(Object.hasOwn(invalid,mode))st.blocks=invalid[mode];}
 }return st;};};
 f.services.operatorRetainedRoots=(roots,counter,path)=>{
  install();return operatorRetainedRoots(roots,paths=>{observations++;const actual=counter(paths);if(observations===2){if(mode==='counter-error')throw cause;if(mode==='nan-counter')return NaN;if(mode==='infinite-counter')return Infinity;}return actual;},path);
 };
 const run=async()=>{let error;try{return await f.run();}catch(e){error=e;throw e;}finally{
  if(process.env.STARTUP_DIAGNOSTIC_EVIDENCE){
   const target=fs.mkdtempSync(join(process.env.STARTUP_DIAGNOSTIC_EVIDENCE,mode+'-')),outputs=[];
   for(const [n,p]of startupDiagnosticPaths.entries()){
    const persisted=join(f.here,p),captured=error?.startupDiagnostics?.find(([path])=>path===persisted)?.[1];
    for(const [kind,raw]of [['captured',captured],['persisted',fs.existsSync(persisted)?fs.readFileSync(persisted):undefined]])if(raw){
     const name=n+'-'+kind+'.gz';fs.writeFileSync(join(target,name),raw);outputs.push({path:p,kind,file:name,bytes:raw.length,sha256:sha256(raw)});
    }
   }
   fs.writeFileSync(join(target,'index.json'),JSON.stringify({mode,simulatedBlockOnlyChange:mode!=='stable-real-host',observations,outputs,error:error?.message??null,cause:error?.cause?.message??null,publicationError:error?.startupPublicationError?.message??null,formalEnterpriseAcceptance:false},null,2));
  }
 }};
 return {...f,run,files,cause,reads,observations:()=>observations,restore:()=>{fs.lstatSync=original;}};
}
test('V259 exact approved helper publishes forced two observations and stable real-host single observation',{skip:baseline},async t=>{
 for(const mode of ['two-observations','stable-real-host'])await t.test(mode,async t=>{
  const f=await approvedStartupFixture(t,mode),methods={...fs},promises={...fs.promises};let result;
  try{result=await f.run();}finally{f.restore();}
  assert.equal(result.status,'PASSED');assert(result.sourcePreserved);assert.equal(result.cleanupAuthorized,false);
  assert.equal(f.observations(),mode==='stable-real-host'?1:2);
  const attempts=startupDiagnosticPaths.slice(0,f.observations()).map(p=>JSON.parse(gunzipSync(fs.readFileSync(join(f.here,p)))));
  assert.equal(attempts.at(-1).status,'EXACT_PARITY');if(attempts.length===2){assert.equal(attempts[0].status,'RETRY_ALLOCATION_ONLY');assert.equal(attempts[0].changedInodes,3);}
  for(const attempt of attempts){assert(attempt.first.length>0);assert(attempt.second.length>0);assert(attempt.post.length>0);}
  assert.equal(attempts.at(-1).expectedPhysicalBytes,attempts.at(-1).actualProductBytes);
  assert.equal(attempts.at(-1).actualProductBytes,attempts.at(-1).actualTracePhysicalBytes);
  const final=JSON.parse(fs.readFileSync(join(f.here,'allocation-final.json')));
  for(const p of startupDiagnosticPaths.slice(0,f.observations()))assert(final.entries.some(e=>e.path===p));
  assert(final.afterFinalWrites.chargedBytes<=128*MiB);assert(calibrationExportAllocation(fs.readdirSync(f.output).filter(n=>!['working','dependencies'].includes(n)).map(n=>join(f.output,n))).chargedBytes<=128*MiB);
  for(const [k,v]of Object.entries(methods))assert.equal(fs[k],v,k);for(const [k,v]of Object.entries(promises))assert.equal(fs.promises[k],v,k);
  t.diagnostic(JSON.stringify({mode,simulatedBlockOnlyChange:mode!=='stable-real-host',actualOriginalTransientDirectlyObserved:false,observations:f.observations(),statuses:attempts.map(a=>a.status)}));
 });
});
test('V259 second-observation failure retains both diagnostics, original cause and source custody',{skip:baseline},async t=>{
 for(const mode of ['retry-drift','counter-error','replacement','invalid-blocks','negative-blocks','fractional-blocks','overflow-blocks','nan-counter','infinite-counter'])await t.test(mode,async t=>{
  const f=await approvedStartupFixture(t,mode),methods={...fs},promises={...fs.promises};let r;
  try{r=await startupAttempt(f);}finally{f.restore();}
  assert.equal(r.producerCalls,0);assert.equal(f.observations(),2);assert(r.error);
  if(mode==='counter-error')assert.equal(r.error,f.cause);
  assert.equal(r.error.startupDiagnostics.length,2);assert.equal(r.error.allocationAttempts.length,2);
  const attempts=startupDiagnosticPaths.map(p=>JSON.parse(gunzipSync(fs.readFileSync(join(f.here,p)))));
  assert.deepEqual(attempts.map(a=>a.status),['RETRY_ALLOCATION_ONLY','BLOCK']);assert.match(attempts[1].error,/retry exhausted|sentinel|identity changed|allocation stat|allocated blocks unavailable|allocated byte counter/);
  assert.deepEqual(r.sourceAfter,r.sourceBefore);for(const p of f.files)assert.equal(fs.readFileSync(p,'utf8'),'retained original');
  assert(!fs.existsSync(join(f.here,'export-budget.json')));assert(!fs.existsSync(join(f.here,'retained-root-descriptor.json')));
  for(const [k,v]of Object.entries(methods))assert.equal(fs[k],v,k);for(const [k,v]of Object.entries(promises))assert.equal(fs.promises[k],v,k);
 });
});
test('V259 diagnostic publication errors preserve buffers and original failure without unsafe admission',{skip:baseline},async t=>{
 for(const mode of ['second-collision','second-write-error','second-fsync-error','admission-collision'])await t.test(mode,async t=>{
  const f=await approvedStartupFixture(t,'counter-error'),second=join(f.here,startupDiagnosticPaths[1]);
  if(mode==='second-collision')fs.writeFileSync(second,'prior diagnostic');
  if(mode==='admission-collision')fs.writeFileSync(join(f.here,'export-budget.json'),'prior budget');
  const open=fs.openSync,write=fs.writeFileSync,sync=fs.fsyncSync;let secondFd;
  fs.openSync=function(p,...args){const fd=open.call(fs,p,...args);if(p===second)secondFd=fd;return fd;};
  fs.writeFileSync=function(p,...args){if(mode==='second-write-error'&&p===secondFd)throw Error('diagnostic publication write sentinel');return write.call(fs,p,...args);};
  fs.fsyncSync=function(fd){if(mode==='second-fsync-error'&&fd===secondFd)throw Error('diagnostic publication fsync sentinel');return sync.call(fs,fd);};
  let r;try{r=await startupAttempt(f);}finally{f.restore();fs.openSync=open;fs.writeFileSync=write;fs.fsyncSync=sync;}
  assert.equal(r.producerCalls,0);assert(r.error);assert.deepEqual(r.sourceAfter,r.sourceBefore);
  if(mode==='second-collision'){assert.equal(fs.readFileSync(second,'utf8'),'prior diagnostic');assert.equal(r.error.startupDiagnostics.length,1);assert.equal(r.error.cause,f.cause);assert.deepEqual(r.after,r.before);}
  else{assert.equal(r.error,f.cause);assert.equal(r.error.startupDiagnostics.length,2);assert(r.error.startupPublicationError);
   if(mode==='admission-collision')assert.deepEqual(r.after,r.before);
   else assert.equal(JSON.parse(gunzipSync(fs.readFileSync(join(f.here,startupDiagnosticPaths[0])))).status,'RETRY_ALLOCATION_ONLY');
  }
 });
});

const startupModules=["release-source","native-qualification","bootstrap-executables","suite-process","retention","calibration-chunks","calibration-proof","fresh-plan","retention-calibration"];
function loaderLifetimeFixture(t){
 const root=fs.mkdtempSync(join(process.env.TMPDIR??"/tmp","loader-lifetime-")),owner=fs.lstatSync(root);
 t.after(()=>{const st=fs.lstatSync(root);assert.equal(st.dev,owner.dev);assert.equal(st.ino,owner.ino);fs.rmSync(root,{recursive:true});});
 const here=join(root,"operator"),source=join(root,"repo"),dir=join(source,"scripts/enterprise");fs.mkdirSync(here);fs.mkdirSync(dir,{recursive:true});
 const target=join(here,"prior-evidence");fs.writeFileSync(target,"original");
 for(const name of ["operator-limits.json","operator-deadline-inputs.json"])fs.writeFileSync(join(here,name),"{}");
 const callerFiles=["terminal","result","manifest"].map(role=>({path:role+".json",role,maxBytes:4096}));
 const options={repo:source,runtime:root,volume:root,here,counted:[],limit:2*1024**3,exportReserve:128*MiB,cancelled:()=>false,exportContract:{callerFiles}};
 const services={operatorRetainedRoots(){assert.fail("retained service not reached");},validateHostDeadlineProfile(){assert.fail("deadline service not reached");},measureOwnedLiveRecords(){assert.fail("capacity service not reached");}};
 const before={methods:{...fs},promises:{...fs.promises}};
 const restored=()=>{for(const [k,v]of Object.entries(before.methods))assert.equal(fs[k],v,k);for(const [k,v]of Object.entries(before.promises))assert.equal(fs.promises[k],v,k);};
 return {root,here,dir,target,options,services,restored,before};
}
test("V261 injected loader awaits each owned load and stops on the exact first failure",{timeout:10000},async t=>{
 for(const failAt of [0,1,4,8])await t.test("failure-at-"+failAt,async t=>{
  const f=loaderLifetimeFixture(t),loads=[],original=Error("first module failure",{cause:Error("original cause")});
  let release,entered,settled=false,active=0;const gate=new Promise(r=>release=r),ready=new Promise(r=>entered=r);
  f.services.load=async path=>{
   assert.equal(++active,1,"one product-started load at a time");loads.push(path);
   try{await Promise.resolve();if(loads.length===failAt+1){entered();await gate;assert.throws(()=>fs.writeFileSync(f.target,"escaped mutation"),/unadmitted/);throw original;}return {};}
   finally{active--;}
  };
  const result=runOperatorHostCases(f.options,f.services).then(()=>assert.fail("must fail"),e=>e).finally(()=>{settled=true;});
  try{await ready;assert.equal(settled,false);await assert.rejects(captureStartupDiagnostic(join(f.here,startupDiagnosticPaths[0]),()=>assert.fail("reentrancy")),/already active/);}
  finally{release();}
  const error=await result;assert.equal(error,original);assert.equal(error.cause,original.cause);assert.equal(active,0);
  assert.deepEqual(loads,startupModules.slice(0,failAt+1).map(n=>"scripts/enterprise/"+n+".mjs"));
  assert.equal(fs.readFileSync(f.target,"utf8"),"original");f.restored();
  assert.equal((await captureStartupDiagnostic(join(f.here,startupDiagnosticPaths[0]),()=>42)).value,42);f.restored();
 });
});
test("V261 actual default imports contain failure and keep successful module order",{timeout:10000},async t=>{
 for(const failAt of [0,1,8,null])await t.test("failure-at-"+failAt,async t=>{
  const f=loaderLifetimeFixture(t),key="V261-loader-"+f.root,original=Error("default import first failure",{cause:Error("original cause")});
  let release,entered,settled=false;const gate=new Promise(r=>release=r),ready=new Promise(r=>entered=r);
  const state={gate,entered,original,loads:[],lateStarted:false};globalThis[key]=state;
  for(const [i,name]of startupModules.entries()){
   let code="import fs from \"node:fs\";const s=globalThis["+JSON.stringify(key)+"];s.loads.push("+JSON.stringify(name)+");\n";
   if(i===failAt)code+="s.entered();await s.gate;try{fs.writeFileSync("+JSON.stringify(f.target)+",\"escaped default import mutation\");}catch(e){s.denied=e;}throw s.original;\n";
   else if(failAt!==null&&i>failAt)code+="s.lateStarted=true;fs.writeFileSync("+JSON.stringify(f.target)+",\"unstarted sibling mutation\");\n";
   code+="export {};\n";fs.writeFileSync(join(f.dir,name+".mjs"),code);
  }
  const prepared=Error("all default modules loaded; finite preparation sentinel");
  if(failAt===null)f.services.validateHostDeadlineProfile=()=>{throw prepared;};
  const result=runOperatorHostCases(f.options,f.services).then(()=>assert.fail("must stop"),e=>e).finally(()=>{settled=true;});
  try{
   if(failAt!==null){try{await ready;assert.equal(settled,false);assert.notEqual(fs.writeFileSync,f.before.methods.writeFileSync);await assert.rejects(captureStartupDiagnostic(join(f.here,startupDiagnosticPaths[0]),()=>assert.fail("reentrancy")),/already active/);}finally{release();}}
   const error=await result;assert.equal(error,failAt===null?prepared:original);
   if(failAt!==null){assert.equal(error.cause,original.cause);assert.match(state.denied?.message??"",/unadmitted/);}
   assert.deepEqual(state.loads,startupModules.slice(0,failAt===null?9:failAt+1));assert.equal(state.lateStarted,false);
   assert.equal(fs.readFileSync(f.target,"utf8"),"original");f.restored();
   assert.equal((await captureStartupDiagnostic(join(f.here,startupDiagnosticPaths[0]),()=>42)).value,42);f.restored();
  }finally{release();delete globalThis[key];}
 });
});


import {registerHooks} from "node:module";
const firstFailureReasons=[
 ["undefined",()=>undefined],["null",()=>null],["false",()=>false],["zero",()=>0],["empty-string",()=>""],
 ["frozen",cause=>Object.freeze(Error("first loader failure",{cause}))],
 ["immutable",cause=>Object.defineProperty(Error("first loader failure",{cause}),"startupDiagnostics",{value:"prior metadata",writable:false})],
 ["setter",cause=>Object.defineProperty(Error("first loader failure",{cause}),"startupDiagnostics",{set(){throw Error("metadata setter failure");}})],
 ["ordinary",cause=>Error("first loader failure",{cause})]
];
for(const mode of ["sync","async","default"])for(const [kind,make]of firstFailureReasons)
test("V267 host first failure "+mode+" / "+kind,{timeout:5000},async t=>{
 const f=loaderLifetimeFixture(t),cause=Error("original cause"),reason=make(cause),calls=[],notices=[];
 let validations=0,preparations=0,finalizations=0,actual,rejected=false,atBoundary,hooks;
 f.services.validateHostDeadlineProfile=()=>{validations++;throw Error("validation after failure");};
 f.services.operatorRetainedRoots=()=>{preparations++;throw Error("preparation after failure");};
 f.services.measureOwnedLiveRecords=()=>{preparations++;throw Error("capacity after failure");};
 f.services.onStartupFailure=failure=>{
  notices.push(failure);atBoundary={methods:{...fs},promises:{...fs.promises}};
  throw Error("observer must not replace original reason");
 };
 const key="V267-first-"+f.root;globalThis[key]={reason};
 if(mode==="default"){
  const prefix=pathToFileURL(f.dir+"/").href;
  hooks=registerHooks({resolve(specifier,context,next){if(specifier.startsWith(prefix))calls.push(specifier);return next(specifier,context);}});
  for(const [i,name]of startupModules.entries())fs.writeFileSync(join(f.dir,name+".mjs"),i===0?
   "throw globalThis["+JSON.stringify(key)+"].reason;\n":
   "throw Error(\"later import must never start\");\n");
 }else f.services.load=path=>{calls.push(path);if(mode==="sync")throw reason;return Promise.resolve().then(()=>{throw reason;});};
 try{
  try{await runOperatorHostCasesAdapter(f.options,f.services,()=>{finalizations++;assert.fail("finalization after failure");});}
  catch(error){actual=error;rejected=true;}
  assert(rejected);assert.equal(actual,reason);if(reason instanceof Error)assert.equal(actual.cause,cause);
  assert.equal(calls.length,1);assert(calls[0].endsWith("release-source.mjs"));
  assert.equal(validations,0);assert.equal(preparations,0);assert.equal(finalizations,0);
  assert.equal(notices.length,1);assert.equal(notices[0].failed,true);assert.equal(notices[0].error,reason);assert.deepEqual(notices[0].diagnostics,[]);
  for(const [k,v]of Object.entries(f.before.methods))assert.equal(atBoundary.methods[k],v,k);
  for(const [k,v]of Object.entries(f.before.promises))assert.equal(atBoundary.promises[k],v,k);
  if(kind==="ordinary")assert.deepEqual(reason.startupDiagnostics,[]);
  if(kind==="immutable")assert.equal(reason.startupDiagnostics,"prior metadata");
  assert.equal(fs.readFileSync(f.target,"utf8"),"original");assert(!fs.existsSync(join(f.here,"host-qualification")));f.restored();
  assert.equal((await captureStartupDiagnostic(join(f.here,startupDiagnosticPaths[0]),()=>42)).value,42);f.restored();
 }finally{hooks?.deregister();delete globalThis[key];}
});
for(const kind of ["ordinary","frozen","immutable"])for(const mode of ["closed","incomplete","publication"])
test("V267 host bounded diagnostics survive "+kind+" / "+mode,{timeout:5000},async t=>{
 const f=await operatorFixture(t,{count:1}),cause=Error("original diagnostic cause"),reason=firstFailureReasons.find(([name])=>name===kind)[1](cause);
 const raws=[gzipSync(Buffer.from("bounded first diagnostic")),gzipSync(Buffer.from("bounded second diagnostic"))],notices=[];
 const methods={...fs},promises={...fs.promises};let actual,rejected=false,finalizations=0;
 if(mode==="publication")fs.writeFileSync(join(f.here,"export-budget.json"),"prior budget");
 f.services.onStartupFailure=failure=>{notices.push(failure);};
 f.services.operatorRetainedRoots=()=>{
  for(const [i,p]of startupDiagnosticPaths.entries()){
   const fd=fs.openSync(join(f.here,p),"wx");fs.writeFileSync(fd,raws[i]);fs.fsyncSync(fd);
   if(mode!=="incomplete"||i===0)fs.closeSync(fd);
  }
  throw reason;
 };
 try{await runOperatorHostCasesAdapter(f.options,f.services,()=>{finalizations++;assert.fail();});}catch(error){actual=error;rejected=true;}
 assert(rejected);assert.equal(actual,reason);assert.equal(actual.cause,cause);assert.equal(finalizations,0);assert(!f.calls.some(c=>c.argv));
 assert.equal(notices.length,1);const failure=notices[0];assert.equal(failure.failed,true);assert.equal(failure.error,reason);
 assert.deepEqual(failure.diagnostics,startupDiagnosticPaths.map((p,i)=>[join(f.here,p),raws[i]]));
 for(const [,b]of failure.diagnostics)assert(b.length<16*MiB);assert.equal(failure.diagnostics.length,2);
 if(mode==="publication"){
  assert.match(failure.publicationError.message,/startup output already exists/);assert.equal(fs.readFileSync(join(f.here,"export-budget.json"),"utf8"),"prior budget");
  for(const p of startupDiagnosticPaths)assert(!fs.existsSync(join(f.here,p)));
 }else for(const [i,p]of startupDiagnosticPaths.entries())assert(fs.readFileSync(join(f.here,p)).equals(raws[i]));
 if(kind==="ordinary")assert.equal(reason.startupDiagnostics,failure.diagnostics);
 if(kind==="immutable")assert.equal(reason.startupDiagnostics,"prior metadata");
 for(const [k,v]of Object.entries(methods))assert.equal(fs[k],v,k);for(const [k,v]of Object.entries(promises))assert.equal(fs.promises[k],v,k);
});


async function productionStartupFixture(t,{over=false}={}){
 const f=await operatorFixture(t,{count:1});
 f.options.exportContract.callerFiles.push({path:"owner-records.json",role:"owner",maxBytes:7*MiB});
 for(const [name,bytes]of [["actual-runtime-manifest.json",2527232],["inventory.json",77824],["authentication.json",73728],["admission.json",69632],["capacity.json",65536],["preflight.json",65536],["other.json",135168]])fs.writeFileSync(join(f.here,name),Buffer.alloc(bytes,32));
 const roots=[];for(let n=0;n<3;n++){const p=join(f.root,"retained-"+n);fs.mkdirSync(p);fs.writeFileSync(join(p,"original"),"independent bounded retained evidence");roots.push(p);}
 f.options.counted=roots;f.retained.paths=roots;f.retained.receipt={roots,identities:roots.map(p=>{const s=fs.lstatSync(p);return {path:p,dev:s.dev,ino:s.ino};})};
 const entropy=Buffer.alloc(over?10700000:5300000);
 for(let offset=0,n=0;offset<entropy.length;offset+=32,n++)Buffer.from(sha256(Buffer.from(String(n))),"hex").copy(entropy,offset);
 const manifest={bootstrapExecutables:{node:{target:process.execPath}},preparedDependencies:{entries:[]},entropy:entropy.toString("hex"),padding:""};
 manifest.padding="0".repeat(23889091-Buffer.byteLength(JSON.stringify(manifest)));
 const raw=Buffer.from(JSON.stringify(manifest)),packed=gzipSync(raw,{level:9});
 f.modules["scripts/enterprise/release-source.mjs"].releaseSource=()=>manifest;
 if(over){const p=join(f.here,'separately-retained-proof');fs.writeFileSync(p,'');fs.truncateSync(p,roundAllocation(processReceiptLimit)-MiB);}
 if(over)f.services.operatorRetainedRoots=()=>{
  for(const p of startupDiagnosticPaths){const fd=fs.openSync(join(f.here,p),"wx");try{fs.writeFileSync(fd,Buffer.alloc(16*MiB-1));}finally{fs.closeSync(fd);}}
  return f.retained;
 };
 return {...f,raw,packed,roots};
}
test("V272 production-shaped normal entry admits prepared source before producer with complete final export",async t=>{
 const f=await productionStartupFixture(t),original=f.modules["scripts/enterprise/suite-process.mjs"].runSuiteProcess;let boundary=0,budget;
 f.modules["scripts/enterprise/suite-process.mjs"].runSuiteProcess=async options=>{
  boundary++;assert(fs.readFileSync(join(f.here,"host-qualification/source-manifest.json.gz")).equals(f.packed));
  for(const p of ["actual-deadline-readback.json","retained-root-descriptor.json","host-qualification/source-binding.json","live-active-capacity.json"])assert(fs.existsSync(join(f.here,p)),p);
  budget=readExportBudget(options.argv[5],options.argv[6],f.output);assert(budget.exportOverheadBytes<128*MiB);
  return original(options);
 };
 const result=await f.run();assert.equal(result.status,"PASSED");assert.equal(boundary,1);assert.equal(f.raw.length,23889091);
 const final=JSON.parse(fs.readFileSync(join(f.here,"allocation-final.json")));
 assert.equal(final.entries.filter(e=>e.path==="host-qualification/source-manifest.json.gz").length,1);
 assert.equal(final.entries.find(e=>e.path==="host-qualification/source-manifest.json.gz").bytes,f.packed.length);
 assert.equal(final.self.bytes,MiB);assert(final.afterFinalWrites.chargedBytes<=128*MiB);
 assert.deepEqual(gunzipSync(fs.readFileSync(join(f.here,"host-qualification/source-manifest.json.gz"))),f.raw);
 for(const p of f.roots)assert.equal(fs.readFileSync(join(p,"original"),"utf8"),"independent bounded retained evidence");
 assert(result.sourcePreserved);assert.equal(result.cleanupAuthorized,false);
 t.diagnostic(JSON.stringify({sourceBytes:f.raw.length,compressedBytes:f.packed.length,admittedBytes:budget.exportOverheadBytes,finalBytes:final.afterFinalWrites.chargedBytes,producerCalls:boundary,retainedRoots:f.roots.length,realOriginalSuites:0}));
});
test("V272 actual over-cap prepared source and diagnostics refuse before producer without publication",async t=>{
 const f=await productionStartupFixture(t,{over:true}),notices=[];f.services.onStartupFailure=value=>notices.push(value);
 const result=await startupAttempt(f);assert.match(result.error.message,/combined calibration\/operator export reservation/);
 assert.equal(result.producerCalls,0);assert.deepEqual(result.after,result.before);assert.deepEqual(result.sourceAfter,result.sourceBefore);
 assert.equal(notices.length,1);assert.equal(notices[0].error,result.error);assert.equal(notices[0].diagnostics.length,2);
 for(const [,raw]of notices[0].diagnostics)assert.equal(raw.length,16*MiB-1);
 t.diagnostic(JSON.stringify({sourceBytes:f.raw.length,compressedBytes:f.packed.length,producerCalls:0,diagnosticBytes:notices[0].diagnostics.map(([,b])=>b.length),error:result.error.message}));
});
test("V272 normal source publication I/O failure preserves diagnostics and startup failure reason",async t=>{
 const f=await productionStartupFixture(t),diagnostic=gzipSync(Buffer.from("bounded startup evidence")),notices=[];
 diagnosticService(f,diagnostic);f.services.onStartupFailure=v=>notices.push(v);
 const target=join(f.here,"host-qualification/source-manifest.json.gz"),open=fs.openSync,write=fs.writeFileSync;let fd;
 const reason=Object.freeze(Error("source startup I/O sentinel"));
 fs.openSync=function(p,...a){const value=open.call(fs,p,...a);if(p===target)fd=value;return value;};
 fs.writeFileSync=function(p,b,...a){if(p===fd){write.call(fs,p,b.subarray(0,4096),...a);throw reason;}return write.call(fs,p,b,...a);};
 let error;try{await f.run();}catch(e){error=e;}finally{fs.openSync=open;fs.writeFileSync=write;}
 assert.equal(error,reason);assert.equal(notices.length,1);assert.equal(notices[0].error,reason);assert.equal(notices[0].diagnostics.length,1);
 assert(!f.calls.some(c=>c.argv));assert(!fs.existsSync(target));assert.throws(()=>fs.fstatSync(fd),{code:"EBADF"});
 assert(fs.readFileSync(join(f.here,startupDiagnosticPaths[0])).equals(diagnostic));
 assert(fs.existsSync(join(f.here,"retained-root-descriptor.json")));
 assert(calibrationExportAllocation([f.here]).chargedBytes<=128*MiB);
});

test("V272 production-shaped retained refusal keeps exact frozen reason and bounded failure diagnostics",async t=>{
 const f=await productionStartupFixture(t),reason=Object.freeze(Error("retained original failure")),notices=[];
 const raws=startupDiagnosticPaths.map((p,n)=>gzipSync(Buffer.from("retained attempt "+n)));
 f.services.onStartupFailure=v=>notices.push(v);
 f.services.operatorRetainedRoots=()=>{
  for(const [n,p]of startupDiagnosticPaths.entries()){const fd=fs.openSync(join(f.here,p),"wx");try{fs.writeFileSync(fd,raws[n]);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
  throw reason;
 };
 let error;try{await f.run();}catch(e){error=e;}
 assert.equal(error,reason);assert.equal(notices.length,1);assert.equal(notices[0].error,reason);assert.equal(notices[0].diagnostics.length,2);
 assert(!f.calls.some(c=>c.argv));assert(!fs.existsSync(join(f.here,"export-budget.json")));
 for(const [n,p]of startupDiagnosticPaths.entries())assert(fs.readFileSync(join(f.here,p)).equals(raws[n]));
 for(const p of f.roots)assert.equal(fs.readFileSync(join(p,"original"),"utf8"),"independent bounded retained evidence");
 assert(calibrationExportAllocation([f.here]).chargedBytes<=128*MiB);
});
