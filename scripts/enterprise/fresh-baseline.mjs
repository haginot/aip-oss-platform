import {freshBaselineDeadlines,readVerificationPlan} from './execution-deadlines.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,relative} from 'node:path';
import {hash,inputs,snapshot,confined} from './evidence.mjs';
import {materialize} from './materialize-inputs.mjs';
import {baselineInventory,captureBaselineBundle,restoreBaselineBundle,verifyBaselineBundle,bundleLimits} from './baseline-bundle.mjs';
import {runSuiteProcess} from './suite-process.mjs';
import {validateOwnedSuiteOutput} from './gate-execution.mjs';
import {auditCurrent} from '../release/current-input-audit.mjs';
const reserve=128*1024**2;
function free(path){const s=fs.statfsSync(path);return s.bavail*s.bsize;}
function save(path,value){
 const fd=fs.openSync(path+'.tmp','w',0o600);
 try{fs.writeFileSync(fd,JSON.stringify(value,null,2)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 fs.renameSync(path+'.tmp',path);const dir=fs.openSync(join(path,'..'),'r');try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
}
// Local peak checks supplement the authentic parent gate's live aggregate
// ledger. They never authorize a run or replace its 20 GiB admission boundary.
export async function freshBaseline(root,output){
 assert.equal(JSON.parse(fs.readFileSync(confined(root,'work/enterprise/plan.json'))).entryMode,'fresh-project');
 return runBoundedBaseline(root,output);
}
// This suite runner creates evidence only. It has no progress/approval importer.
// Exported separately to exercise real failed commands in small legacy fixtures
// without pretending that the fixture has a verified fresh executing runtime.
export async function runBoundedBaseline(root,output){
 const plan=JSON.parse(fs.readFileSync(confined(root,'work/enterprise/plan.json')));
 const outRel=relative(fs.realpathSync(root),output);
 assert(outRel.startsWith('evidence/enterprise/'),'fresh baseline output must remain in owned evidence');output=confined(root,outRel);
 const requiresOwner=plan.entryMode==='fresh-project'||process.env.ENTERPRISE_SUITE_OWNER!==undefined||process.env.ENTERPRISE_SUITE_OUTPUT!==undefined;
 if(requiresOwner)assert.equal(validateOwnedSuiteOutput(),output,'baseline owned output differs from requested output');
 if(fs.existsSync(output)){
  const entries=fs.readdirSync(output);
  if(entries.length){
   assert.deepEqual(entries,['.enterprise-suite-owner.json'],'baseline output already contains an attempt');
   if(!requiresOwner)assert.equal(validateOwnedSuiteOutput(),output,'baseline owned output differs from requested output');
  }
 }
 const before=inputs(root);
 const protectedBefore=snapshot(root,plan.protectedFiles.map(e=>e.path));
 for(const e of plan.protectedFiles)assert.equal(protectedBefore.entries.find(x=>x.path===e.path)?.sha256,e.sha256,'protected baseline changed');
 const evidence=baselineInventory(root),sourceBytes=before.entries.reduce((n,e)=>n+e.bytes,0);
 assert(free(root)>=reserve+sourceBytes+evidence.bytes*2,'baseline materialization and failure reserve do not fit');
 fs.mkdirSync(output,{recursive:true});
 const target=join(output,'working'),report={schemaVersion:2,purpose:'FRESH_BASELINE_EXECUTION_NOT_APPROVAL',status:'running',startedAt:new Date().toISOString(),sourceRoot:root,executionRoot:target,inputs:before,protectedBefore,commands:[],cleanupConfirmed:true};
 const persist=()=>save(join(output,'baseline.json'),report);persist();let originalError;
 try{
  const history=captureBaselineBundle(root,root);save(join(output,'baseline-before.bundle.json'),history);report.historyDigest=history.digest;persist();
  fs.mkdirSync(target);fs.symlinkSync(join(root,'node_modules'),join(target,'node_modules'),'dir');
  materialize(root,target,before);restoreBaselineBundle(root,target,history);
  // A fresh projection deliberately carries no mutable old run manifest.
  // Start an empty local execution log; only run-stage may append receipts.
  // This is inside the disposable baseline, never enterprise progress.
  if(!fs.existsSync(join(target,'evidence/run-manifest.json')))
   fs.writeFileSync(join(target,'evidence/run-manifest.json'),JSON.stringify({schemaVersion:1,runs:[]})+'\n',{flag:'wx'});
  // The working tree is nested under the source's evidence namespace. mise
  // also reads the parent config; both exact trees were just hash-checked.
  const env={...process.env,MISE_TRUSTED_CONFIG_PATHS:[root,target].join(':')};delete env.NODE_TEST_CONTEXT;
  for(const key of Object.keys(env))if(key.startsWith('TAKT_CENTRAL_')||key==='TAKT_CONFIG_DIR')delete env[key];
  const recheck=()=>{
   assert(free(root)>=reserve,'baseline live failure reserve exhausted');baselineInventory(target,bundleLimits,'outputs');
   let logs=0;for(const stage of ['release','final'])for(const kind of ['stdout','stderr']){const p=join(output,`${stage}.${kind}.log`);if(fs.existsSync(p))logs+=fs.statSync(p).size;}
   assert(logs<=bundleLimits.rawBytes,'baseline log reservation exceeded');
  };
  const deadlines=freshBaselineDeadlines(readVerificationPlan(target));
  for(const stage of ['release','final']){
   const argv=['bash','.takt/quality-gates/platform-gate.sh',stage],startedAt=new Date().toISOString();
   const out=fs.openSync(join(output,`${stage}.stdout.log`),'wx'),err=fs.openSync(join(output,`${stage}.stderr.log`),'wx');
   let result;report.cleanupConfirmed=false;persist();
   try{result=await runSuiteProcess({argv,cwd:target,env,stdout:out,stderr:err,timeoutMs:stage==='release'?deadlines.releaseMs:deadlines.finalMs,recheck});}
   finally{fs.fsyncSync(out);fs.fsyncSync(err);fs.closeSync(out);fs.closeSync(err);}
   report.cleanupConfirmed=result.supervision.cleanupConfirmed;
   report.commands.push({argv,cwd:target,startedAt,finishedAt:new Date().toISOString(),exitCode:result.status,signal:result.signal,error:result.error?.message,supervision:result.supervision,
    stdoutHash:hash(fs.readFileSync(join(output,`${stage}.stdout.log`))),stderrHash:hash(fs.readFileSync(join(output,`${stage}.stderr.log`)))});persist();
   assert.equal(result.status,0,`${stage} gate failed`);assert.equal(result.signal,null);assert(!result.error);
  }
  const verification=JSON.parse(fs.readFileSync(join(target,'verification/plan.json'))),manifest=JSON.parse(fs.readFileSync(join(target,'evidence/run-manifest.json')));
  report.audit=auditCurrent(target,verification,manifest,['architecture','plan','mechanism','implementation','demo','bcp','release']);
  for(const stage of report.audit.stages)assert(manifest.runs.filter(r=>r.stage===stage).at(-1).startedAt>=report.startedAt,'historical receipt');
  assert.deepEqual(inputs(target),before,'materialized inputs changed');report.status='passed';
 }catch(error){originalError=error;report.status='failed';report.error=error.message;}
 finally{
  try{
   assert(report.cleanupConfirmed,'baseline descendants not confirmed stopped; retain working files');
   if(fs.existsSync(join(target,'evidence'))){
    const inventory=baselineInventory(target,bundleLimits,'outputs');assert(free(root)>=reserve+inventory.bytes,'baseline evidence preservation reserve exhausted');
    const result=captureBaselineBundle(target,root,bundleLimits,'outputs');save(join(output,'baseline-after.bundle.json'),result);verifyBaselineBundle(root,result);report.resultDigest=result.digest;
   }
   assert.deepEqual(inputs(root),before,'checkout inputs changed');assert.deepEqual(snapshot(root,plan.protectedFiles.map(e=>e.path)),protectedBefore,'protected bytes changed');
   report.finishedAt=new Date().toISOString();persist();
   // Only our materialization after group quiescence and complete readback.
   if(fs.existsSync(target))fs.rmSync(target,{recursive:true});
  }catch(error){report.status='failed';report.preservationError=error.message;report.finishedAt=new Date().toISOString();persist();originalError??=error;}
 }
 if(originalError)throw originalError;assert.equal(report.status,'passed',report.error);return report;
}
