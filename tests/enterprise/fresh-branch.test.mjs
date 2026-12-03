import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {hash,snapshot} from '../../scripts/enterprise/evidence.mjs';
import {verifyBranchHistoryPayloads,readBranchHistory} from '../../scripts/enterprise/fresh-branch.mjs';
import {projectBranchDecision,vectorHash} from '../../scripts/enterprise/branch-contract.mjs';
import {productTransaction,encode} from '../../scripts/enterprise/product-transaction.mjs';
import {legacyRepairFixture,tree} from './evidence-fixture.mjs';
const root=resolve(import.meta.dirname,'../..');
function fixture(t){const p=fs.mkdtempSync(join(tmpdir(),'fresh-branch-'));t.after(()=>fs.rmSync(p,{recursive:true,force:true}));return p;}
test('branch deferral retains real failure output and refuses tampering or running history',t=>{
 const p=fixture(t);fs.mkdirSync(join(p,'out'));fs.writeFileSync(join(p,'out/failure.json'),'actual fixture diagnostic');
 fs.writeFileSync(join(p,'stdout.tap'),'TAP version 13\nnot ok 1 - fixture failure\n');fs.writeFileSync(join(p,'stderr.txt'),'fixture error');
 const receipt={status:'failed',error:'nonzero exit 1',suites:[{stdout:'stdout.tap',stdoutHash:hash(fs.readFileSync(join(p,'stdout.tap'))),stderr:'stderr.txt',stderrHash:hash('fixture error'),outputDirectory:'out',outputs:snapshot(p,['out'])}]};
 verifyBranchHistoryPayloads(p,receipt);
 assert.throws(()=>verifyBranchHistoryPayloads(p,{...receipt,status:'running'}),/explicit recovery/);
 assert.throws(()=>verifyBranchHistoryPayloads(p,{...receipt,error:undefined}),/diagnosis/);
 fs.writeFileSync(join(p,'out/failure.json'),'hidden failure');assert.throws(()=>verifyBranchHistoryPayloads(p,receipt),/changed evidence bytes/);
 fs.writeFileSync(join(p,'out/failure.json'),'actual fixture diagnostic');fs.writeFileSync(join(p,'stderr.txt'),'different');assert.throws(()=>verifyBranchHistoryPayloads(p,receipt),/changed evidence bytes/);
});
test('decision projection uses fenced CAS and cannot add product approval (storage fixture only)',async t=>{
 const p=fixture(t),path='work/enterprise/progress.json';fs.mkdirSync(join(p,'work/enterprise'),{recursive:true});
 const progress={schemaVersion:2,entryMode:'fresh-project',activeBatchId:null,issues:{'ENT-2811':{status:'OPEN'}},approvals:{},branchDecisions:[]};
 const proposal={branchId:'B61',priorVectorHash:vectorHash([]),request:{schemaVersion:1,purpose:'BRANCH_DECISION_ONLY',branchId:'B61',disposition:'DEFERRED',mode:'UNTRAINED_PERMITTED_MODEL',conditions:[{path:'evidence/enterprise/conditions/unit.json',sha256:hash('unit')}],reason:'No actual serving need in fixture',reevaluationTriggers:['Need changes'],validUntil:'2027-01-01T00:00:00Z'}};
 const ref={branchId:'B61',report:'evidence/unit-review.md',reportHash:hash('unit-not-real-review')},next=projectBranchDecision(progress,proposal,ref);
 const before=encode(progress),after=encode(next);fs.writeFileSync(join(p,path),before);
 const binding={purpose:'SYNTHETIC_DECISION_STORAGE_ONLY'};
 await productTransaction(p,binding,lease=>lease.replace(path,before,after));
 assert.deepEqual(JSON.parse(fs.readFileSync(join(p,path))).issues,progress.issues);assert.deepEqual(next.approvals,{});
 await productTransaction(p,binding,lease=>lease.replace(path,before,after));
 await assert.rejects(()=>productTransaction(p,binding,lease=>lease.replace(path,before,encode({...next,issues:{}}))),/compare-and-swap/);
 assert.deepEqual(fs.readFileSync(join(p,path)),after);
});
test('branch decisions cannot hide an unindexed failure or substitute its batch identity',t=>{
 const p=fixture(t),dir=join(p,'evidence/enterprise/runs');fs.mkdirSync(join(dir,'unit-failure'),{recursive:true});
 const receipt={id:'unit-failure',batchId:'B61',status:'failed',error:'fixture failed before suite launch',suites:[]};
 fs.writeFileSync(join(dir,'unit-failure/receipt.json'),JSON.stringify(receipt));
 const entry={id:receipt.id,batchId:receipt.batchId,path:'evidence/enterprise/runs/unit-failure/receipt.json'};
 fs.writeFileSync(join(dir,'index.json'),JSON.stringify({schemaVersion:1,runs:[entry]}));
 assert.equal(readBranchHistory(p,'B61')[0].status,'failed');
 fs.writeFileSync(join(dir,'index.json'),JSON.stringify({schemaVersion:1,runs:[]}));
 assert.throws(()=>readBranchHistory(p,'B61'),/unindexed or missing/);
 fs.writeFileSync(join(dir,'index.json'),JSON.stringify({schemaVersion:1,runs:[{...entry,batchId:'B60'}]}));
 assert.throws(()=>readBranchHistory(p,'B61'),/indexed run batch changed/);
});
test('real repair CLI refuses branch writes without creating enterprise progress',async t=>{
 const f=await legacyRepairFixture(t),before=tree(f.temporary);
 assert.notEqual(JSON.parse(fs.readFileSync(join(f.root,'work/enterprise/plan.json'))).entryMode,'fresh-project');
 for(const flag of ['--propose-branch','--import-branch']){
  const r=f.cli(['batch',flag],{readonly:false});
  assert.notEqual(r.status,0);assert.match(r.stderr,/branch operations require fresh-project/);
 }
 assert.deepEqual(tree(f.temporary),before,'no progress, lock, product or registration writes');
});
