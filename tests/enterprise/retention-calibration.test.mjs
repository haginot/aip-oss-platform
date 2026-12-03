import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {packCalibrationChunks} from '../../scripts/enterprise/calibration-chunks.mjs';
import {runSuiteProcess} from '../../scripts/enterprise/suite-process.mjs';
import {sha256,validateExportBudget,readExportBudget,exportLimit,minimumExternalOverhead} from '../../scripts/enterprise/operator-calibration.mjs';
const repo=resolve(import.meta.dirname,'../..'),baseline=process.env.ALLOCATION_BASELINE==='1';
// Node 22's VM linker is a fixture-only dependency seam. Ordinary test entry
// remains runnable; the isolated child enables that Node feature explicitly.
export function fixtureTests(path){
 if(vm.SourceTextModule)return nodeTest;
 nodeTest('isolated actual-source fixtures: '+path,()=>{
  const env={...process.env};delete env.NODE_TEST_CONTEXT;
  const argv=[process.execPath,'--experimental-vm-modules','--test','--test-concurrency=1',path],startedAt=new Date().toISOString();
  const r=spawnSync(argv[0],argv.slice(1),{env,encoding:'utf8',maxBuffer:32*1024**2});
  if(process.env.ALLOCATION_ARTIFACTS){const dir=fs.mkdtempSync(join(process.env.ALLOCATION_ARTIFACTS,'wrapper-'));fs.writeFileSync(join(dir,'stdout'),r.stdout);fs.writeFileSync(join(dir,'stderr'),r.stderr);fs.writeFileSync(join(dir,'execution.json'),JSON.stringify({argv,startedAt,finishedAt:new Date().toISOString(),status:r.status,signal:r.signal,error:r.error?.message??null}));}
  process.stdout.write(r.stdout);process.stderr.write(r.stderr);assert.equal(r.status,0,r.stderr||r.stdout);
  assert.match(r.stdout,/\n# tests [1-9][0-9]*\n/,'isolated tests actually executed');assert(!r.stderr.includes('recursively'));
 });return ()=>{};
}
const test=fixtureTests(join(repo,'tests/enterprise/retention-calibration.test.mjs'));
export function fixtureRoot(t,label){
 const parent=process.env.ALLOCATION_ARTIFACTS??tmpdir();fs.mkdirSync(parent,{recursive:true});
 const root=fs.mkdtempSync(join(parent,label+'-'));
 if(!process.env.ALLOCATION_ARTIFACTS)t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;
}
export async function loadActualModule(path,{before,mocks={},dynamic,argv}={}){
 const url=pathToFileURL(join(repo,path)),source=fs.readFileSync(before??url,'utf8');
 const mod=new vm.SourceTextModule(source,{identifier:url.href,initializeImportMeta(meta){meta.url=url.href;meta.dirname=join(repo,path,'..');},
  importModuleDynamically:async spec=>{if(!dynamic)return import(spec);const actual=await dynamic(spec);const m=new vm.SyntheticModule(Object.keys(actual),function(){for(const [k,v]of Object.entries(actual))this.setExport(k,v);});await m.link(()=>{});await m.evaluate();return m;}});
 await mod.link(async spec=>{
  const actual=mocks[spec]??await import(spec.startsWith('.')?new URL(spec,url):spec);
  return new vm.SyntheticModule(Object.keys(actual),function(){for(const [key,value] of Object.entries(actual))this.setExport(key,value);});
 });const previous=process.argv;try{if(argv)process.argv=argv;await mod.evaluate();}finally{process.argv=previous;}return mod.namespace;
}
export function makeBudget(output,bytes){const body={schemaVersion:1,purpose:'COMPLETE_OPERATOR_EXPORT_WITH_SOURCE_CUSTODY',outputRoot:resolve(output),exportOverheadBytes:bytes};return {...body,sha256:sha256(Buffer.from(JSON.stringify(body)))};}
export async function calibrationFixture(t,{count=2,before=baseline,packObserver,failSuite=false,bytes=4096}={}){
 const root=fixtureRoot(t,'actual-producer'),source=join(root,'source'),runtime=join(root,'runtime'),output=join(root,'output');fs.mkdirSync(source);fs.mkdirSync(runtime);
 const tap='TAP version 13\nok 1 - finite fixture\n1..1\n# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n';
 const suites=Array.from({length:count},(_,n)=>({id:'fixture-'+n,path:'fixture.mjs',command:[process.execPath,'-e',`process.stdout.write(${JSON.stringify(tap)});process.stderr.write('fixture stderr ${n}\\n');${failSuite?'process.exitCode=17;':''}`],requiredAssertions:['finite fixture'],timeoutMs:5000}));
 const plan={contractDigest:'fixture-contract',batches:[{id:'B00',issueIds:['fixture']}],issues:[{id:'fixture',children:[],suites}]};
 const {hash}=await import('../../scripts/enterprise/evidence.mjs');
 const actualChunks=await import('../../scripts/enterprise/calibration-chunks.mjs');
 const mocks={
  './fresh-plan.mjs':{currentContracts:()=>({plan})},'./fresh-inputs.mjs':{freshInputs:()=>({digest:'fixture-input-digest'})},
  './bootstrap-executables.mjs':{bootstrapExecutables:()=>({node:{target:process.execPath}}),preparationEnvironment:()=>process.env},
  '../native-controls/fresh-runtime.mjs':{verifyFreshRuntime:()=>{}},'../native-controls/describe-runtime.mjs':{describeRuntime:()=>({fixture:true})},
  './gate-toolchain.mjs':{gateToolchain:()=>({fixture:true}),gateEnvironment:()=>({...process.env})},
  './release-source.mjs':{releaseSource:()=>({preparedDependencies:{entries:[]}}),preparedFiles:()=>new Map([['fixture.mjs',Buffer.alloc(bytes,70)]])},
  './prepared-dependencies.mjs':{verifyPreparedDependencies:()=>{}},
  './execution-deadlines.mjs':{resolveExecutionSuiteDeadline:()=>5000,enclosingCalibrationDeadline:()=>10000},
  './calibration-chunks.mjs':{...actualChunks,packCalibrationChunks(...args){packObserver?.(...args);return packCalibrationChunks(...args);}},
  './suite-process.mjs':{runSuiteProcess:async options=>{
   const startedAt=new Date().toISOString(),result=await runSuiteProcess(options),n=fs.readdirSync(root).filter(n=>n.startsWith('child-')).length;
   fs.writeFileSync(join(root,`child-${n}-stdout`),Buffer.from(result.stdoutBase64,'base64'));
   fs.writeFileSync(join(root,`child-${n}-stderr`),Buffer.from(result.stderrBase64,'base64'));
   fs.writeFileSync(join(root,`child-${n}-execution.json`),JSON.stringify({argv:options.argv,startedAt,finishedAt:new Date().toISOString(),...result,error:result.error?.message??null},null,2));return result;
  }}
 };
 const producer=await loadActualModule('scripts/enterprise/retention-calibration.mjs',{before:before?resolve('../allocation-scratch/before-retention-calibration.mjs'):undefined,mocks});
 return {root,source,runtime,output,producer,plan,suites,hash,mocks};
}
test('actual runCalibration propagates authenticated external budget to every suite and final pack',async t=>{
 const seen=[],f=await calibrationFixture(t,{count:8,packObserver:(root,path,owner,rows,options)=>seen.push({path,overhead:options.exportOverheadBytes,retainSource:options.retainSource})});
 const budget=makeBudget(f.output,minimumExternalOverhead);const value=await f.producer.runCalibration(f.source,f.output,f.runtime,budget);
 assert.equal(value.status,'passed');assert.equal(seen.length,9);
 assert(seen.every(e=>e.overhead===budget.exportOverheadBytes+(e.path==='working'?0:16*1024**2)&&e.retainSource===true),'actual producer dropped external budget/final manifest reserve');
 assert(fs.existsSync(join(f.output,'working/fixture.mjs')),'external source retired before final operator writes');t.diagnostic(JSON.stringify(seen));
});
test('actual CLI entry accepts authenticated finite budget and propagates it to every pack',{skip:baseline},async t=>{
 const seen=[],f=await calibrationFixture(t,{count:2,packObserver:(r,p,o,rows,opts)=>seen.push(opts.exportOverheadBytes)});
 const budget=makeBudget(f.output,minimumExternalOverhead),path=join(f.root,'cli-budget.json'),raw=Buffer.from(JSON.stringify(budget));fs.writeFileSync(path,raw);
 const argv=[process.execPath,join(repo,'scripts/enterprise/retention-calibration.mjs'),f.output,f.runtime,'--export-budget',path,sha256(raw)];
 fs.writeFileSync(join(f.root,'cli-argv.json'),JSON.stringify(argv));
 await loadActualModule('scripts/enterprise/retention-calibration.mjs',{mocks:f.mocks,argv});
 assert.deepEqual(seen,[budget.exportOverheadBytes+16*1024**2,budget.exportOverheadBytes+16*1024**2,budget.exportOverheadBytes]);
 assert.equal(JSON.parse(fs.readFileSync(join(f.output,'calibration.json'))).status,'passed');assert(fs.existsSync(join(f.output,'working')));
});
test('actual producer refuses full overhead before publication and preserves failed suite output',async t=>{
 const f=await calibrationFixture(t,{failSuite:true});
 const value=await f.producer.runCalibration(f.source,f.output,f.runtime,makeBudget(f.output,exportLimit));
 assert.equal(value.status,'failed');assert.match(value.preservationError??'',/export overhead/);
 assert(fs.existsSync(join(f.output,'working/fixture.mjs')));assert(!fs.existsSync(join(f.output,'chunks')));
 assert.equal(JSON.parse(fs.readFileSync(join(f.output,'suite-0-execution.json'))).exitCode,17);
});
test('ordinary producer compatibility and bounded CLI authentication failures', {skip:baseline},async t=>{
 const f=await calibrationFixture(t,{count:1});const value=await f.producer.runCalibration(f.source,f.output,f.runtime);
 assert.equal(value.status,'passed');assert(!fs.existsSync(join(f.output,'working')));
 for(const n of [NaN,Infinity,-1,0,minimumExternalOverhead-1,exportLimit+1,1.5,'100'])assert.throws(()=>validateExportBudget(makeBudget(f.output,n),f.output));
 const p=join(f.root,'budget.json'),b=makeBudget(f.output,minimumExternalOverhead),raw=Buffer.from(JSON.stringify(b));fs.writeFileSync(p,raw);
 assert.equal(readExportBudget(p,sha256(raw),f.output).exportOverheadBytes,minimumExternalOverhead);
 assert.throws(()=>readExportBudget(p,'0'.repeat(64),f.output));assert.throws(()=>readExportBudget(p,sha256(raw),f.output+'x'));
 const child=spawnSync(process.execPath,[join(repo,'scripts/enterprise/retention-calibration.mjs'),join(f.root,'cli-output'),f.runtime,'--export-budget',p,'0'.repeat(64)],{encoding:'utf8'});
 fs.writeFileSync(join(f.root,'cli-stdout'),child.stdout);fs.writeFileSync(join(f.root,'cli-stderr'),child.stderr);fs.writeFileSync(join(f.root,'cli-exit.json'),JSON.stringify({status:child.status}));
 assert.equal(child.status,1);assert.match(child.stderr,/authentication/);assert(!fs.existsSync(join(f.root,'cli-output')));
});
test('actual producer counts prior manifests and valid orphan attempts on the next pack',{skip:baseline},async t=>{
 let orphan;const seen=[],f=await calibrationFixture(t,{count:2,packObserver:(root,path,owner,rows,options)=>{
  seen.push(path);if(path.endsWith('suite-1'))for(let n=0;n<17;n++){const raw=Buffer.alloc(1024**2,79+n);orphan=join(root,'chunks',sha256(raw)+'.raw');fs.writeFileSync(orphan,raw);}
 }});
 const value=await f.producer.runCalibration(f.source,f.output,f.runtime,makeBudget(f.output,exportLimit-16*1024**2-128*1024));
 assert.equal(value.status,'failed');assert.match(value.preservationError,/export overhead/);assert(fs.existsSync(orphan));
 assert(seen.includes('working'));assert(fs.readdirSync(join(f.output,'manifests')).length>=1);assert(fs.existsSync(join(f.output,'working/fixture.mjs')));
});
test('actual external producer preserves source when final calibration receipt write fails',{skip:baseline},async t=>{
 const f=await calibrationFixture(t,{count:1}),open=fs.openSync;let failed=false;
 const mock=t.mock.method(fs,'openSync',function(p,...rest){if(String(p).startsWith(join(f.output,'calibration.json.'))){failed=true;throw Error('injected final producer write');}return open.call(this,p,...rest);});
 try{await assert.rejects(f.producer.runCalibration(f.source,f.output,f.runtime,makeBudget(f.output,minimumExternalOverhead)),/injected final producer write/);}finally{mock.mock.restore();}
 assert(failed);assert(fs.existsSync(join(f.output,'working/fixture.mjs')));assert(fs.readdirSync(join(f.output,'manifests')).length>=1);
});
