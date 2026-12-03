import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {currentContracts,validateCurrentPlan} from '../../scripts/enterprise/fresh-plan.mjs';
import {forecastCapacity,storeBlob,EvidenceReadPort,archivalProposal} from '../../scripts/enterprise/retention.mjs';
import {hash,confined} from '../../scripts/enterprise/evidence.mjs';
import {freshInputs} from '../../scripts/enterprise/fresh-inputs.mjs';
import {completedOccurrence} from '../../scripts/enterprise/fresh-authority.mjs';
import {closureBatches} from '../../scripts/enterprise/fresh-selection.mjs';
import {publishExclusive,readCommit,encode,productTransaction} from '../../scripts/enterprise/product-transaction.mjs';
import {legacyRepairFixture,tree} from './evidence-fixture.mjs';
const root=resolve(import.meta.dirname,'../..');
function fixture(t){const p=fs.mkdtempSync(join(tmpdir(),'fresh-entry-test-'));t.after(()=>fs.rmSync(p,{recursive:true,force:true}));return p;}
function put(root,path,raw){const p=join(root,path);fs.mkdirSync(join(p,'..'),{recursive:true});fs.writeFileSync(p,raw);}

test('fresh catalog retains 231 exact originals, 773 ACs, old test contracts and 22 overlapping GitHub bodies',()=>{
 const {plan,catalog,coverage}=currentContracts(root),r=validateCurrentPlan(root,plan,coverage);
 assert.deepEqual([r.issues,r.acceptance,r.batches,r.maxSteps],[231,773,70,236]);
 assert.equal(catalog.items.filter(i=>i.status==='OPEN').length,231);
 assert.equal(plan.issues.filter(i=>i.github).length,22);
 const bad=structuredClone(plan);bad.issues.find(i=>i.id==='ENT-2601').originalAcceptance.pop();
 assert.throws(()=>validateCurrentPlan(root,bad,coverage),/originalAcceptance/);
 const missing=structuredClone(plan);missing.issues.find(i=>i.id==='ENT-101').suites[0].requiredAssertions.pop();
 assert.throws(()=>validateCurrentPlan(root,missing,coverage),/missing original assertion/);
 const dropped=structuredClone(plan);dropped.issues=dropped.issues.filter(i=>i.id!=='ENT-2618');
 assert.throws(()=>validateCurrentPlan(root,dropped,coverage),/231 exact issues/);
 assert.throws(()=>validateCurrentPlan(root,plan,coverage,{ready:true}),/ENOENT/);
});
test('fresh frontier retains mandatory core and accepted siblings without inventing training dependencies',()=>{
 const {plan}=currentContracts(root),decisions=['B58','B59','B60','B61'].map(branchId=>({branchId,disposition:branchId==='B61'?'READY':'DEFERRED',mode:'UNTRAINED_PERMITTED_MODEL'}));
 const ids=closureBatches(plan,'B61',decisions,[]).map(b=>b.id);
 assert(ids.includes('B00')&&ids.includes('B41')&&ids.includes('B61'));
 assert(!ids.includes('B58')&&!ids.includes('B59')&&!ids.includes('B60'));
 decisions[3].mode='ADDITIONALLY_TRAINED_ARTIFACT';const trained=closureBatches(plan,'B61',decisions,[]).map(b=>b.id);
 assert(trained.includes('B59')&&trained.includes('B60')&&!trained.includes('B58'));
 assert.throws(()=>closureBatches(plan,'B61',decisions.slice(1)),/complete branch/);
 assert(closureBatches(plan,'B22',decisions).some(b=>b.id==='B58'));
});
test('fresh input exclusions are exact, require runtime binding and include nested authored runs/logs',t=>{
 const p=fixture(t);put(p,'work/a/runs/new.mjs','one');put(p,'work/a/logs/x','one');put(p,'evidence/FAILURES.md','f');put(p,'evidence/ACCEPTANCE_MATRIX.md','a');
 const runtime={verified:true,digest:'a'.repeat(64)},before=freshInputs(p,runtime);
 assert.throws(()=>freshInputs(p),/independent runtime/);
 put(p,'.native-controls-runtime/cache','temporary');assert.deepEqual(freshInputs(p,runtime),before);
 put(p,'evidence/unknown.mjs','authored');assert.notEqual(freshInputs(p,runtime).digest,before.digest);
 fs.unlinkSync(join(p,'evidence/unknown.mjs'));assert.deepEqual(freshInputs(p,runtime),before);
 for(const name of ['dist','build','coverage','.cache','.release-runtime','.codex']){
  put(p,name+'/unknown-authored.mjs','authored');assert.notEqual(freshInputs(p,runtime).digest,before.digest);
  fs.rmSync(join(p,name),{recursive:true});assert.deepEqual(freshInputs(p,runtime),before);
 }
 put(p,'work/a/runs/new.mjs','two');assert.notEqual(freshInputs(p,runtime).digest,before.digest);
 fs.symlinkSync('/missing-for-fresh-test',join(p,'unknown'));
 assert.throws(()=>freshInputs(p,runtime),/authored symlink/);
 assert.throws(()=>confined(p,'unknown'),/symlink path escape/);
});
test('capacity uses whole-run physical forecast and refuses pre-archive, missing measurements and overflow',()=>{
 const GiB=1024**3,MiB=1024**2,m={historicalActive:10*GiB,hotCapacity:8*GiB,engineeringCapacity:768*MiB,exportCapacity:128*MiB,
  otherActive:0,coldUsed:0,physicalAvailable:64*GiB,physicalOutstanding:9*GiB,remainingRecords:5149,measuredRecordUpperBound:8*MiB,
  uniqueSourceReserve:2*GiB,hotUsed:GiB,nextWorkingBytes:GiB,failureReserve:MiB};
 assert(forecastCapacity(m).admitted);
 assert(!forecastCapacity({...m,historicalActive:20537905152}).admitted);
 assert(!forecastCapacity({...m,measuredRecordUpperBound:30070784}).admitted);
 assert(!forecastCapacity({...m,physicalAvailable:8*GiB}).admitted);
 assert(!forecastCapacity({...m,hotUsed:8*GiB}).admitted);
 assert.throws(()=>forecastCapacity({...m,measuredRecordUpperBound:0}),/measurement required/);
});
test('exact compressed evidence readback deduplicates bytes, refuses corruption and preserves authority status',t=>{
 const p=fixture(t),raw=Buffer.from('history is not approval\n'.repeat(1024));
 const ref=storeBlob(p,raw,4096);assert.deepEqual(storeBlob(p,raw,4096),ref);
 const manifest=encode({schemaVersion:1,purpose:'EXACT_EVIDENCE_RELOCATION',entries:[{original:'runs/old/stdout.tap',...ref}]});put(p,'map.json',manifest);
 const port=new EvidenceReadPort(p,'map.json',hash(manifest));assert.deepEqual(port.read('runs/old/stdout.tap',hash(raw)),raw);
 assert.throws(()=>port.read('runs/old/stdout.tap','f'.repeat(64)),/unexpected original hash/);
 assert.throws(()=>port.read('runs/missing',hash(raw)),/missing exact/);
 fs.chmodSync(join(p,ref.path),0o600);fs.appendFileSync(join(p,ref.path),'corrupt');assert.throws(()=>port.read('runs/old/stdout.tap',hash(raw)),/archive bytes changed/);
 assert.throws(()=>archivalProposal(p,[],[],{status:'UNKNOWN'}),/quiescence/);
 const duplicates=encode({schemaVersion:1,purpose:'EXACT_EVIDENCE_RELOCATION',entries:[{original:'x',...ref},{original:'x',...ref}]});put(p,'dup.json',duplicates);
 assert.throws(()=>new EvidenceReadPort(p,'dup.json',hash(duplicates)),/ambiguous/);
});
test('two-phase occurrence rejects phase2-only, mixed occurrence and incomplete success (synthetic records)',()=>{
 const start={type:'step_start',step:'review-architecture',iteration:2,workflow:'enterprise-lifecycle',stack:[{workflow_ref:'bound'}]};
 const content='```enterprise-architecture-attestation\n{"purpose":"synthetic-test-only"}\n```';
 const row=phase=>({...start,type:'phase_complete',phase,status:'done',content});
 const c={identity:{workflow:'enterprise-lifecycle',workflowRef:'bound'},records:[start,row(1),row(2),{...start,type:'step_complete',status:'done'}]};
 assert.equal(completedOccurrence(c,start.step,2,'enterprise-architecture-attestation').att.purpose,'synthetic-test-only');
 const bad=structuredClone(c);bad.records.splice(1,1);assert.throws(()=>completedOccurrence(bad,start.step,2,'enterprise-architecture-attestation'),/two-phase/);
 const mixed=structuredClone(c);mixed.records[1].iteration=1;assert.throws(()=>completedOccurrence(mixed,start.step,2,'enterprise-architecture-attestation'),/two-phase/);
 const changed=structuredClone(c);changed.records[2].content=content.replace('synthetic-test-only','changed');assert.throws(()=>completedOccurrence(changed,start.step,2,'enterprise-architecture-attestation'),/mismatch/);
});
test('transaction commit is exclusive and partial or tampered sets cannot authenticate',t=>{
 const p=fixture(t),raw=encode({issues:{},approvals:{}});publishExclusive(p,'attempt/progress.json',raw);
 assert.throws(()=>readCommit(p,'commit.json'),/ENOENT/);
 const commit=encode({schemaVersion:1,kind:'fresh-initialization',components:[{path:'attempt/progress.json',sha256:hash(raw),bytes:raw.length}]});publishExclusive(p,'commit.json',commit);
 assert.throws(()=>readCommit(p,'commit.json'),/initialization attempt identity/);
 assert.throws(()=>publishExclusive(p,'commit.json',commit),/foreign existing/);
 put(p,'attempt/progress.json','tampered');assert.throws(()=>readCommit(p,'commit.json'),/initialization attempt identity/);
});
test('OS-held product lock excludes concurrent writers and retains a failure fence',async t=>{
 const p=fixture(t),binding={runSlug:'synthetic-fixture',inputsDigest:'same'};
 await productTransaction(p,binding,async()=>{
  await assert.rejects(()=>productTransaction(p,binding,async()=>assert.fail('second writer admitted')),/lock refused/);
 });
 assert(!fs.existsSync(join(p,'evidence/enterprise/gate.lock')));
 await assert.rejects(()=>productTransaction(p,binding,async()=>{throw Error('injected crash boundary');}),/injected/);
 assert(fs.existsSync(join(p,'evidence/enterprise/gate.lock')));
 await assert.rejects(()=>productTransaction(p,binding,async()=>assert.fail('live or reused PID admitted')),/lock refused/);
});
test('real repair CLI refuses fresh initialization without product-state writes',async t=>{
 const f=await legacyRepairFixture(t);
 // A registered legacy run with no provider session must refuse initialization.
 fs.unlinkSync(join(f.paths.sessionsDirectory,'persona_sessions.json'));
 const before=tree(f.temporary);
 assert.notEqual(JSON.parse(fs.readFileSync(join(f.root,'work/enterprise/plan.json'))).entryMode,'fresh-project');
 const result=f.cli(['batch','--initialize-fresh-project'],{readonly:false});
 assert.notEqual(result.status,0);assert.match(result.stderr,/context provider session unavailable|regular enterprise lifecycle/);
 assert.deepEqual(tree(f.temporary),before,'no progress, lock, product or registration writes');
});
