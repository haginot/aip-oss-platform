// Design-only, read-only observations; no approval, registration or initialization.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {currentContext} from '../../../../scripts/enterprise/context.mjs';
import {verifyFreshRuntime} from '../../../../scripts/native-controls/fresh-runtime.mjs';
import {describeRuntime} from '../../../../scripts/native-controls/describe-runtime.mjs';
import {decodeRuntimeRecord} from '../../../../scripts/native-controls/runtime-record.mjs';
import {currentContracts,validateCurrentPlan} from '../../../../scripts/enterprise/fresh-plan.mjs';
import {emptyLedger,nextReservation} from '../../../../scripts/enterprise/capacity-ledger.mjs';
import {forecastStageCapacity} from '../../../../scripts/enterprise/retention.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const root=process.cwd(),ctx=await currentContext(root,{requireSession:false});
const global=fs.realpathSync(join(process.env.HOME,'.takt'));
const directory=join(global,'state/projects',ctx.identity.stateId,'events');
const workers=fs.readdirSync(directory).filter(n=>/^runtime-.*\.json$/.test(n)).map(n=>{
 const path=join(directory,n),raw=fs.readFileSync(path);return {path,sha256:sha(raw),value:decodeRuntimeRecord(JSON.parse(raw))};
}).filter(e=>e.value.runId===ctx.identity.runSlug);
assert.equal(workers.length,1);
const worker=workers[0],runtime=fs.realpathSync('node_modules/takt'),actual=describeRuntime(runtime);
assert.deepEqual(actual,worker.value.runtime);
const verified=verifyFreshRuntime(runtime),contracts=currentContracts(root);
const refusal=fn=>{try{return {refused:false,value:fn()};}catch(e){return {refused:true,error:e.message};}};
const MiB=1024**2,GiB=1024**3;
const export128=refusal(()=>nextReservation(emptyLedger(),0,{kind:'reserve',nonce:'v7-design-export-counterexample',reservation:{id:'export-v7',role:'export',bytes:128*MiB,status:'LIVE'}}));
const wholeRun=refusal(()=>forecastStageCapacity({schemaVersion:3,purpose:'FRESH_LIVE_CAPACITY',stage:'REGULAR',recordUpperBound:8*GiB,uniqueSourceReserve:0,nextWorkingBytes:MiB,failureReserve:MiB},
 {historicalActive:0,otherActive:0,reserved:8*GiB,hotCapacity:8*GiB,coldUsed:0,remainingRecords:236*70,measuredRecordUpperBound:1,physicalAvailable:200000*GiB,physicalOutstanding:0,hotAvailable:8*GiB}));
const stat=fs.statfsSync(root);
console.log(JSON.stringify({purpose:'V7_DESIGN_OBSERVATION_NOT_APPROVAL',observedAt:new Date().toISOString(),
 identity:ctx.identity,step:ctx.step,iteration:ctx.iteration,executionId:worker.value.executionId,
 provider:ctx.start.provider,model:ctx.start.model,providerOptions:ctx.start.providerOptions,
 sessionPresent:!!ctx.providerSessionId,completedPhaseResponses:ctx.phaseResponses?.length??0,
 home:process.env.HOME,global,workerRecord:{path:worker.path,sha256:worker.sha256},runtime,
 runtimeDigest:verified.digest,runtimeEntries:verified.entries.length,workerRuntimeEqualsActual:true,
 runtimeIdentitySha256:sha(JSON.stringify(actual)),node:actual.node,
 managedCodex:actual.managedCodex?{directory:actual.managedCodex.directory,digest:actual.managedCodex.manifest.digest}:null,
 sourcePlanCheck:validateCurrentPlan(root,contracts.plan,contracts.coverage),
 capacity:{actualBytes:stat.blocks*stat.bsize,freeBytes:stat.bavail*stat.bsize},
 counterexamples:{engineering128MiBExport:export128,wholeRunFullDomainPerReceipt:wholeRun},
 limitations:['Not an independent review.','No current phase response or server tier is inferred from mutable session absence.','No product or native regression executed.']},null,2));
