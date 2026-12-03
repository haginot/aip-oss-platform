import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {productTransaction,encode} from '../../scripts/enterprise/product-transaction.mjs';
import {executeFresh} from '../../scripts/enterprise/fresh-execution.mjs';
import {validateRunEvidence,validateApproval,hash} from '../../scripts/enterprise/evidence.mjs';
import {importClosure,validateClosureApproval} from '../../scripts/enterprise/closure.mjs';
import {freshSuiteOutputPolicy} from '../../scripts/enterprise/suite-output.mjs';
import {ownedSuiteOutput} from '../../scripts/enterprise/gate-execution.mjs';
function fixture(t){
 const p=fs.mkdtempSync(join(tmpdir(),'fresh-execution-'));t.after(()=>fs.rmSync(p,{recursive:true,force:true}));
 const put=(path,raw)=>{fs.mkdirSync(join(p,path,'..'),{recursive:true});fs.writeFileSync(join(p,path),raw);};
 put('work/enterprise/plan.json','{}');fs.mkdirSync(join(p,'.takt'));put('evidence/FAILURES.md','unit fixture');put('evidence/ACCEPTANCE_MATRIX.md','unit fixture');
 put('evidence/enterprise/runs/index.json',encode({schemaVersion:1,runs:[]}));
 put('test.mjs',"import test from 'node:test';import assert from 'node:assert/strict';test('actual check',()=>assert.equal(6*7,42));");
 return p;
}
test('product writer CAS keeps exact prior versions and refuses an unexpected projection',async t=>{
 const p=fixture(t),path='work/enterprise/atomic.json',before=Buffer.from('old'),after=Buffer.from('new');
 fs.writeFileSync(join(p,path),before);
 await productTransaction(p,{purpose:'UNIT_STORAGE_ONLY'},async lease=>{
  await lease.replace(path,before,after);
  assert.equal(fs.readFileSync(join(p,'evidence/enterprise/product-objects',hash(before)),'utf8'),'old');
  assert.equal(fs.readFileSync(join(p,'evidence/enterprise/product-objects',hash(after)),'utf8'),'new');
 });
 await assert.rejects(()=>productTransaction(p,{purpose:'UNIT_STORAGE_ONLY'},lease=>lease.replace(path,before,Buffer.from('wrong'))),/compare-and-swap/);
 assert.equal(fs.readFileSync(join(p,path),'utf8'),'new');
});
test('fresh execution persists real success and nonzero failures through fenced receipt/index writes',async t=>{
 for(const fail of [false,true]){
  const p=fixture(t),suite={id:'storage-integration',path:'test.mjs',command:fail?[process.execPath,'-e','process.exit(17)']:[process.execPath,'--test','test.mjs'],requiredAssertions:['actual check']};
  let result;
  const operation=()=>productTransaction(p,{purpose:'UNIT_STORAGE_ONLY'},async lease=>{result=await executeFresh(p,'B00',[suite],'unit-session',lease,async()=>{});});
  if(fail)await assert.rejects(operation,/nonzero exit/);else await operation();
  const index=JSON.parse(fs.readFileSync(join(p,'evidence/enterprise/runs/index.json')));assert.equal(index.runs.length,1);
  const receipt=JSON.parse(fs.readFileSync(join(p,index.runs[0].path)));assert.equal(receipt.status,fail?'failed':'passed');
  assert.equal(receipt.suites[0].exitCode,fail?17:0);
  if(!fail){
   assert.deepEqual(receipt,JSON.parse(JSON.stringify(result)));validateRunEvidence(p,receipt,[suite]);
   // Exercise the fresh evidence contract without claiming registered authority.
   fs.writeFileSync(join(p,'work/enterprise/plan.json'),JSON.stringify({entryMode:'fresh-project'}));
   validateRunEvidence(p,receipt,[suite]);
   const bad=structuredClone(receipt);bad.suites[0].outputCapture.observedBytes.stdout++;
   assert.throws(()=>validateRunEvidence(p,bad,[suite]),/observed output differs/);
   delete bad.outputPolicy;assert.throws(()=>validateRunEvidence(p,bad,[suite]),/current fresh suite output policy/);
  }
  assert(fs.readdirSync(join(p,'evidence/enterprise/product-writes')).length>=3);
 }
});
test('fresh producer replaces inherited ownership for real ENT-201 imports from a nested cwd',async t=>{
 const p=fixture(t),nested=join(p,'nested/fixture');fs.mkdirSync(nested,{recursive:true});
 const parentUnit=join(p,'evidence/parent-suite');fs.mkdirSync(parentUnit);
 const inherited=ownedSuiteOutput(parentUnit),prior={};
 for(const key of Object.keys(inherited)){prior[key]=process.env[key];process.env[key]=inherited[key];}
 const support=new URL('./ENT-201-public-read-support.mjs',import.meta.url).href;
 fs.writeFileSync(join(p,'test.mjs'),`
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,dirname} from 'node:path';
process.chdir(${JSON.stringify(nested)});
test('current ENT-201 owned output',async()=>{
 const owner=JSON.parse(process.env.ENTERPRISE_SUITE_OWNER);
 assert.notEqual(process.env.ENTERPRISE_SUITE_OWNER,${JSON.stringify(inherited.ENTERPRISE_SUITE_OWNER)});
 assert.equal(owner.output.path,process.env.ENTERPRISE_SUITE_OUTPUT);
 assert.equal(owner.unit.path,dirname(owner.output.path));
 assert.deepEqual(JSON.parse(fs.readFileSync(join(owner.output.path,'.enterprise-suite-owner.json'))),owner);
 const {output}=await import(${JSON.stringify(support)});
 assert.equal(output,owner.output.path);
 assert(fs.statSync(join(output,'profiles')).isDirectory());
 fs.writeFileSync(join(output,'child-evidence.json'),JSON.stringify({cwd:process.cwd(),owner}));
 process.env.ENTERPRISE_SUITE_OUTPUT=process.cwd();
 try{await assert.rejects(()=>import(${JSON.stringify(support+'?mismatched-output')}),/suite output differs/);}
 finally{process.env.ENTERPRISE_SUITE_OUTPUT=output;}
});
`);
 const suites=[0,1].map(n=>({id:'owned-ENT-201-'+n,path:'test.mjs',command:[process.execPath,'--test','test.mjs'],requiredAssertions:['current ENT-201 owned output']}));
 let run;
 try{
  await productTransaction(p,{purpose:'OWNED_OUTPUT_INTEGRATION'},async lease=>{
   run=await executeFresh(p,'B00',suites,'unit-session',lease,async()=>{});
  });
 }finally{
  for(const key of Object.keys(inherited)){if(prior[key]===undefined)delete process.env[key];else process.env[key]=prior[key];}
 }
 assert.equal(run.status,'passed');validateRunEvidence(p,run,suites);
 const owners=run.suites.map(row=>{
  const artifacts=join(p,row.outputDirectory,'artifacts'),evidence=JSON.parse(fs.readFileSync(join(artifacts,'child-evidence.json')));
  assert.equal(evidence.cwd,nested);assert.equal(evidence.owner.output.path,artifacts);
  assert.equal(evidence.owner.unit.path,join(p,row.outputDirectory));
  assert(row.outputs.entries.some(entry=>entry.path===row.outputDirectory+'/artifacts/child-evidence.json'));
  assert.equal(row.supervision.cleanupConfirmed,true);
  return evidence.owner;
 });
 assert.notEqual(owners[0].nonce,owners[1].nonce);assert.notEqual(owners[0].output.path,owners[1].output.path);
 assert.deepEqual(fs.readdirSync(inherited.ENTERPRISE_SUITE_OUTPUT),['.enterprise-suite-owner.json']);
 assert.deepEqual(fs.readdirSync(nested),[]);
});
test('legacy closure importer refuses a fresh project before any writer mutation',async t=>{
 const p=fixture(t);fs.writeFileSync(join(p,'work/enterprise/plan.json'),JSON.stringify({entryMode:'fresh-project'}));
 const before=fs.readdirSync(join(p,'evidence/enterprise'));
 await assert.rejects(()=>importClosure(p),/legacy import cannot grant fresh approval/);
 assert.deepEqual(fs.readdirSync(join(p,'evidence/enterprise')),before);
 assert(!fs.existsSync(join(p,'work/enterprise/progress.json')));
});
test('fresh output overflow remains a bounded failed receipt and cannot be accepted as complete',async t=>{
 const p=fixture(t),suite={id:'overflow',path:'test.mjs',command:[process.execPath,'-e',
  'process.stdout.write(Buffer.alloc(5*1024**2,65));setInterval(()=>{},1000)'],requiredAssertions:['not reached'],timeoutMs:5000};
 await assert.rejects(()=>productTransaction(p,{purpose:'OUTPUT_BOUND_FIXTURE'},lease=>executeFresh(p,'B00',[suite],'unit-session',lease,async()=>{})),/nonzero exit/);
 const index=JSON.parse(fs.readFileSync(join(p,'evidence/enterprise/runs/index.json'))),run=JSON.parse(fs.readFileSync(join(p,index.runs[0].path))),row=run.suites[0];
 assert.equal(run.status,'failed');assert.deepEqual(run.outputPolicy,freshSuiteOutputPolicy);
 assert.equal(fs.statSync(join(p,row.stdout)).size+fs.statSync(join(p,row.stderr)).size,freshSuiteOutputPolicy.combinedBytes);
 assert.equal(row.outputCapture.complete,false);assert.match(row.error,/output limit exceeded/);assert(row.supervision.cleanupConfirmed);
 const forged=structuredClone(run);forged.status='passed';forged.suites[0].exitCode=0;forged.suites[0].signal=null;delete forged.suites[0].error;
 assert.throws(()=>validateRunEvidence(p,forged,[suite]),/incomplete suite output/);
 fs.writeFileSync(join(p,'work/enterprise/plan.json'),JSON.stringify({entryMode:'fresh-project'}));
 delete forged.outputPolicy;assert.throws(()=>validateRunEvidence(p,forged,[suite]),/current fresh suite output policy/);
});
test('fresh approval entry points refuse legacy pointers and historical projects refuse fresh pointers',async t=>{
 const p=fixture(t),plan=join(p,'work/enterprise/plan.json');
 fs.writeFileSync(plan,JSON.stringify({entryMode:'fresh-project'}));
 const run={implementationSession:'unit-builder',inputs:{digest:'unit-inputs'}},report='evidence/unit-review.md';
 const raw='```enterprise-batch-attestation\n{}\n```\n';
 fs.writeFileSync(join(p,report),raw);
 const approval={verdict:'APPROVE',session:'unit-reviewer',inputsDigest:run.inputs.digest,receiptHash:hash(JSON.stringify(run)),issueIds:[],report,reportHash:hash(raw)};
 for(const closure of [undefined,{}, {schemaVersion:1}]){
  const a={...approval,closure};
  await assert.rejects(()=>validateApproval(p,a,run,[]),/versioned compound closure/);
  await assert.rejects(()=>validateClosureApproval(p,a,run,[]),/versioned compound closure/);
 }
 fs.writeFileSync(plan,'{}');
 await assert.rejects(()=>validateClosureApproval(p,{closure:{schemaVersion:2}},run,[]),/cannot authorize a historical project/);
 assert(!fs.existsSync(join(p,'work/enterprise/progress.json')));
 assert(!fs.existsSync(join(p,'evidence/enterprise/product-writes')));
});
test('live authority loss stops the suite and descendants, retaining a failed receipt and raw output',async t=>{
 const p=fixture(t),marker=join(p,'evidence/heartbeat');
 fs.writeFileSync(join(p,'grandchild.mjs'),"import fs from 'node:fs';setInterval(()=>fs.writeFileSync('evidence/heartbeat',String(Date.now())),10);");
 fs.writeFileSync(join(p,'test.mjs'),"import {spawn} from 'node:child_process';spawn(process.execPath,['grandchild.mjs'],{stdio:'inherit'});console.log('started real child');setInterval(()=>{},1000);");
 const suite={id:'revocation',path:'test.mjs',command:[process.execPath,'test.mjs'],requiredAssertions:['must not pass'],timeoutMs:5000};
 let revoked=false;
 await assert.rejects(()=>productTransaction(p,{purpose:'REVOCATION_STORAGE_FIXTURE'},lease=>executeFresh(p,'B00',[suite],'unit-session',lease,async()=>{
  if(fs.existsSync(marker))revoked=true;if(revoked)throw Error('fixture current authority revoked');
 })),/authority revoked/);
 const index=JSON.parse(fs.readFileSync(join(p,'evidence/enterprise/runs/index.json')));
 const receipt=JSON.parse(fs.readFileSync(join(p,index.runs[0].path)));
 assert.equal(receipt.status,'failed');assert.match(receipt.error,/authority revoked/);
 assert.equal(receipt.suites.length,1);assert.equal(receipt.suites[0].supervision.cleanupConfirmed,true);
 assert.match(fs.readFileSync(join(p,receipt.suites[0].stdout),'utf8'),/started real child/);
 const stopped=fs.readFileSync(marker,'utf8');await delay(150);assert.equal(fs.readFileSync(marker,'utf8'),stopped);
 assert.throws(()=>process.kill(-receipt.suites[0].supervision.pid,0),e=>e.code==='ESRCH');
});
test('suite timeout kills its owned group and records an actual diagnostic without passing TAP',async t=>{
 const p=fixture(t);fs.writeFileSync(join(p,'test.mjs'),"console.log('timeout fixture started');setInterval(()=>{},1000);");
 const suite={id:'deadline',path:'test.mjs',command:[process.execPath,'test.mjs'],requiredAssertions:['not reached'],timeoutMs:400};
 await assert.rejects(()=>productTransaction(p,{purpose:'TIMEOUT_STORAGE_FIXTURE'},lease=>executeFresh(p,'B00',[suite],'unit-session',lease,async()=>{})),/nonzero exit/);
 const index=JSON.parse(fs.readFileSync(join(p,'evidence/enterprise/runs/index.json'))),receipt=JSON.parse(fs.readFileSync(join(p,index.runs[0].path)));
 assert.equal(receipt.status,'failed');assert.match(receipt.suites[0].error,/deadline/);assert.equal(receipt.suites[0].supervision.cleanupConfirmed,true);
});
test('loss of the live writer stops the suite without rewriting its running receipt as success',async t=>{
 const p=fixture(t),marker=join(p,'evidence/helper-heartbeat');
 fs.writeFileSync(join(p,'test.mjs'),"import fs from 'node:fs';console.log('writer loss fixture');setInterval(()=>fs.writeFileSync('evidence/helper-heartbeat',String(Date.now())),10);");
 const suite={id:'writer-loss',path:'test.mjs',command:[process.execPath,'test.mjs'],requiredAssertions:['not reached'],timeoutMs:5000};
 let killed=false;
 await assert.rejects(()=>productTransaction(p,{purpose:'HELPER_LOSS_FIXTURE'},lease=>executeFresh(p,'B00',[suite],'unit-session',lease,async()=>{
  if(!killed&&fs.existsSync(marker)){killed=true;process.kill(lease.writerPid,'SIGKILL');await delay(50);}
 })),/helper/);
 assert(killed);const stopped=fs.readFileSync(marker,'utf8');await delay(150);assert.equal(fs.readFileSync(marker,'utf8'),stopped);
 const index=JSON.parse(fs.readFileSync(join(p,'evidence/enterprise/runs/index.json'))),receipt=JSON.parse(fs.readFileSync(join(p,index.runs[0].path)));
 assert.equal(receipt.status,'running','lost writer must not bypass storage ownership even to claim failure');
 assert(fs.existsSync(join(p,'evidence/enterprise/gate.lock')),'retain the recovery fence');
});
