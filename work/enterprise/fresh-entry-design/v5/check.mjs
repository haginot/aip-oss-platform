// Design checks only, no workflow execution and no product mutations.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {loadWorkflowFromFile} from '../../../../node_modules/takt/dist/infra/config/loaders/workflowFileLoader.js';
import {validateReadonlyDefinition} from '../../../../scripts/enterprise/approval.mjs';
const dir=import.meta.dirname,root=join(dir,'../../../..');
const previous=loadWorkflowFromFile(join(dir,'../enterprise-lifecycle.proposed.yaml'),root);
const current=loadWorkflowFromFile(join(dir,'enterprise-lifecycle.proposed.yaml'),root);
assert.equal(current.maxSteps,236);
assert.deepEqual(current.steps.map(s=>s.name),previous.steps.map(s=>s.name));
for(const step of current.steps){
 const old=previous.steps.find(s=>s.name===step.name);
 assert(step.instruction.includes('work/enterprise/fresh-entry-design/v5/ARCHITECTURE.md'));
 for(const k of ['rules','qualityGates','sessionKey','capabilityProviderOptions','edit','allowGitCommit'])assert.deepEqual(step[k],old[k],`${step.name} ${k}`);
 if(['review-architecture','review-foundation','final-audit'].includes(step.name))validateReadonlyDefinition(step,step.name);
}
const audit=spawnSync('python3',[join(dir,'audit.py')],{cwd:root,encoding:'utf8',maxBuffer:1024*1024});
assert.equal(audit.status,0,audit.stderr);
assert.deepEqual(JSON.parse(audit.stdout),JSON.parse(fs.readFileSync(join(dir,'source-audit.json'))),'scope audit changed');
const a=JSON.parse(audit.stdout);
assert.equal(a.bodyRecords.length,231);
assert.equal(a.bodyRecords.filter(x=>x.historical).length,190);
assert.equal(a.githubBodyRecords.length,22);
console.log(JSON.stringify({status:'V5_DESIGN_CHECKS_ONLY_NOT_APPROVAL',snapshotFiles:a.snapshotFiles,
 currentBodies:231,historicalBodies:190,githubBodies:22,catalogACs:773,batches:70,maxSteps:236,
 v5Compiler:'TAKT 0.71.0',rulesAndGatesPreserved:true,readonlyReviewerDefinitions:3}));
