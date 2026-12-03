import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {hash,snapshot,parseTap} from '../../scripts/enterprise/evidence.mjs';
import {classifyRegenerationInputs,envelopePath} from '../../scripts/enterprise/fresh-scope.mjs';
import {validateCandidate} from '../../scripts/enterprise/closure.mjs';
const runtimeDigest=hash('isolated fixture runtime, not authority');
const envelope=JSON.stringify({editablePrefixes:['src/','tests/','scripts/','work/','.takt/','config/','verification/']});
function manifest(values,policy=envelope){
 const entries=Object.entries({...values,[envelopePath]:policy}).map(([path,raw])=>({path,bytes:Buffer.byteLength(raw),sha256:hash(raw)})).sort((a,b)=>a.path.localeCompare(b.path,'en'));
 return {entries,runtimeDigest,digest:hash(JSON.stringify({entries,runtimeDigest}))};
}
test('ordinary edits produce the complete added, removed and modified input list without changing manifests',()=>{
 const before=manifest({'src/a':'old','tests/removed':'old','src/same':'same'}),after=manifest({'src/a':'new','src/added':'new','src/same':'same'});
 const frozen=JSON.stringify([before,after]);
 const result=classifyRegenerationInputs(before,after,envelope);
 assert.deepEqual(result.changes.map(c=>[c.path,c.kind]),[['src/a','MODIFIED'],['src/added','ADDED'],['tests/removed','REMOVED']]);
 assert.equal(result.entryInputsDigest,before.digest);assert.equal(result.inputsDigest,after.digest);
 assert.equal(result.changes[1].before,null);assert.equal(result.changes[2].after,null);
 assert.equal(JSON.stringify([before,after]),frozen);
 assert.deepEqual(classifyRegenerationInputs(before,before,envelope).changes,[]);
});
test('editable roots match path boundaries and cannot authorize control or original requirement changes',async t=>{
 for(const path of ['src-foreign/a','tests-other/a','scripts/enterprise/verify.mjs','scripts/native-controls/runtime-record.mjs',
  'scripts/release/current-input-audit.mjs','work/enterprise/plan.json','work/enterprise/issues/ENT-2618.md',
  'work/enterprise/fresh/provider.json','.takt/workflows/enterprise-lifecycle.yaml','config/native-upstream.json',
  'verification/plan.json','package.json','src/AGENTS.md','scripts/platform-control.mjs','evidence/ACCEPTANCE_MATRIX.md'])await t.test(path,()=>{
   const before=manifest({[path]:'old'}),after=manifest({[path]:'new'});
   assert.throws(()=>classifyRegenerationInputs(before,after,envelope),/outside execution envelope|boundary/);
  });
 const exact=JSON.stringify({editablePrefixes:['src/only.mjs']});
 assert(classifyRegenerationInputs(manifest({},exact),manifest({'src/only.mjs':'new'},exact),exact));
 assert.throws(()=>classifyRegenerationInputs(manifest({},exact),manifest({'src/only.mjs.evil':'new'},exact),exact),/outside/);
});
test('malformed scopes, ambiguous inventories, changed envelopes and runtimes cannot enable regeneration',async t=>{
 for(const prefix of ['', '/', '../src', 'src//', 'src/../tests', 'src\\tests', './src'])await t.test(JSON.stringify(prefix),()=>{
  const raw=JSON.stringify({editablePrefixes:[prefix]}),before=manifest({},raw),after=manifest({'src/a':'new'},raw);
  assert.throws(()=>classifyRegenerationInputs(before,after,raw),/noncanonical/);
 });
 const before=manifest({'src/a':'old'}),after=manifest({'src/a':'new'});
 const duplicate=structuredClone(after);duplicate.entries.push(duplicate.entries[0]);
 assert.throws(()=>classifyRegenerationInputs(before,duplicate,envelope),/duplicate/);
 assert.throws(()=>classifyRegenerationInputs(before,{...after,digest:hash('wrong')},envelope),/digest mismatch/);
 assert.throws(()=>classifyRegenerationInputs(before,after,envelope+' '),/envelope/);
 const runtime={...after,runtimeDigest:hash('changed')};runtime.digest=hash(JSON.stringify({entries:runtime.entries,runtimeDigest:runtime.runtimeDigest}));
 assert.throws(()=>classifyRegenerationInputs(before,runtime,envelope),/runtime/);
 const unknown=structuredClone(after);unknown.entries[0].mode=0o777;
 assert.throws(()=>classifyRegenerationInputs(before,unknown,envelope),/input fields/);
});
for(const evolvePlan of [false,true])test(`archived fresh candidate verifies actual command evidence without live source reads; plan evolution=${evolvePlan}`,t=>{
 const root=fs.mkdtempSync(join(tmpdir(),'fresh-regeneration-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const put=(path,raw)=>{fs.mkdirSync(join(root,path,'..'),{recursive:true});fs.writeFileSync(join(root,path),raw);};
 const suite={id:'actual',command:[process.execPath,'--test','--test-reporter=tap','test.mjs'],requiredAssertions:['actual arithmetic']};
 const oldSuite=structuredClone(suite);
 if(evolvePlan)suite.requiredAssertions.push('additional negative');
 const policy=evolvePlan?JSON.stringify({editablePrefixes:['src'],planSuiteEvolution:{schemaVersion:1,suiteDefinitions:[{issueId:'ENT-fixture',suite}]}}):envelope;
 put('test.mjs',"import test from 'node:test';import assert from 'node:assert/strict';test('actual arithmetic',()=>assert.equal(6*7,42));test('additional negative',()=>assert.notEqual(6*7,43));\n");
 const env={...process.env};delete env.NODE_TEST_CONTEXT;
 const result=spawnSync(suite.command[0],suite.command.slice(1),{cwd:root,encoding:'utf8',env});assert.equal(result.status,0,result.stderr);
 const issue={id:'ENT-fixture',suites:[suite]},batch={id:'B00',issueIds:[issue.id]},planText=JSON.stringify({entryMode:'fresh-project',issues:[issue],batches:[batch]});
 const oldPlan=JSON.parse(planText);oldPlan.issues[0].suites=[oldSuite];const oldPlanText=JSON.stringify(oldPlan);
 const before=manifest({'src/domain':'old','work/enterprise/plan.json':oldPlanText},policy),after=manifest({'src/domain':'new','work/enterprise/plan.json':planText},policy);
 const dir='evidence/enterprise/runs/fixture/suite';put(dir+'/stdout',result.stdout);put(dir+'/stderr',result.stderr);
 const outputs=snapshot(root,[dir]);
 const run={id:'fixture',batchId:'B00',status:'passed',implementationSession:'fixture-not-provider',inputs:after,suites:[{
  id:suite.id,definitionHash:hash(JSON.stringify(suite)),argv:suite.command,exitCode:0,signal:null,startedAt:'fixture-start',finishedAt:'fixture-end',cwd:root,runtime:'fixture',
  inputsAfter:after.digest,stdout:dir+'/stdout',stderr:dir+'/stderr',stdoutHash:hash(result.stdout),stderrHash:hash(result.stderr),outputDirectory:dir,outputs,tap:parseTap(result.stdout,suite.requiredAssertions)}]};
 const runRaw=JSON.stringify(run);put('evidence/enterprise/runs/fixture/receipt.json',runRaw);
 const entry={schemaVersion:2,entryMode:'fresh-project',batchId:'B00',planText:oldPlanText,inputs:before,inputsDigest:before.digest,decisionVector:[],closure:['B00'],predecessors:[]};
 const entryRaw=JSON.stringify(entry),entryPath='evidence/entry.json';put(entryPath,entryRaw);
 const candidate={schemaVersion:2,purpose:'FRESH_REGENERATION_REVIEW',activeBatchId:'B00',entryPath,entrySha256:hash(entryRaw),entryInputsDigest:before.digest,
  oldPlanSha256:hash(oldPlanText),planSha256:hash(planText),planText,inputs:after,oldVectorSha256:hash('[]'),decisionVector:[],
  regeneration:{envelopeText:policy,...classifyRegenerationInputs(before,after,policy,{before:oldPlanText,after:planText})},members:[{
   batchId:'B00',runId:run.id,receiptHash:hash(JSON.stringify(run)),receiptSha256:hash(runRaw),outputsDigest:hash(JSON.stringify([outputs])),builderSession:run.implementationSession,
   issueIds:[issue.id],issues:[issue],suites:[suite]}]};
 const check=value=>{const raw=JSON.stringify(value),candidatePath='evidence/candidate.json';put(candidatePath,raw);return validateCandidate(root,{candidatePath,candidateSha256:hash(raw)});};
 assert.equal(check(candidate).runs.length,1);
 if(evolvePlan){const omitted=structuredClone(candidate);delete omitted.regeneration.planSuiteChanges;assert.throws(()=>check(omitted),/classification/);}
 const omitted=structuredClone(candidate);omitted.regeneration.changes=[];assert.throws(()=>check(omitted),/classification/);
 const missing=structuredClone(candidate);delete missing.regeneration;assert.throws(()=>check(missing),/full regeneration/);
 const replaced=structuredClone(candidate);replaced.regeneration.envelopeText=JSON.stringify({editablePrefixes:['']});assert.throws(()=>check(replaced),/envelope/);
 assert.equal(fs.existsSync(join(root,'work/enterprise/progress.json')),false);
});
