import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {operationReadiness,requireOperationReady} from '../../scripts/enterprise/operation-readiness.mjs';
import {createFreshSelection} from '../../scripts/enterprise/fresh-selection.mjs';
import {currentContracts} from '../../scripts/enterprise/fresh-plan.mjs';
test('missing current suites refuse public selection without any publication',async t=>{
 const root=fs.mkdtempSync(join(tmpdir(),'not-implemented-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const {plan}=currentContracts(resolve(import.meta.dirname,'../..'));
 const batch=plan.batches.find(b=>b.issueIds.includes('ENT-203'));
 const before=fs.readdirSync(root);
 await assert.rejects(()=>createFreshSelection(root,plan,batch,()=>[],{},{}),e=>e.code==='BLOCKED_NOT_IMPLEMENTED'&&e.details.remaining.some(i=>i.issueId==='ENT-203'));
 assert.deepEqual(fs.readdirSync(root),before);
});
test('suite presence permits selection preflight only and never removes conditional obligations',t=>{
 const root=fs.mkdtempSync(join(tmpdir(),'operation-ready-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.writeFileSync(join(root,'suite.mjs'),'// test fixture, no approval');
 const plan={entryMode:'fresh-project',issues:[{id:'fixture',suites:[{id:'s',path:'suite.mjs',command:['node','suite.mjs'],requiredAssertions:['positive','denial']}]}],batches:[{id:'B00',issueIds:['fixture']},{id:'B59',issueIds:['fixture']}]};
 assert.equal(requireOperationReady(root,plan,plan.batches[0]).status,'IMPLEMENTATION_PATHS_PRESENT_NOT_ACCEPTANCE');
 assert.equal(operationReadiness(root,plan,plan.batches[1]).status,'BLOCKED_NOT_IMPLEMENTED');
 fs.unlinkSync(join(root,'suite.mjs'));assert.throws(()=>requireOperationReady(root,plan,plan.batches[0]),/missing suite/);
});
