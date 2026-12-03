// The worker supplies its already-authenticated owner and repository. This
// preserves a committed central outcome; it grants no retirement authority.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
export async function verifyTerminalPreservation(repository,binding,preservation){
 assert.equal(repository.state.stateId,binding.stateId,'terminal state mismatch');
 const record=preservation.readTerminal();
 assert.equal(record.purpose,'COMMITTED_CENTRAL_OUTCOME_NOT_RELEASE');
 assert.deepEqual(record.binding,binding);
 const task=await repository.readTask(binding.taskId);
 assert(task&&!task.activeExecution&&!task.drainingExecution,'terminal execution unresolved');
 assert.equal(task.taskId,binding.taskId);assert.equal(task.generation,binding.generation+1);
 assert(['completed','failed'].includes(task.status));assert.equal(task.status,record.status);
 assert.equal(task.generation,record.generation);assert.equal(task.runIds.at(-1),binding.runSlug);
 assert.equal(record.runSlug,binding.runSlug);assert.equal(hash(task),record.centralRecordSha256,'preserved central outcome changed');
 assert.equal(task.failure?hash(task.failure):null,record.failureSha256);
 return record;
}
export function createTerminalCopy({binding,publish,preservation}){
 let blocked=false,attempted=false;
 return {
  assertSuccessorAllowed(){assert(!blocked,'terminal preservation failed; successor refused');},
  verify:repository=>verifyTerminalPreservation(repository,binding,preservation),
  async commit(repository,input){
   assert.equal(repository.state.stateId,binding.stateId,'terminal state mismatch');
   for(const key of ['taskId','generation','executionId'])assert.equal(input[key],binding[key],'terminal '+key+' mismatch');
   assert(!attempted,'terminal preservation already attempted');attempted=true;
   // Mark unresolved before invoking the real CAS. Exceptions or partial writes
   // cannot authorize a successor merely because the caller catches an error.
   blocked=true;
   preservation.beginTerminal();
   const terminal=await repository.terminal(input);
   assert.equal(terminal.taskId,binding.taskId);
   assert.equal(terminal.generation,binding.generation+1,'terminal generation changed');
   assert(['completed','failed'].includes(terminal.status),'terminal outcome unresolved');
   assert(!terminal.activeExecution&&!terminal.drainingExecution,'terminal execution still active');
   assert.equal(terminal.runIds.at(-1),binding.runSlug,'terminal run mismatch');
   assert.deepEqual(await repository.readTask(binding.taskId),terminal,'central outcome changed before preservation');
   const record={schemaVersion:1,purpose:'COMMITTED_CENTRAL_OUTCOME_NOT_RELEASE',binding,
    status:terminal.status,generation:terminal.generation,runSlug:binding.runSlug,
    centralRecordSha256:hash(terminal),failureSha256:terminal.failure?hash(terminal.failure):null};
   // No task text, owner token, failure text or raw provider session is exported.
   publish(record);
   preservation.finishTerminal(record);
   assert.deepEqual(await repository.readTask(binding.taskId),terminal,'central outcome changed during preservation');
   await verifyTerminalPreservation(repository,binding,preservation);
   blocked=false;
   return terminal;
  },
 };
}
