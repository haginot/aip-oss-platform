// Storage protocol for suite-producing batch writers. Authentication belongs to
// verify.mjs; this module never grants a session or an approval.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {hash,confined} from './evidence.mjs';
import {encode,present} from './product-transaction.mjs';
import {readRetainedFile} from './retained-file.mjs';
export const executionBudgetPath='evidence/enterprise/execution-budget.json';
const bound=16*1024,tokens=new WeakMap();
const positive=n=>assert(Number.isSafeInteger(n)&&n>0,'positive safe execution budget required');
function validate(value){
 assert.equal(value.schemaVersion,1);assert.equal(value.purpose,'FRESH_BATCH_EXECUTION_BUDGET');
 for(const key of ['project','stateId','runSlug','workflowRef','bundleDigest'])assert(typeof value.binding[key]==='string'&&value.binding[key],'budget run binding');
 for(const key of ['gatesPerOccurrence','receiptsPerGate'])positive(value.limits[key]);
 positive(236*value.limits.gatesPerOccurrence*value.limits.receiptsPerGate);
 assert(Array.isArray(value.gates)&&value.gates.length<=236*value.limits.gatesPerOccurrence,'batch gate budget exhausted');
 const ids=new Set(),counts=new Map();
 for(const g of value.gates){
  assert.equal(g.step,'build-foundation');positive(g.iteration);assert(g.iteration<=236,'unreviewed occurrence');
  for(const key of ['id','providerSessionId','executionId'])assert(typeof g[key]==='string'&&g[key],'budget occurrence binding');
  assert(!ids.has(g.id),'duplicate gate claim');ids.add(g.id);
  const count=(counts.get(g.iteration)??0)+1;counts.set(g.iteration,count);
  assert(count<=value.limits.gatesPerOccurrence,'batch gate budget exhausted');
  assert(Array.isArray(g.receipts)&&g.receipts.length<=value.limits.receiptsPerGate,'batch receipt budget exhausted');
  for(const r of g.receipts){assert(typeof r.id==='string'&&r.id&&typeof r.batchId==='string'&&r.batchId,'receipt claim');assert(!ids.has(r.id),'duplicate receipt claim');ids.add(r.id);}
 }
 return value;
}
function read(root){
 const path=confined(root,executionBudgetPath),raw=present(path)?readRetainedFile(path,{maxBytes:bound,exact:false,label:'execution budget'}):null;
 // Product CAS writes keep before/after hashes. Refuse a deleted/rolled-back
 // projection or a crash between journal and projection; never reset to zero.
 const directory=confined(root,'evidence/enterprise/product-writes'),edges=new Map();
 if(present(directory))for(const name of fs.readdirSync(directory)){
  assert(/^[a-f0-9]{64}\.json$/.test(name),'unknown product write record');
  const b=readRetainedFile(confined(root,'evidence/enterprise/product-writes/'+name),{maxBytes:1024**2,exact:false,label:'budget journal'});
  assert.equal(hash(b),name.slice(0,-5),'product write record changed');const record=JSON.parse(b);
  if(record.path!==executionBudgetPath)continue;
  assert(record.before===null||/^[a-f0-9]{64}$/.test(record.before),'budget previous hash');assert.match(record.after,/^[a-f0-9]{64}$/);
  assert(!edges.has(record.before),'forked execution budget history');edges.set(record.before,record.after);
 }
 let head=null,visited=0,value=null;const seen=new Set();
 while(edges.has(head)){
  assert(!seen.has(head),'cyclic execution budget history');seen.add(head);head=edges.get(head);visited++;
  const bytes=readRetainedFile(confined(root,'evidence/enterprise/product-objects/'+head),{maxBytes:bound,exact:false,label:'execution claim'});
  assert.equal(hash(bytes),head,'execution claim changed');const event=JSON.parse(bytes);
  assert.equal(event.schemaVersion,1);assert.equal(event.purpose,'FRESH_BATCH_EXECUTION_CLAIM');
  if(!value)value={schemaVersion:1,purpose:'FRESH_BATCH_EXECUTION_BUDGET',binding:event.binding,limits:event.limits,gates:[]};
  assert.deepEqual(event.binding,value.binding,'claim run changed');assert.deepEqual(event.limits,value.limits,'claim limits changed');
  if(event.kind==='gate'){
   assert.deepEqual(event.gate.receipts,[],'new gate must be empty');value.gates.push(event.gate);
  }else{
   assert.equal(event.kind,'receipt');const gate=value.gates.find(g=>g.id===event.gateId);
   assert(gate,'receipt without gate');gate.receipts.push(event.receipt);
  }
 }
 assert.equal(visited,edges.size,'disconnected execution budget history');
 assert.equal(raw?hash(raw):null,head,'execution budget projection missing, changed or unresolved');
 if(!raw){
  const index=confined(root,'evidence/enterprise/runs/index.json');
  assert(present(index)&&JSON.parse(fs.readFileSync(index)).runs.length===0,'unbudgeted receipt history');
 }
 return {raw,value:value?validate(value):null};
}
export function inspectBatchBudget(root){return read(root).value;}
async function write(root,lease,before,value,claim){
 validate(value);
 // Each immutable product object contains one bounded claim, never a new copy
 // of all previous claims. The CAS journal supplies their exact hash chain.
 const raw=encode({schemaVersion:1,purpose:'FRESH_BATCH_EXECUTION_CLAIM',binding:value.binding,limits:value.limits,...claim});
 assert(raw.length<=bound,'execution budget storage bound');
 await lease.check();await lease.replace(executionBudgetPath,before,raw);
 assert.deepEqual(read(root).raw,raw,'execution budget changed after claim');
 return raw;
}
export async function reserveBatchGate(root,context,limits,lease){
 assert.equal(context.step,'build-foundation');assert.equal(context.sessionKey,'enterprise-builder');
 const binding=Object.fromEntries(['project','stateId','runSlug','workflowRef','bundleDigest'].map(k=>[k,context.identity[k]]));
 const {raw,value:prior}=read(root),value=prior??{schemaVersion:1,purpose:'FRESH_BATCH_EXECUTION_BUDGET',binding,limits:{...limits},gates:[]};
 assert.deepEqual(value.binding,binding,'execution budget run changed');assert.deepEqual(value.limits,limits,'execution budget limits changed');
 const gate={id:randomUUID(),iteration:context.iteration,step:context.step,providerSessionId:context.providerSessionId,executionId:context.execution?.executionId,receipts:[]};
 value.gates.push(gate);const written=await write(root,lease,raw,value,{kind:'gate',gate});
 const token=Object.freeze({});tokens.set(token,{root,lease,session:context.providerSessionId,gateId:gate.id,raw:written});return token;
}
export async function reserveBatchReceipt(token,root,session,lease,id,batchId){
 const state=tokens.get(token);assert(state&&state.root===root&&state.lease===lease&&state.session===session,'live batch budget capability required');
 const {raw,value}=read(root);assert.deepEqual(raw,state.raw,'execution budget changed during gate');
 const gate=value.gates.find(g=>g.id===state.gateId);assert(gate,'batch budget claim missing');
 const receipt={id,batchId};gate.receipts.push(receipt);
 state.raw=await write(root,lease,raw,value,{kind:'receipt',gateId:gate.id,receipt});
 return {gateId:gate.id,receiptNumber:gate.receipts.length,iteration:gate.iteration,executionId:gate.executionId};
}
