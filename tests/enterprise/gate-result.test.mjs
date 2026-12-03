import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {productTransaction,encode} from '../../scripts/enterprise/product-transaction.mjs';
import {readGateResult,produceGateResult} from '../../scripts/enterprise/gate-result.mjs';
import {inspectBatchBudget} from '../../scripts/enterprise/execution-budget.mjs';
import {hash,snapshot} from '../../scripts/enterprise/evidence.mjs';

function fixture(t){
 const root=fs.mkdtempSync(join(tmpdir(),'gate-result-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(join(root,'evidence/enterprise/runs'),{recursive:true});
 fs.writeFileSync(join(root,'evidence/enterprise/runs/index.json'),encode({runs:[]}));
 const context={identity:{project:root,stateId:'state',runSlug:'run',workflowRef:'workflow',bundleDigest:'bundle'},
  step:'build-foundation',sessionKey:'enterprise-builder',iteration:1,providerSessionId:'session',
  start:{stack:[{workflow_ref:'workflow'}]},execution:{taskId:'task',generation:1,executionId:'execution'}};
 const request={command:['batch'],source:'exact-source',plan:'exact-plan',selection:'exact-selection'};
 const limits={gatesPerOccurrence:1,receiptsPerGate:71},binding={purpose:'GATE_RESULT_STORAGE_TEST'};
 const execute=async()=>{
  const child=spawnSync(process.execPath,['-e',"require('node:fs').appendFileSync('count','x')"],{cwd:root});
  assert.equal(child.status,0);return {answer:42};
 };
 const seal=async()=>({request,evidence:{sha256:hash(fs.readFileSync(join(root,'count')))}});
 const validate=async(result,evidence)=>{assert.equal(result.answer,42);assert.equal(evidence.sha256,hash(fs.readFileSync(join(root,'count'))),'output changed');};
 const produce=(run=execute,finish=seal)=>productTransaction(root,binding,lease=>produceGateResult(root,context,request,limits,lease,run,finish));
 const read=()=>readGateResult(root,context,request,validate);
 return {root,context,request,limits,binding,execute,seal,validate,produce,read};
}
test('one producer: repeated readonly manual/post-report reads start no child and mutate no byte',async t=>{
 const f=fixture(t);assert.equal(await f.read(),null);await f.produce();
 const before=snapshot(f.root,fs.readdirSync(f.root));
 for(let n=0;n<3;n++)assert.deepEqual(await f.read(),{result:{answer:42}});
 assert.deepEqual(snapshot(f.root,fs.readdirSync(f.root)),before);assert.equal(fs.readFileSync(join(f.root,'count'),'utf8'),'x');
 assert.equal(inspectBatchBudget(f.root).gates.length,1);
});
test('concurrent reader sees BUSY and competing producer cannot acquire the writer',async t=>{
 const f=fixture(t);let ready,release;const entered=new Promise(r=>ready=r),hold=new Promise(r=>release=r);
 const first=f.produce(async()=>{ready();await hold;return f.execute();});
 await entered;
 try{await assert.rejects(f.read,/BUSY or UNKNOWN/);await assert.rejects(f.produce,/product lock refused/);}
 finally{release();await first;}
 assert.equal(fs.readFileSync(join(f.root,'count'),'utf8'),'x');
});
test('changed source, command, session, partial output and failed gate never reuse success',async t=>{
 const f=fixture(t);await f.produce();const before=snapshot(f.root,fs.readdirSync(f.root));
 for(const field of ['source','command','plan','selection'])await assert.rejects(()=>readGateResult(f.root,f.context,{...f.request,[field]:'changed'},f.validate),/inputs or command changed/);
 await assert.rejects(()=>readGateResult(f.root,{...f.context,providerSessionId:'changed'},f.request,f.validate),/session changed/);
 assert.deepEqual(snapshot(f.root,fs.readdirSync(f.root)),before);
 fs.writeFileSync(join(f.root,'count'),'');await assert.rejects(f.read,/output changed/);
 const failed=fixture(t);await assert.rejects(()=>failed.produce(async()=>{await failed.execute();throw Error('actual failed producer');}),/actual failed/);
 const failedBefore=snapshot(failed.root,fs.readdirSync(failed.root));await assert.rejects(failed.read,/failed gate/);
 assert.deepEqual(snapshot(failed.root,fs.readdirSync(failed.root)),failedBefore);assert.equal(inspectBatchBudget(failed.root).gates.length,1);
});
test('publication crash leaves an unrepeatable slot; rollback or deletion cannot free it',async t=>{
 const f=fixture(t);let running;
 await assert.rejects(()=>f.produce(async()=>{
  const dir=join(f.root,'evidence/enterprise/gate-results'),name=fs.readdirSync(dir).find(n=>n.endsWith('.json'));
  running={path:join(dir,name),bytes:fs.readFileSync(join(dir,name))};throw Error('cut before child');
 }),/cut before child/);
 const terminal=fs.readFileSync(running.path);
 for(const bytes of [running.bytes,null]){
  if(bytes)fs.writeFileSync(running.path,bytes);else fs.unlinkSync(running.path);
  await assert.rejects(f.read,/unresolved or rolled back/);fs.writeFileSync(running.path,terminal);
 }
 assert.equal(inspectBatchBudget(f.root).gates.length,1);assert(!fs.existsSync(join(f.root,'count')));
});
test('an actual next repair occurrence can produce after failure but changed inputs cannot reuse its slot',async t=>{
 const f=fixture(t);
 // Catch inside the transaction to close this synthetic fixture's owner lease.
 await productTransaction(f.root,f.binding,async lease=>{
  await assert.rejects(()=>produceGateResult(f.root,f.context,f.request,f.limits,lease,async()=>{throw Error('first failure');},f.seal),/first failure/);
 });
 f.context.iteration=2;assert.equal(await f.read(),null);await f.produce();assert.equal(inspectBatchBudget(f.root).gates.length,2);
 assert.equal(fs.readFileSync(join(f.root,'count'),'utf8'),'x');
});
