// Storage only. The public gate authenticates both engine response phases before
// entering here. Neither a caller nonce nor a provider session creates a slot.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {hash,confined} from './evidence.mjs';
import {encode,present} from './product-transaction.mjs';
import {readRetainedFile} from './retained-file.mjs';
import {inspectBatchBudget,reserveBatchGate} from './execution-budget.mjs';

export function gateOccurrence(context){
 const e=context.execution;
 assert(e&&e.taskId&&e.executionId&&Number.isSafeInteger(e.generation),'engine occurrence required');
 assert(context.start?.stack?.length,'engine stack required');
 assert.equal(context.step,'build-foundation');
 return {stateId:context.identity.stateId,taskId:e.taskId,generation:e.generation,executionId:e.executionId,
  runSlug:context.identity.runSlug,stack:context.start.stack,step:context.step,iteration:context.iteration};
}
const location=o=>'evidence/enterprise/gate-results/'+hash(encode(o))+'.json';
function read(root,occurrence){
 const path=location(occurrence),absolute=confined(root,path);
 const raw=present(absolute)?readRetainedFile(absolute,{maxBytes:1024**2,exact:false,label:'gate result'}):null;
 // Check the complete immutable CAS history as well as its projection. A
 // partially published result cannot be mistaken for an unused producer slot.
 const directory=confined(root,'evidence/enterprise/product-writes'),edges=new Map();
 if(present(directory))for(const name of fs.readdirSync(directory)){
  assert(/^[a-f0-9]{64}\.json$/.test(name),'unknown product write record');
  const bytes=readRetainedFile(confined(root,'evidence/enterprise/product-writes/'+name),{maxBytes:1024**2,exact:false});
  assert.equal(hash(bytes),name.slice(0,-5),'product write record changed');
  const r=JSON.parse(bytes);if(r.path!==path)continue;
  assert(!edges.has(r.before),'forked gate result');edges.set(r.before,r.after);
 }
 let head=null,count=0;const seen=new Set();
 while(edges.has(head)){
  assert(!seen.has(head),'cyclic gate result');seen.add(head);head=edges.get(head);count++;
  const bytes=readRetainedFile(confined(root,'evidence/enterprise/product-objects/'+head),{maxBytes:1024**2,exact:false});
  assert.equal(hash(bytes),head,'gate result object changed');
 }
 assert.equal(count,edges.size,'disconnected gate result');
 assert.equal(raw?hash(raw):null,head,'gate result publication unresolved or rolled back');
 const value=raw?JSON.parse(raw):null;
 if(value){assert.equal(value.schemaVersion,1);assert.equal(value.purpose,'ONE_PRODUCING_GATE');assert.deepEqual(value.occurrence,occurrence);}
 return {path,raw,value};
}
export async function readGateResult(root,context,request,validate){
 const occurrence=gateOccurrence(context),{value}=read(root,occurrence);
 if(!value){
  // A deleted result plus its journal is still not a free allowance. Entire
  // owner-ledger rollback is additionally checked at capacity admission.
  const prior=inspectBatchBudget(root)?.gates.find(g=>g.iteration===context.iteration);
  assert(!prior,'gate claim exists without result; repair occurrence required');return null;
 }
 assert.equal(value.session,context.providerSessionId,'gate session changed');
 assert([value.requestSha256,value.terminalRequestSha256].includes(hash(encode(request))),'gate inputs or command changed; repair occurrence required');
 assert.equal(value.status,'SEALED',value.status==='RUNNING'?'gate BUSY or UNKNOWN; repair occurrence required':'failed gate; repair occurrence required');
 assert.equal(value.resultSha256,hash(encode(value.result)),'gate result changed');
 await validate(value.result,value.evidence);
 return {result:value.result};
}
export async function produceGateResult(root,context,request,limits,lease,execute,seal){
 const occurrence=gateOccurrence(context),prior=read(root,occurrence);assert(!prior.value,'gate slot already claimed');
 assert.equal(limits.gatesPerOccurrence,1,'one producing gate per occurrence required');
 // Claim the slot first. Any crash before the budget claim leaves RUNNING,
 // which is deliberately not replayable even after positive process cleanup.
 const value={schemaVersion:1,purpose:'ONE_PRODUCING_GATE',occurrence,session:context.providerSessionId,
  requestSha256:hash(encode(request)),status:'RUNNING'};
 let raw=encode(value);await lease.replace(prior.path,null,raw);
 try{
  const token=await reserveBatchGate(root,context,limits,lease);
  const result=await execute(token),sealed=await seal(result);
  Object.assign(value,{status:'SEALED',result,resultSha256:hash(encode(result)),evidence:sealed.evidence,
   terminalRequestSha256:hash(encode(sealed.request))});
  const next=encode(value);assert(next.length<=1024**2,'gate terminal bound');
  await lease.replace(prior.path,raw,next);raw=next;return result;
 }catch(error){
  const failed=encode({...value,status:'FAILED',error:String(error.message).slice(0,8192)});
  try{await lease.replace(prior.path,raw,failed);}catch(recordError){throw new AggregateError([error,recordError],'gate failure publication fenced: '+error.message);}
  throw error;
 }
}
