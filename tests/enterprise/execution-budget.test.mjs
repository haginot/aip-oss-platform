import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {productTransaction,encode} from '../../scripts/enterprise/product-transaction.mjs';
import {reserveBatchGate,reserveBatchReceipt,executionBudgetPath,inspectBatchBudget} from '../../scripts/enterprise/execution-budget.mjs';
import {executeFresh} from '../../scripts/enterprise/fresh-execution.mjs';

// Synthetic authority for storage-protocol tests only. Real verify.mjs obtains
// its context from the current registered worker before acquiring this lease.
const authority=root=>({identity:{project:root,stateId:'fixture-state',runSlug:'fixture-run',workflowRef:'fixture-workflow',bundleDigest:'fixture-bundle'},
 step:'build-foundation',sessionKey:'enterprise-builder',iteration:1,providerSessionId:'fixture-session',execution:{executionId:'fixture-execution'}});
const binding={purpose:'EXECUTION_BUDGET_STORAGE_FIXTURE'};
const children=new Map();
async function absentGroup(pid){
 for(let n=0;n<250;n++){
  try{process.kill(-pid,0);}catch(e){if(e.code==='ESRCH')return;if(e.code!=='EPERM')throw e;}
  await delay(20);
 }
 assert.fail('fixture group remains alive or unknown: '+pid);
}
function fixture(t){
 const root=fs.mkdtempSync(join(tmpdir(),'execution-budget-'));
 children.set(root,[]);
 t.after(async()=>{
  for(const {child,closed} of children.get(root)){
   if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');
   await closed;await absentGroup(child.pid);
  }
  fs.rmSync(root,{recursive:true,force:true});children.delete(root);
 });
 const put=(p,b)=>{fs.mkdirSync(join(root,p,'..'),{recursive:true});fs.writeFileSync(join(root,p),b);};
 put('work/enterprise/plan.json','{}');put('evidence/enterprise/runs/index.json',encode({schemaVersion:1,runs:[]}));
 put('evidence/FAILURES.md','storage fixture');put('evidence/ACCEPTANCE_MATRIX.md','storage fixture');fs.mkdirSync(join(root,'.takt'));
 put('test.mjs',"import test from 'node:test';import fs from 'node:fs';test('budget child',()=>fs.appendFileSync('evidence/enterprise/child-count','x'));");
 return root;
}
const read=root=>fs.readFileSync(join(root,executionBudgetPath));
test('real suite starts only within durably claimed gate and receipt bounds',async t=>{
 const root=fixture(t),context=authority(root),limits={gatesPerOccurrence:1,receiptsPerGate:2};
 const suite={id:'budget',path:'test.mjs',command:[process.execPath,'--test','test.mjs'],requiredAssertions:['budget child']};
 await productTransaction(root,binding,async lease=>{
  const token=await reserveBatchGate(root,context,limits,lease);
  for(let n=1;n<=2;n++){
   const run=await executeFresh(root,'B00',[suite],context.providerSessionId,lease,async()=>{},token);
   assert.equal(run.executionBudget.receiptNumber,n);
  }
  const before=read(root),index=fs.readFileSync(join(root,'evidence/enterprise/runs/index.json'));
  await assert.rejects(()=>executeFresh(root,'B00',[suite],context.providerSessionId,lease,async()=>{},token),/receipt budget exhausted/);
  assert.deepEqual(read(root),before);assert.deepEqual(fs.readFileSync(join(root,'evidence/enterprise/runs/index.json')),index);
  assert.equal(fs.readFileSync(join(root,'evidence/enterprise/child-count'),'utf8'),'xx');
 });
 await productTransaction(root,binding,async lease=>{
  const before=read(root);await assert.rejects(()=>reserveBatchGate(root,context,limits,lease),/gate budget exhausted/);assert.deepEqual(read(root),before);
  const next=await reserveBatchGate(root,{...context,iteration:2},limits,lease);
  await reserveBatchReceipt(next,root,context.providerSessionId,lease,'next-receipt','B01');
 });
 assert.equal(inspectBatchBudget(root).gates.length,2);
});
test('foreign token, session, run or policy cannot bypass the counter',async t=>{
 const root=fixture(t),context=authority(root),limits={gatesPerOccurrence:2,receiptsPerGate:2};
 await productTransaction(root,binding,async lease=>{
  const token=await reserveBatchGate(root,context,limits,lease),before=read(root);
  for(const [cap,session] of [[{},context.providerSessionId],[token,'other-session']])
   await assert.rejects(()=>reserveBatchReceipt(cap,root,session,lease,'receipt','B00'),/capability/);
  await assert.rejects(()=>reserveBatchGate(root,{...context,identity:{...context.identity,runSlug:'foreign'}},limits,lease),/run changed/);
  await assert.rejects(()=>reserveBatchGate(root,context,{...limits,gatesPerOccurrence:3},lease),/limits changed/);
  assert.deepEqual(read(root),before);
 });
});
test('rolled back or missing budget projection refuses despite available nominal allowance',async t=>{
 for(const missing of [false,true]){
  const root=fixture(t),context=authority(root),limits={gatesPerOccurrence:3,receiptsPerGate:2};
  await productTransaction(root,binding,async lease=>{
   const token=await reserveBatchGate(root,context,limits,lease),old=read(root);
   await reserveBatchReceipt(token,root,context.providerSessionId,lease,'receipt','B00');
   if(missing)fs.unlinkSync(join(root,executionBudgetPath));else fs.writeFileSync(join(root,executionBudgetPath),old);
   await assert.rejects(()=>reserveBatchGate(root,context,limits,lease),/projection missing, changed or unresolved/);
  });
 }
});
test('fresh execution without a claimed budget refuses before receipt or child publication',async t=>{
 const root=fixture(t);fs.writeFileSync(join(root,'work/enterprise/plan.json'),JSON.stringify({entryMode:'fresh-project'}));
 await productTransaction(root,binding,async lease=>{
  const before=fs.readFileSync(join(root,'evidence/enterprise/runs/index.json'));
  await assert.rejects(()=>executeFresh(root,'B00',[],'fixture-session',lease,async()=>{}),/capability/);
  assert.deepEqual(fs.readFileSync(join(root,'evidence/enterprise/runs/index.json')),before);
  assert(!fs.existsSync(join(root,'evidence/enterprise/child-count')));
 });
});
test('real caller SIGKILL after claiming a gate cannot refund the spent allowance',async t=>{
 const root=fixture(t),context=authority(root),limits={gatesPerOccurrence:1,receiptsPerGate:2};
 const storage=new URL('../../scripts/enterprise/product-transaction.mjs',import.meta.url).href;
 const budget=new URL('../../scripts/enterprise/execution-budget.mjs',import.meta.url).href;
 const script=`import {productTransaction} from ${JSON.stringify(storage)};import {reserveBatchGate} from ${JSON.stringify(budget)};
 await productTransaction(${JSON.stringify(root)},${JSON.stringify(binding)},async lease=>{
 await reserveBatchGate(${JSON.stringify(root)},${JSON.stringify(context)},${JSON.stringify(limits)},lease);process.kill(process.pid,'SIGKILL');});`;
 const child=spawn(process.execPath,['--input-type=module','-e',script],{detached:true,stdio:['ignore','pipe','pipe']}),closed=once(child,'close');
 children.get(root).push({child,closed});let stderr='';child.stderr.on('data',b=>{stderr+=b;});child.stdout.resume();
 const [code,signal]=await closed;assert.equal(code,null,stderr);assert.equal(signal,'SIGKILL',stderr);await absentGroup(child.pid);
 const before=read(root);assert.equal(inspectBatchBudget(root).gates.length,1);
 await productTransaction(root,binding,async lease=>{
  await assert.rejects(()=>reserveBatchGate(root,context,limits,lease),/gate budget exhausted/);
  assert.deepEqual(read(root),before);
 });
 assert(fs.readdirSync(join(root,'evidence/enterprise')).some(n=>n.startsWith('recovered-lock-')));
});
test('parallel batch budget callers share the actual exclusive writer fence',async t=>{
 const root=fixture(t),context=authority(root),limits={gatesPerOccurrence:1,receiptsPerGate:2};
 let ready,release;const entered=new Promise(r=>ready=r),hold=new Promise(r=>release=r);
 const first=productTransaction(root,binding,async lease=>{await reserveBatchGate(root,context,limits,lease);ready();await hold;});
 await Promise.race([entered,first.then(()=>{throw Error('writer exited before claiming');})]);
 try{await assert.rejects(()=>productTransaction(root,binding,lease=>reserveBatchGate(root,context,limits,lease)),/product lock refused/);}
 finally{release();await first;}
 assert.equal(inspectBatchBudget(root).gates.length,1);
});
test('claim objects store one event each and a failed real suite still consumes its receipt',async t=>{
 const root=fixture(t),context=authority(root),limits={gatesPerOccurrence:1,receiptsPerGate:1};
 const suite={id:'failure',path:'test.mjs',command:[process.execPath,'-e','process.exit(17)'],requiredAssertions:[]};
 await productTransaction(root,binding,async lease=>{
  const token=await reserveBatchGate(root,context,limits,lease);
  await assert.rejects(()=>executeFresh(root,'B00',[suite],context.providerSessionId,lease,async()=>{},token),/nonzero exit/);
  const index=JSON.parse(fs.readFileSync(join(root,'evidence/enterprise/runs/index.json')));
  assert.equal(JSON.parse(fs.readFileSync(join(root,index.runs[0].path))).status,'failed');
  await assert.rejects(()=>reserveBatchReceipt(token,root,context.providerSessionId,lease,'retry','B00'),/receipt budget exhausted/);
  assert.equal(inspectBatchBudget(root).gates[0].receipts.length,1);
  const objects=join(root,'evidence/enterprise/product-objects');
  const claims=fs.readdirSync(objects).map(p=>JSON.parse(fs.readFileSync(join(objects,p)))).filter(v=>v.purpose==='FRESH_BATCH_EXECUTION_CLAIM');
  assert.equal(claims.length,2);assert.deepEqual(claims.map(v=>v.kind).sort(),['gate','receipt']);
  for(const claim of claims){assert(!claim.gates);assert(Buffer.byteLength(JSON.stringify(claim))<2048);}
 });
});
