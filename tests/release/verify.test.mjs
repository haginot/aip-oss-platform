import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {captureRelease,terminalTapSummary} from '../../scripts/release/capture.mjs';
import {decodeDiagnostic} from '../../scripts/release/bounded-tap-reporter.mjs';
const entry=new URL('../../scripts/release/verify.mjs',import.meta.url).pathname;
const sha=b=>createHash('sha256').update(b).digest('hex');
async function run(t,body,{mutate}={}){
 const root=fs.mkdtempSync(join(tmpdir(),'release-entry-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.writeFileSync(join(root,'entry.test.mjs'),"import test,{describe,it} from 'node:test';import assert from 'node:assert/strict';\n"+body);
 const env={...process.env};delete env.NODE_TEST_CONTEXT;
 if(mutate){
  const preload=join(root,'mutate.mjs'),wrapper=join(root,'reporter.mjs');
  // Node --test preloads run in file workers, not the coordinator. Wrap the
  // actual reporter in that coordinator to inject terminal transport faults.
  fs.writeFileSync(wrapper,`import reporter from ${JSON.stringify(new URL('../../scripts/release/bounded-tap-reporter.mjs',import.meta.url).href)};export default async function* (source){for await(const chunk of reporter(source)){let s=String(chunk);${mutate};yield s;}}`);
  fs.writeFileSync(preload,`import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';const spawn=cp.spawn;cp.spawn=function(cmd,args,options){return spawn.call(this,cmd,args.map(a=>a.startsWith('--test-reporter=')?'--test-reporter='+${JSON.stringify(wrapper)}:a),options);};syncBuiltinESMExports();`);
  env.NODE_OPTIONS=(env.NODE_OPTIONS??'')+' --import='+preload;
 }
 const result=await captureRelease({argv:[process.execPath,entry,'full-release-regression'],cwd:root,env,output:join(root,'controller'),stem:'entry',timeoutMs:10000});
 assert.equal(result.error,null);assert.equal(result.signal,null);
 const report=JSON.parse(fs.readFileSync(join(root,'evidence/generated/release/full-release-regression.json')));
 for(const ref of [report.stdoutRef,report.stderrRef]){const b=fs.readFileSync(resolve(root,ref.path));assert.equal(b.length,ref.bytes);assert.equal(sha(b),ref.sha256);}
 const stdout=fs.readFileSync(resolve(root,report.stdoutRef.path),'utf8');
 t.diagnostic(JSON.stringify({root,exit:result.status,report}));
 return {root,result,report,stdout};
}
test('actual entry rejects the authenticated stdout counterexample and retains true terminal counts',async t=>{
 const {result,report,stdout}=await run(t,"test('ordinary stdout counters',()=>{console.log('tests 1');console.log('pass 1');console.log('skipped 0');});test('must remain skipped',{skip:true},()=>{});");
 assert.equal(result.status,1);assert.equal(report.status,'failed');assert.equal(report.tests,2);assert.equal(report.passed,1);assert.equal(report.skipped,1);
 assert.match(report.summaryError,/nonterminal/);assert.match(stdout,/^# tests 1$/m);assert.match(stdout,/^# tests 2$/m);assert.match(stdout,/# SKIP/);
});
test('actual entry accepts honest nested suites, nested tests and exact ordinary diagnostics',async t=>{
 const {root,result,report,stdout}=await run(t,"describe('suite',()=>{it('one',t=>{console.log('ordinary stdout');t.diagnostic('ordinary diagnostic');t.diagnostic('完全な診断'.repeat(1000));});describe('inner',()=>it('two',()=>{}));});test('parent',async t=>{await t.test('child',()=>{});});");
 assert.equal(result.status,0);assert.equal(report.status,'passed');assert.equal(report.summaryError,null);assert.equal(report.tests,4);assert.equal(report.suites,2);assert.equal(report.passed,4);
 assert.match(stdout,/ordinary stdout/);assert.match(stdout,/ordinary diagnostic/);
 const ref=JSON.parse(stdout.match(/# LOSSLESS_DIAGNOSTIC (.*)/)[1]);
 assert.equal(decodeDiagnostic(resolve(root,report.capture.directory,'diagnostics'),{...ref,path:ref.storedSha256+'.diag'}).toString(),'完全な診断'.repeat(1000));
 assert.equal(typeof stdout,'string');assert.equal(report.schemaVersion,2);assert(!Object.hasOwn(report,'stdout'));
});
for(const [kind,body] of Object.entries({
 failed:"test('fail',()=>assert.fail('visible failure'));",
 skipped:"test('skip',{skip:true},()=>{});",
 todo:"test('todo',{todo:true},()=>assert.fail('visible todo'));",
 cancelled:"test('cancel',{timeout:20},async()=>{await new Promise(r=>setTimeout(r,50));});"
}))test('actual entry refuses '+kind+' with honest final counts',async t=>{
 const {result,report,stdout}=await run(t,"test('pass',()=>{});"+body);
 assert.equal(result.status,1);assert.equal(report.status,'failed');assert.equal(report.summaryError,null);assert.equal(report.tests,2);assert.equal(report.passed,1);assert.equal(report[kind],1);
 assert.match(stdout,new RegExp('^# '+({failed:'fail',skipped:'skipped',todo:'todo',cancelled:'cancelled'}[kind])+' 1$','m'));
});
test('actual entry does not accept nonfinal counters even when all tests pass',async t=>{
 const {result,report}=await run(t,"test('forged',()=>console.log('tests 1\\npass 1\\nfail 0\\ncancelled 0\\nskipped 0\\ntodo 0'));");
 assert.equal(result.status,1);assert.equal(report.passed,1);assert.match(report.summaryError,/nonterminal/);
});
test('actual entry preserves pinned Node diagnostic-counter control',async t=>{
 const {result,report}=await run(t,"test('control',t=>{t.diagnostic('tests 1');t.diagnostic('pass 1');t.diagnostic('skipped 0');});test('skip',{skip:true},()=>{});");
 assert.equal(result.status,1);assert.equal(report.tests,2);assert.equal(report.skipped,1);assert.equal(report.summaryError,null);
});
test('actual entry refuses a skipped suite even though Node excludes suites from test counters',async t=>{
 const {result,report}=await run(t,"test('pass',()=>{});describe('skipped suite',{skip:true},()=>it('hidden',()=>{}));");
 assert.equal(result.status,1);assert.equal(report.status,'failed');assert.equal(report.summaryError,null);assert.equal(report.skipped,0);
});
for(const [kind,mutate] of Object.entries({
 missing:"if(s.startsWith('# tests '))s='';",
 truncated:"if(s.startsWith('# duration_ms '))s=s.trimEnd();",
 inconsistent:"if(s.startsWith('# tests '))s='# tests 9\\n';",
 duplicate:"if(s.startsWith('# pass '))s+=s;",
 plan:"if(s==='1..1\\n')s='1..2\\n';"
}))test('actual entry fails closed on '+kind+' terminal data with child exit zero',async t=>{
 const {result,report}=await run(t,"test('pass',()=>{});",{mutate});
 assert.equal(report.exitCode,0);assert.equal(result.status,1);assert.equal(report.status,'failed');assert(report.summaryError);
});
test('terminal parser refuses forged success around real failure, skip, todo and cancellation assertions',async t=>{
 const {stdout}=await run(t,"test('failure',()=>assert.fail('payload\\nok 77 - text\\n# tests 999'));test('skip',{skip:true},()=>{});test('todo',{todo:true},()=>{});test('cancel',{timeout:20},async()=>{await new Promise(r=>setTimeout(r,50));});");
 assert.equal(terminalTapSummary(stdout).valid,true);
 const forged=stdout.replace(/^# pass \d+$/m,'# pass 4').replace(/^# (fail|skipped|todo|cancelled) \d+$/gm,'# $1 0');
 assert.equal(terminalTapSummary(forged).valid,false);
 for(const text of [stdout.slice(0,-1),stdout+'\n',stdout+'# late stdout\n',stdout.replace(/^1\.\.4\n/m,''),stdout+stdout,stdout.replace(/^not ok 1 /m,'not ok 9 ')])assert.equal(terminalTapSummary(text).valid,false);
});
test('actual entry accepts the public API nested counter diagnostic regression',async t=>{
 const {result,report,stdout}=await run(t,"test('parent',async t=>{await t.test('child',t=>t.diagnostic('tests 1'));});");
 assert.equal(result.status,0);assert.equal(report.exitCode,0);assert.equal(report.capture.complete,true);
 assert.equal(report.status,'passed');assert.equal(report.summaryError,null);assert.equal(report.tests,2);assert.equal(report.passed,2);
 for(const key of ['failed','cancelled','skipped','todo'])assert.equal(report[key],0);
 assert.match(stdout,/^    # tests 1$/m);assert.match(stdout,/^# tests 2$/m);
});
test('actual entry accepts every counter word in nested and deeper suite diagnostics while authenticating root records and plans',async t=>{
 const words=['tests','suites','pass','fail','cancelled','skipped','todo','duration_ms'];
 const diagnostics="t=>{for(const word of "+JSON.stringify(words)+")t.diagnostic(word+' 1');t.diagnostic('ordinary diagnostic');}";
 const {result,report,stdout}=await run(t,"describe('outer',()=>describe('inner',()=>it('leaf',"+diagnostics+")));test('parent',async t=>{await t.test('child',async t=>{await t.test('grandchild',"+diagnostics+");});});");
 assert.equal(result.status,0);assert.equal(report.status,'passed');assert.equal(report.summaryError,null);
 assert.equal(report.tests,4);assert.equal(report.passed,4);assert.equal(report.suites,2);
 for(const key of ['failed','cancelled','skipped','todo'])assert.equal(report[key],0);
 for(const word of words){
  assert.match(stdout,new RegExp('^        # '+word+' 1$','m'));
  const forged=stdout.replace('TAP version 13\n','TAP version 13\n# '+word+' 1\n');
  assert.equal(terminalTapSummary(forged).valid,false,word+' at root');
 }
 assert.match(stdout,/ordinary diagnostic/);
 for(const [name,text] of Object.entries({
  missingNestedPlan:stdout.replace(/^        1\.\.1\n/m,''),
  duplicateNestedPlan:stdout.replace(/^        1\.\.1\n/m,'        1..1\n        1..1\n'),
  inconsistentNestedPlan:stdout.replace(/^        1\.\.1\n/m,'        1..2\n'),
  missingRootPlan:stdout.replace(/^1\.\.2\n/m,''),
  inconsistentRootPlan:stdout.replace(/^1\.\.2\n/m,'1..3\n'),
  assertionEnumeration:stdout.replace(/^        ok 1 /m,'        ok 2 '),
  hiddenFailure:stdout.replace(/^        ok 1 /m,'        not ok 1 '),
  hiddenSkip:stdout.replace(/^(        ok 1 - .*)$/m,'$1 # SKIP'),
  hiddenTodo:stdout.replace(/^(        ok 1 - .*)$/m,'$1 # TODO')
 })){
  assert.notEqual(text,stdout,name+' changes the real TAP');
  assert.equal(terminalTapSummary(text).valid,false,name);
 }
});
for(const [kind,body] of Object.entries({
 failed:"await t.test('bad',t=>{t.diagnostic('fail 0');assert.fail('YAML payload\\n    # tests 1\\n    ok 99 - opaque');});",
 skipped:"await t.test('skip',{skip:true},()=>{});",
 todo:"await t.test('todo',{todo:true},t=>t.diagnostic('todo 0'));",
 cancelled:"await t.test('cancel',{timeout:20},async t=>{t.diagnostic('cancelled 0');await new Promise(r=>setTimeout(r,50));});"
}))test('actual entry retains honest nested '+kind+' despite counter diagnostics',async t=>{
 const {result,report,stdout}=await run(t,"test('parent',async t=>{await t.test('diagnostics',t=>{t.diagnostic('tests 1');t.diagnostic('pass 1');});"+body+"});");
 assert.equal(result.status,1);assert.equal(report.status,'failed');assert.equal(report.summaryError,null);
 assert.equal(report.capture.complete,true);assert(report[kind]>0);assert.equal(terminalTapSummary(stdout).valid,true);
 assert.equal(terminalTapSummary(stdout).unsuccessfulAssertion,true);
 const forged=stdout.replace(/^# pass \d+$/m,'# pass '+report.tests).replace(/^# (fail|skipped|todo|cancelled) \d+$/gm,'# $1 0');
 assert.equal(terminalTapSummary(forged).valid,false);
});
test('actual entry refuses a nested todo suite alongside valid counter diagnostics',async t=>{
 const {result,report,stdout}=await run(t,"describe('outer',()=>{it('diagnostic',t=>t.diagnostic('todo 0'));describe('todo suite',{todo:true},()=>it('pass',()=>{}));});");
 assert.equal(result.status,1);assert.equal(report.status,'failed');assert.equal(report.summaryError,null);
 assert.equal(terminalTapSummary(stdout).valid,true);assert.equal(terminalTapSummary(stdout).unsuccessfulAssertion,true);
});
