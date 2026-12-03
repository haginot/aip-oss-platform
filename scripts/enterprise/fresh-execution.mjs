import {resolveExecutionSuiteDeadline} from './execution-deadlines.mjs';
// Fresh runs use the same TAP/receipt contract, with every index and receipt
// publication fenced by the live product writer. Test stdout remains raw evidence.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {hash,confined,inputs,snapshot,parseTap,validateRun} from './evidence.mjs';
import {encode} from './product-transaction.mjs';
import {runSuiteProcess} from './suite-process.mjs';
import {freshSuiteOutputPolicy} from './suite-output.mjs';
import {reserveBatchReceipt} from './execution-budget.mjs';
import {ownedSuiteOutput} from './gate-execution.mjs';
export async function executeFresh(root,batchId,suites,session,lease,recheck,budget){
 const executionCheck=async()=>{await lease.check();await recheck();};
 await executionCheck();
 const id=`${Date.now()}-${randomUUID()}`,directory=`evidence/enterprise/runs/${id}`,receiptPath=directory+'/receipt.json';
 const claim=budget||JSON.parse(fs.readFileSync(confined(root,'work/enterprise/plan.json'))).entryMode==='fresh-project'
  ?await reserveBatchReceipt(budget,root,session,lease,id,batchId):null;
 const indexPath='evidence/enterprise/runs/index.json',indexRaw=fs.readFileSync(confined(root,indexPath));
 const index=JSON.parse(indexRaw),run={schemaVersion:1,id,batchId,implementationSession:session,startedAt:new Date().toISOString(),status:'running',inputs:inputs(root),outputPolicy:freshSuiteOutputPolicy,suites:[]};
 if(claim)run.executionBudget=claim;
 let receiptRaw=encode(run);
 await lease.publish(receiptPath,receiptRaw);
 index.runs.push({id,batchId,path:receiptPath});await lease.replace(indexPath,indexRaw,encode(index));
 const save=async()=>{await recheck();const next=encode(run);await lease.replace(receiptPath,receiptRaw,next);receiptRaw=next;};
 try{
  assert(suites.length,'empty suite');
  for(const [n,suite] of suites.entries()){
   await recheck();assert(fs.existsSync(confined(root,suite.path)),`missing suite ${suite.path}`);
   const outputDirectory=`${directory}/suite-${n}`;fs.mkdirSync(confined(root,outputDirectory));
   const stdout=outputDirectory+'/stdout.tap',stderr=outputDirectory+'/stderr.log';
   const out=fs.openSync(confined(root,stdout),'wx'),err=fs.openSync(confined(root,stderr),'wx');
   const startedAt=new Date().toISOString(),env={...process.env,...ownedSuiteOutput(confined(root,outputDirectory))};
   delete env.NODE_TEST_CONTEXT;
   // Parent central ownership is never delegated to test processes.
   for(const key of Object.keys(env))if(key.startsWith('TAKT_CENTRAL_')||key==='TAKT_CONFIG_DIR')delete env[key];
   let result;
   try{result=await runSuiteProcess({argv:suite.command,cwd:root,env,stdout:out,stderr:err,outputLimit:freshSuiteOutputPolicy.combinedBytes,timeoutMs:resolveExecutionSuiteDeadline(suite,root),recheck:executionCheck});}
   finally{fs.fsyncSync(out);fs.fsyncSync(err);fs.closeSync(out);fs.closeSync(err);}
   const text=fs.readFileSync(confined(root,stdout),'utf8');
   const row={id:suite.id,definitionHash:hash(JSON.stringify(suite)),argv:suite.command,cwd:root,runtime:{node:process.version,executable:process.execPath},
    startedAt,finishedAt:new Date().toISOString(),exitCode:result.status,signal:result.signal,error:result.error?.message,supervision:result.supervision,outputCapture:result.outputCapture,stdout,stderr,
    stdoutHash:hash(text),stderrHash:hash(fs.readFileSync(confined(root,stderr))),outputDirectory,outputs:snapshot(root,[outputDirectory]),inputsAfter:inputs(root).digest};
   run.suites.push(row);await save();
   assert.equal(result.status,0,`nonzero exit ${suite.id}: ${result.status}; see ${stderr}`);assert.equal(result.signal,null,'signal');assert(!result.error,'subprocess error');
   assert.equal(row.inputsAfter,run.inputs.digest,'changed input during run');row.tap=parseTap(text,suite.requiredAssertions);await save();
  }
  run.status='passed';run.finishedAt=new Date().toISOString();validateRun(root,run,suites);await save();return run;
 }catch(error){
  run.status='failed';run.error=error.message;run.finishedAt=new Date().toISOString();
  // A failed current check revokes execution, not the obligation to preserve
  // this attempt's diagnosis. This narrow CAS cannot publish success or approval;
  // loss of the writer lease still fences it at the storage boundary.
  try{await lease.replace(receiptPath,receiptRaw,encode(run));}catch(recordError){throw new AggregateError([error,recordError],error.message+'; failure receipt fenced: '+recordError.message);}
  throw error;
 }
}
