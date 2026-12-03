import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {parse} from 'yaml';
import {routes} from '../scripts/model-routing.mjs';
import {preparedFiles,preparationRecipe} from '../scripts/enterprise/release-source.mjs';
import {snapshot} from '../scripts/enterprise/evidence.mjs';
import {currentContracts} from '../scripts/enterprise/fresh-plan.mjs';
const source=resolve(import.meta.dirname,'..');
test('fresh preparation compiles every regular step to Astra high and contains no inherited task',async t=>{
 const root=fs.mkdtempSync(join(tmpdir(),'fresh-routing-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const {plan}=currentContracts(source);
 const files=preparedFiles(source,{schemaVersion:1,purpose:'FRESH_ENTRY_RELEASE_SOURCE',preparationRecipe,
  files:snapshot(source,['package.json','.takt/tasks.yaml']).entries,protectedFiles:plan.protectedFiles});
 for(const name of ['.takt/runtime.yaml','.takt/tasks.yaml','.takt/workflows/enterprise-lifecycle.yaml']){
  fs.mkdirSync(join(root,name,'..'),{recursive:true});fs.writeFileSync(join(root,name),files.get(name));
 }
 const global=join(root,'global');fs.mkdirSync(global);
 const result=await routes(root,{globalConfigDir:global,workflowName:'enterprise-lifecycle'});
 assert.equal(result.steps.length,6);
 for(const step of result.steps){
  assert.equal(step.provider,'codex');assert.deepEqual(step.progression,Array(4).fill('gpt-6-astra'));
  assert.deepEqual(step.efforts,Array(4).fill('high'));assert.equal(step.providerOptions.codex.fastMode,false);
  assert.equal(step.providerOptions.codex.permissionControl,'takt');
 }
 const workflow=parse(files.get('.takt/workflows/enterprise-lifecycle.yaml').toString());
 assert.equal(workflow.max_steps,236);assert.equal(workflow.initial_step,'design-architecture');
 assert.deepEqual(parse(files.get('.takt/tasks.yaml').toString()),{tasks:[]});
 await assert.rejects(routes(root,{globalConfigDir:global,workflowName:'../foreign'}),/unknown routing/);
 assert(!files.has('work/enterprise/progress.json'));
});
