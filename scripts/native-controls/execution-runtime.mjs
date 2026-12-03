// Installed into the candidate; called only by the real central worker after
// adoption and native exclusion. No owner token or credentials are serialized.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join, dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {describeRuntime} from './describe-runtime.mjs';
import {encodeRuntimeRecord} from './runtime-record.mjs';
export {describeRuntime} from './describe-runtime.mjs';
import {getSelfProcessIdentity} from '../../infra/task/process.js';
import {bindPhaseExecution} from './native-phase-evidence.mjs';
import {bindOccurrenceQuota,quotaOwnerRuntimeRecord} from './occurrence-quota.mjs';
export function recordExecutionRuntime(repository,task,executionCwd) {
  const packageRoot=resolve(dirname(fileURLToPath(import.meta.url)),'../../..');
  assert.equal(fs.realpathSync(join(executionCwd,'node_modules/takt')),fs.realpathSync(packageRoot),'Executing and imported TAKT differ');
  assert.equal(fs.realpathSync(join(process.env.HOME,'.takt')),fs.realpathSync(repository.globalConfigDirectory),'HOME registry differs');
  const identity=getSelfProcessIdentity();assert(identity,'Unknown worker process identity');
  const value={schemaVersion:1,purpose:'CENTRAL_EXECUTION_RUNTIME',stateId:repository.state.stateId,
    taskId:task.taskId,generation:task.generation,executionId:task.activeExecution.executionId,runId:task.activeExecution.runId,
    project:fs.realpathSync(executionCwd),global:fs.realpathSync(repository.globalConfigDirectory),pid:process.pid,processIdentity:identity,
    runtime:describeRuntime(packageRoot)};
  bindOccurrenceQuota(repository,task,executionCwd,value.runtime);
  const path=join(repository.paths.eventsDirectory,`runtime-${task.activeExecution.executionId}.json`);
  const raw=JSON.stringify(encodeRuntimeRecord(value))+'\n';
  if(!quotaOwnerRuntimeRecord(path,raw)){
   const fd=fs.openSync(path,'wx',0o600);try{fs.writeFileSync(fd,raw);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
   const dir=fs.openSync(dirname(path),'r');try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
  }
  bindPhaseExecution(repository,task);
}
