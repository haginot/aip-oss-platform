import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {captureBaselineBundle,restoreBaselineBundle,verifyBaselineBundle,baselineStore} from '../../scripts/enterprise/baseline-bundle.mjs';
import {hash,snapshot,parseTap,validateRunEvidence} from '../../scripts/enterprise/evidence.mjs';
import {runBoundedBaseline} from '../../scripts/enterprise/fresh-baseline.mjs';
import {ownedSuiteOutput} from '../../scripts/enterprise/gate-execution.mjs';
test('owned baseline rejects invalid authority and payload without changing foreign files',async t=>{
 for(const kind of ['payload','wrong-output','missing','stale','mismatch','tampered','foreign','symlink','hardlink']){
  const {root}=fixture(t);
  put(root,'work/enterprise/plan.json',JSON.stringify({schemaVersion:1,protectedFiles:[]}));
  put(root,'evidence/ACCEPTANCE_MATRIX.md','fixture only');put(root,'.takt/fixture','fixture');
  const unit=join(root,'evidence/enterprise/unit');fs.mkdirSync(unit,{recursive:true});
  const env=ownedSuiteOutput(unit),output=env.ENTERPRISE_SUITE_OUTPUT,marker=join(output,'.enterprise-suite-owner.json');
  const foreignUnit=join(root,'evidence/enterprise/foreign');fs.mkdirSync(foreignUnit);
  const foreign=ownedSuiteOutput(foreignUnit),foreignMarker=join(foreign.ENTERPRISE_SUITE_OUTPUT,'.enterprise-suite-owner.json');
  const foreignBefore=fs.readFileSync(foreignMarker);let requested=output;
  if(kind==='payload')put(output,'unexpected','prior attempt');
  if(kind==='wrong-output')requested=foreign.ENTERPRISE_SUITE_OUTPUT;
  if(kind==='missing')delete env.ENTERPRISE_SUITE_OWNER;
  if(kind==='stale'){const c=JSON.parse(env.ENTERPRISE_SUITE_OWNER);c.output.ino++;env.ENTERPRISE_SUITE_OWNER=JSON.stringify(c);}
  if(kind==='mismatch')env.ENTERPRISE_SUITE_OUTPUT=foreign.ENTERPRISE_SUITE_OUTPUT;
  if(kind==='tampered')fs.writeFileSync(marker,'{}');
  if(kind==='foreign')fs.copyFileSync(foreignMarker,marker);
  if(kind==='symlink'||kind==='hardlink'){
   fs.unlinkSync(marker);
   if(kind==='symlink')fs.symlinkSync(foreignMarker,marker);else fs.linkSync(foreignMarker,marker);
  }
  const before=fs.readFileSync(marker);
  await assert.rejects(()=>withOwner(env,()=>runBoundedBaseline(root,requested)),undefined,kind);
  assert.deepEqual(fs.readFileSync(marker),before,kind);
  assert.deepEqual(fs.readFileSync(foreignMarker),foreignBefore,kind);
  assert(!fs.existsSync(join(requested,'baseline.json')),kind);
  assert(!fs.existsSync(join(output,'working')),kind);
 }
});
for(const kind of ['fresh-missing-marker','fresh-absent-directory','fresh-no-env','fresh-empty-env','empty-wrong-output',
 'legacy-owner-only','legacy-output-only','legacy-both','legacy-empty-owner','legacy-empty-output'])
 test(`empty baseline destination rejects ${kind} without any mutation`,async t=>{
  const {root}=fixture(t),fresh=kind.startsWith('fresh-');
  put(root,'work/enterprise/plan.json',JSON.stringify({schemaVersion:1,...(fresh?{entryMode:'fresh-project'}:{}),protectedFiles:[]}));
  const unit=join(root,'evidence/enterprise/unit');fs.mkdirSync(unit,{recursive:true});
  const contract=ownedSuiteOutput(unit),output=contract.ENTERPRISE_SUITE_OUTPUT;
  const foreignUnit=join(root,'evidence/enterprise/foreign');fs.mkdirSync(foreignUnit);
  const foreign=ownedSuiteOutput(foreignUnit);
  let env={...contract},requested=output;
  if(kind==='fresh-missing-marker')fs.unlinkSync(join(output,'.enterprise-suite-owner.json'));
  if(kind==='fresh-absent-directory')fs.rmSync(output,{recursive:true});
  if(kind==='fresh-no-env')env={};
  if(kind==='fresh-empty-env')env={ENTERPRISE_SUITE_OWNER:'',ENTERPRISE_SUITE_OUTPUT:''};
  if(kind==='empty-wrong-output'||kind.startsWith('legacy-')){
   requested=join(root,'evidence/enterprise/empty');fs.mkdirSync(requested);
  }
  if(kind==='legacy-owner-only')delete env.ENTERPRISE_SUITE_OUTPUT;
  if(kind==='legacy-output-only')delete env.ENTERPRISE_SUITE_OWNER;
  if(kind==='legacy-empty-owner')env={ENTERPRISE_SUITE_OWNER:''};
  if(kind==='legacy-empty-output')env={ENTERPRISE_SUITE_OUTPUT:''};
  const tree=()=>{
   const entries=[];
   const visit=path=>{const st=fs.lstatSync(path);entries.push([path.slice(root.length),st.ino,st.mode,st.nlink,st.isDirectory()?null:fs.readFileSync(path).toString('base64')]);if(st.isDirectory())for(const name of fs.readdirSync(path).sort())visit(join(path,name));};
   visit(root);return entries;
  };
  const before=tree(),foreignBefore=fs.readFileSync(join(foreign.ENTERPRISE_SUITE_OUTPUT,'.enterprise-suite-owner.json'));
  await assert.rejects(()=>withOwner(env,()=>runBoundedBaseline(root,requested)),/owned suite contract|ENOENT|differs|Unexpected end/);
  assert.deepEqual(tree(),before,'original bytes, directories and file identities must remain unchanged');
  assert.deepEqual(fs.readFileSync(join(foreign.ENTERPRISE_SUITE_OUTPUT,'.enterprise-suite-owner.json')),foreignBefore);
  assert(!fs.existsSync(join(requested,'baseline.json')));
 });
const put=(root,path,raw)=>{fs.mkdirSync(join(root,path,'..'),{recursive:true});fs.writeFileSync(join(root,path),raw);};
function fixture(t){
 const base=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'baseline-bundle-')));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const root=join(base,'project'),target=join(base,'working');fs.mkdirSync(root);fs.mkdirSync(target);
 put(root,'evidence/FAILURES.md','an authentic failed attempt');put(root,'evidence/generated/result','same payload');
 put(root,'evidence/copy','same payload');put(root,'evidence/enterprise/preparation/never-copy','historical authority');
 return {root,target};
}
test('baseline bundles deduplicate payloads, retain failed bytes and isolate mutable materialization',t=>{
 const {root,target}=fixture(t),original=snapshot(root,['evidence']);
 const first=captureBaselineBundle(root,root);assert.equal(first.entries.length,3);
 assert.equal(fs.readdirSync(join(root,baselineStore,'objects')).length,2);
 const again=captureBaselineBundle(root,root);assert.deepEqual(again,first);
 assert.equal(restoreBaselineBundle(root,target,first),3);
 assert.equal(fs.readFileSync(join(target,'evidence/FAILURES.md'),'utf8'),'an authentic failed attempt');
 assert(!fs.existsSync(join(target,'evidence/enterprise')));
 put(target,'evidence/generated/result','new result');const after=captureBaselineBundle(target,root);
 assert.notEqual(after.digest,first.digest);verifyBaselineBundle(root,first);verifyBaselineBundle(root,after);
 for(const e of original.entries)assert.equal(hash(fs.readFileSync(join(root,e.path))),e.sha256);
 assert.equal(fs.readdirSync(join(root,baselineStore,'objects')).length,3);
});
test('bundle refuses tampered objects, duplicates, traversal and wrong content address',t=>{
 const {root}=fixture(t),bundle=captureBaselineBundle(root,root);
 for(const change of [b=>b.entries.push(b.entries[0]),b=>b.entries[0].original='evidence/../outside',b=>b.entries[0].path='objects/other.gz']){
  const b=structuredClone(bundle);change(b);b.digest=hash(JSON.stringify(b.entries));assert.throws(()=>verifyBaselineBundle(root,b));
 }
 const file=join(root,baselineStore,bundle.entries[0].path);fs.chmodSync(file,0o600);fs.writeFileSync(file,'tampered');
 assert.throws(()=>verifyBaselineBundle(root,bundle),/object length|object changed/);
});
test('capture capacity and foreign restore failures leave destination unchanged',t=>{
 const {root,target}=fixture(t);
 assert.throws(()=>captureBaselineBundle(root,root,{rawBytes:1,fileBytes:1,compressedBytes:1}),/reservation/);
 assert(!fs.existsSync(join(root,baselineStore)));
 const bundle=captureBaselineBundle(root,root);put(target,'evidence/generated/result','foreign');
 const before=snapshot(target,['evidence']);assert.throws(()=>restoreBaselineBundle(root,target,bundle),/foreign/);
 assert.deepEqual(snapshot(target,['evidence']),before);
});
test('capture rejects symlinks and hardlinked payloads without following authority',t=>{
 const {root,target}=fixture(t);put(target,'authority','old');fs.symlinkSync(join(target,'authority'),join(root,'evidence/link'));
 assert.throws(()=>captureBaselineBundle(root,root),/symlink/);fs.unlinkSync(join(root,'evidence/link'));
 fs.linkSync(join(target,'authority'),join(root,'evidence/link'));
 assert.throws(()=>captureBaselineBundle(root,root),/unlinked regular/);assert(!fs.existsSync(join(root,baselineStore)));
});
test('receipt validation checks shared baseline blobs even when output manifest is unchanged',t=>{
 const {root}=fixture(t),bundle=captureBaselineBundle(root,root);
 const dir='evidence/enterprise/runs/fixture/suite-0';
 const stdout='TAP version 13\nok 1 - baseline fixture\n1..1\n# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n';
 put(root,dir+'/stdout.tap',stdout);put(root,dir+'/stderr.log','');put(root,dir+'/baseline-after.bundle.json',JSON.stringify(bundle));
 const suite={id:'baseline',command:['node','fixture'],requiredAssertions:['baseline fixture']};
 const receipt={id:suite.id,definitionHash:hash(JSON.stringify(suite)),argv:suite.command,exitCode:0,signal:null,startedAt:'start',finishedAt:'end',cwd:root,runtime:'fixture',
  inputsAfter:'inputs',stdout:dir+'/stdout.tap',stderr:dir+'/stderr.log',stdoutHash:hash(stdout),stderrHash:hash(''),tap:parseTap(stdout,suite.requiredAssertions),outputDirectory:dir,outputs:snapshot(root,[dir])};
 const run={status:'passed',inputs:{digest:'inputs'},suites:[receipt]};validateRunEvidence(root,run,[suite]);
 const blob=join(root,baselineStore,bundle.entries[0].path);fs.chmodSync(blob,0o600);fs.writeFileSync(blob,'tampered');
 assert.deepEqual(snapshot(root,[dir]),receipt.outputs);
 assert.throws(()=>validateRunEvidence(root,run,[suite]),/baseline object/);
});
async function withOwner(env,fn){
 const keys=['ENTERPRISE_SUITE_OUTPUT','ENTERPRISE_SUITE_OWNER'],before=keys.map(key=>process.env[key]);
 try{for(const key of keys){if(env[key]===undefined)delete process.env[key];else process.env[key]=env[key];}return await fn();}
 finally{keys.forEach((key,i)=>{if(before[i]===undefined)delete process.env[key];else process.env[key]=before[i];});}
}
function baselineOutput(root,name,owned){
 const unit=join(root,'evidence/enterprise',name);fs.mkdirSync(unit,{recursive:true});
 const env=owned?ownedSuiteOutput(unit):{},output=owned?env.ENTERPRISE_SUITE_OUTPUT:unit;
 const marker=owned?fs.readFileSync(join(output,'.enterprise-suite-owner.json'),'utf8'):undefined;
 return {output,marker,run:()=>withOwner(env,()=>runBoundedBaseline(root,output))};
}
for(const owned of [false,true])test(`${owned?'owned producer: ':'empty fixture: '}bounded baseline preserves a real failed gate and readback before removing its owned workspace`,async t=>{
 const {root}=fixture(t);
 put(root,'work/enterprise/plan.json',JSON.stringify({schemaVersion:1,protectedFiles:[]}));
 put(root,'evidence/ACCEPTANCE_MATRIX.md','fixture only');
 put(root,'.takt/quality-gates/platform-gate.sh',"#!/bin/sh\nprintf 'actual fixture stdout\\n'\nprintf 'actual fixture stderr\\n' >&2\nprintf 'failed command output' > evidence/generated/failed\nmkdir -p evidence/enterprise/nested\nprintf 'nested failure' > evidence/enterprise/nested/failed\nexit 17\n");
 put(root,'verification/plan.json',JSON.stringify({schemaVersion:1,suites:[{id:'failed-gate',stage:'release',commands:[['sh','.takt/quality-gates/platform-gate.sh','release']],timeoutMs:1000}]}));
 const {output,run,marker}=baselineOutput(root,'fixture-result',owned);
 await assert.rejects(()=>run(),/release gate failed/);
 if(owned)assert.equal(fs.readFileSync(join(output,'.enterprise-suite-owner.json'),'utf8'),marker);
 const report=JSON.parse(fs.readFileSync(join(output,'baseline.json')));
 assert.equal(report.status,'failed');assert.equal(report.commands[0].exitCode,17);assert.equal(report.cleanupConfirmed,true);
 assert.equal(fs.readFileSync(join(output,'release.stdout.log'),'utf8'),'actual fixture stdout\n');
 assert(!fs.existsSync(join(output,'working')));assert(!fs.existsSync(join(output,'final.stdout.log')));
 const after=JSON.parse(fs.readFileSync(join(output,'baseline-after.bundle.json')));verifyBaselineBundle(root,after);
 assert(after.entries.some(e=>e.original==='evidence/generated/failed'&&e.sha256===hash('failed command output')));
 assert.equal(after.scope,'outputs');assert(after.entries.some(e=>e.original==='evidence/enterprise/nested/failed'&&e.sha256===hash('nested failure')));
 const prior=JSON.parse(fs.readFileSync(join(output,'baseline-before.bundle.json')));assert.equal(prior.scope,'inputs');assert(!prior.entries.some(e=>e.original.startsWith('evidence/enterprise/')));
 assert.equal(fs.readFileSync(join(root,'evidence/FAILURES.md'),'utf8'),'an authentic failed attempt');
 const before=snapshot(root,[output.slice(root.length+1)]);
 await assert.rejects(()=>run(),/already contains an attempt/);
 assert.deepEqual(snapshot(root,[output.slice(root.length+1)]),before);
});
for(const owned of [false,true])test(`${owned?'owned producer: ':'empty fixture: '}bounded baseline retains real stage receipts and current output in a positive isolated fixture`,async t=>{
 const {root}=fixture(t),stages=['architecture','plan','mechanism','implementation','demo','bcp','release'];
 put(root,'work/enterprise/plan.json',JSON.stringify({schemaVersion:1,protectedFiles:[]}));
 put(root,'evidence/ACCEPTANCE_MATRIX.md','fixture only');put(root,'evidence/run-manifest.json',JSON.stringify({schemaVersion:1,runs:[]}));
 put(root,'src/value.json','42');put(root,'tests/fixture.txt','isolated baseline storage exercise, not enterprise acceptance');
 put(root,'scripts/platform-control.mjs',fs.readFileSync(new URL('../../scripts/platform-control.mjs',import.meta.url)));
 put(root,'scripts/enterprise/execution-deadlines.mjs',fs.readFileSync(new URL('../../scripts/enterprise/execution-deadlines.mjs',import.meta.url)));
 put(root,'scripts/actual.mjs',"import fs from 'node:fs';import assert from 'node:assert/strict';const value=JSON.parse(fs.readFileSync('src/value.json'));assert.equal(value,6*7);fs.mkdirSync('evidence/generated',{recursive:true});fs.writeFileSync('evidence/generated/'+process.argv[2]+'.json',JSON.stringify({value}));\n");
 put(root,'scripts/final.mjs',"import fs from 'node:fs';import assert from 'node:assert/strict';const m=JSON.parse(fs.readFileSync('evidence/run-manifest.json'));assert.equal(m.runs.length,7);for(const r of m.runs)assert.equal(r.status,'passed');\n");
 put(root,'verification/plan.json',JSON.stringify({schemaVersion:1,suites:stages.map(stage=>({id:'real-'+stage,stage,description:'actual isolated arithmetic command',commands:[['node','scripts/actual.mjs',stage]],inputs:['src','tests','scripts','verification/plan.json'],outputs:['evidence/generated/'+stage+'.json'],timeoutMs:10000}))}));
 put(root,'.takt/quality-gates/platform-gate.sh',"#!/bin/sh\nset -eu\nif [ \"$1\" = release ]; then\nfor stage in architecture plan mechanism implementation demo bcp release; do node scripts/platform-control.mjs run-stage \"$stage\"; done\nelse node scripts/final.mjs; fi\n");
 const {output,run,marker}=baselineOutput(root,'fixture-success',owned),report=await run();
 if(owned)assert.equal(fs.readFileSync(join(output,'.enterprise-suite-owner.json'),'utf8'),marker);
 assert.equal(report.status,'passed');assert.deepEqual(report.commands.map(c=>c.exitCode),[0,0]);assert.equal(report.audit.suiteCount,7);
 assert(!fs.existsSync(join(output,'working')));
 const after=JSON.parse(fs.readFileSync(join(output,'baseline-after.bundle.json')));verifyBaselineBundle(root,after);
 assert(after.entries.some(e=>e.original==='evidence/run-manifest.json'));assert(after.entries.some(e=>e.original==='evidence/generated/release.json'));
 assert.deepEqual(JSON.parse(fs.readFileSync(join(root,'evidence/run-manifest.json'))).runs,[]);
});
