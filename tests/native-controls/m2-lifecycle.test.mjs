// Full candidate and official entries; only the provider is synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {prepareFreshRuntime,verifyFreshRuntime} from '../../scripts/native-controls/fresh-runtime.mjs';
import {reserveRuntime,identifyCopies,runtime,fixture,isolatedEnv,launch} from './helpers.mjs';
import {decodeRuntimeRecord} from '../../scripts/native-controls/runtime-record.mjs';

prepareFreshRuntime(reserveRuntime(runtime));identifyCopies();
const binding=verifyFreshRuntime(runtime);
async function run(t,mode){
 const base=fixture('m2-'+mode),owned=fs.lstatSync(base),env={...isolatedEnv(base),
  GIT_AUTHOR_NAME:'M2 Fixture',GIT_AUTHOR_EMAIL:'fixture@example.invalid',GIT_COMMITTER_NAME:'M2 Fixture',GIT_COMMITTER_EMAIL:'fixture@example.invalid'};
 const file=join(import.meta.dirname,mode==='http'?'http-fixture.mjs':'m2-lifecycle-fixture.mjs');
 const args=mode==='http'?[runtime,base,join(base,'outside'),'native-route']:[runtime,base,mode];
 const child=launch(file,args,env,base),exit=await child.done;
 const resultFile=join(base,mode==='http'?'http-result.json':'m2-result.json');
 const result=fs.existsSync(resultFile)?JSON.parse(fs.readFileSync(resultFile)):null;
 t.diagnostic(JSON.stringify({purpose:'M2_ACTUAL_ENTRY',mode,runtimeDigest:binding.digest,exit,result,
  captures:Object.fromEntries(Object.entries(exit.outputs).map(([k,p])=>[k,fs.readFileSync(p,'utf8')]))}));
 assert.equal(exit.code,0,JSON.stringify({result,output:exit.output}));assert.equal(exit.signal,null);
 assert(exit.outputComplete&&child.outputClosed);assert.equal(result.ok,true);
 assert.equal(verifyFreshRuntime(runtime).digest,binding.digest);
 if(mode!=='crashes'){
  const records=[];
  function walk(path){for(const entry of fs.readdirSync(path,{withFileTypes:true})){
   const file=join(path,entry.name);if(entry.isDirectory())walk(file);
   else if(entry.name.startsWith('runtime-')&&entry.name.endsWith('.json')){
    const raw=fs.readFileSync(file),record=decodeRuntimeRecord(JSON.parse(raw));
    assert.equal(record.runtime.packageRoot,runtime);assert.equal(record.runtime.node.version,'v22.23.3');
    assert.equal(record.runtime.dependencies.find(x=>x.root===runtime).manifest.digest,binding.digest);
    assert(record.processIdentity&&record.pid>0);
    records.push({file,sha256:createHash('sha256').update(raw).digest('hex'),pid:record.pid,identity:record.processIdentity,
     taskId:record.taskId,runId:record.runId,packageRoot:record.runtime.packageRoot,runtimeDigest:binding.digest,node:record.runtime.node});
   }
  }}
  walk(join(base,'global','state'));assert(records.length>=7,'actual worker runtime records missing');
  t.diagnostic(JSON.stringify({purpose:'M2_ACTUAL_WORKER_BINDINGS',mode,records}));
 }
 if(mode==='http'){
  const expected=['conflict-first','conflict-successor','independent','hold','follow','real-cli-run','real-cli-watch',
   'crash-SIGTERM','crash-SIGKILL','crash-SIGKILL-guardian','during-cleanup-SIGTERM','during-cleanup-SIGKILL','during-cleanup-SIGKILL-guardian','recovery-control'];
  for(const name of expected)assert(result.checks.some(x=>x.name===name),'missing actual-entry receipt '+name);
  assert.equal(result.cleanupExclusion.length,3);assert(result.cleanupExclusion.every(x=>x.after>x.before&&x.lockRefusedWhileWriting));
 }else{
  const expected=mode==='actions'?['token','active-draining','requeue','real-source-report-inheritance','conflict-requeue','invalid-explicit-source-refusal','plain-delete','worktree-delete','merge','merge-partial','identity-refusal','callback-cas']:['pre-effect','mid-delete','unknown-owner'];
  for(const name of expected)assert(result.checks.some(x=>x.name===name),'missing case receipt '+name);
  assert.equal(result.cleanupConfirmed,true);
  if(mode==='actions')assert.deepEqual(result.checks.filter(x=>x.name==='identity-refusal').map(x=>x.target),['project','state','runs']);
 }
 const st=fs.lstatSync(base);assert.equal(st.dev,owned.dev);assert.equal(st.ino,owned.ino);assert(!st.isSymbolicLink());
 // launch() retains complete captures outside this fixture as well as checking
 // all observed descendants in its after hook. Retain this base for collection.
 t.diagnostic(JSON.stringify({purpose:'M2_OWNED_FIXTURE_RETAINED',base,owned:{dev:st.dev,ino:st.ino},producerExited:true}));
}
test('M2 official HTTP and successor workers enforce cooperative exclusion',{timeout:120000},async t=>run(t,'http'));
test('M2 official task actions retain deletion and merge compatibility',{timeout:120000},async t=>run(t,'actions'));
test('M2 deletion process death retains ledger and identity-bound recovery',{timeout:60000},async t=>run(t,'crashes'));
