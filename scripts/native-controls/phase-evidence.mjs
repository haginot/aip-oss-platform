// Installed only in the independently bound candidate runtime. Called with
// actual provider responses by the engine, never by a model-supplied ID.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {resolveRunPaths} from '../../core/execution/locations.js';
import {quotaOwnerRecord} from './occurrence-quota.mjs';
let execution;
const hash=b=>createHash('sha256').update(b).digest('hex');
export function bindPhaseExecution(repository,task){
 assert(!execution,'phase evidence already bound');
 execution={repository,task,run:resolveRunPaths(repository.paths,task.activeExecution.runId)};
}
export function recordPhaseResponse(step,iteration,phase,sequence,sessionKey,response,resumedFrom,content=response.content){
 if(!execution)return; // Non-central execution cannot establish fresh authority.
 const {repository,task,run}=execution;
 const logs=fs.readdirSync(run.logsAbs).filter(p=>p.endsWith('.jsonl')&&!/-(prompts|provider-events|usage-events(?:\.phase)?|otel-session-shadow)\.jsonl$/.test(p));assert.equal(logs.length,1);
 const rows=fs.readFileSync(join(run.logsAbs,logs[0]),'utf8').trim().split('\n').map(JSON.parse);
 const start=rows.filter(r=>r.type==='step_start').at(-1);
 assert.equal(start.step,step.name);assert.equal(start.iteration,iteration);
 const value={schemaVersion:1,purpose:'ENGINE_PHASE_RESPONSE',stateId:repository.state.stateId,runSlug:task.activeExecution.runId,
  executionId:task.activeExecution.executionId,step:step.name,iteration,phase,sequence,stack:start.stack,workflow:start.workflow,
  sessionKey,providerSessionId:response.sessionId??null,resumedFrom:resumedFrom??null,status:response.status,
  contentSha256:hash(content),responseSha256:hash(response.content)};
 const name=hash(JSON.stringify([value.executionId,value.step,iteration,phase,sequence]));
 const path=join(repository.paths.eventsDirectory,`phase-${name}.json`),raw=JSON.stringify(value)+'\n';
 if(quotaOwnerRecord(path,raw))return;
 const fd=fs.openSync(path,'wx',0o600);
 try{fs.writeFileSync(fd,raw);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 const dir=fs.openSync(repository.paths.eventsDirectory,'r');try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
}
