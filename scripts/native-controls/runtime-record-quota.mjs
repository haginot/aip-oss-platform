// Full executable manifests use the reviewed source/runtime lifetime allowance.
// Only the worker's exact bound runtime record is admitted, never arbitrary logs.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {decodeRuntimeRecord} from './runtime-record.mjs';
import {createQuotaObjectStore} from './quota-object.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
export function validateQuotaRuntimeRecord(raw,binding){
 assert(Buffer.isBuffer(raw)&&raw.length<=16*1024**2,'runtime quota record size');
 const stored=JSON.parse(raw);assert.equal(stored.schemaVersion,2,'runtime quota storage version');
 const record=decodeRuntimeRecord(stored);
 for(const key of ['stateId','taskId','generation','executionId'])assert.equal(record[key],binding[key],'runtime quota '+key);
 assert.equal(record.runId,binding.runSlug,'runtime quota run');
 assert.match(binding.runtimeSha256,/^[a-f0-9]{64}$/,'runtime quota binding');
 assert.equal(hash(JSON.stringify(record.runtime)),binding.runtimeSha256,'runtime quota executing manifest');
 return record;
}
export function createRuntimeRecordStore({binding,directory,project,globalDirectory,read,reserve}){
 const path=join(directory,'runtime-'+binding.executionId+'.json');
 const store=createQuotaObjectStore({read,reserve,authorize:target=>{
  assert.equal(target,path,'runtime quota target');
  return {class:'source',scope:'runtime',iteration:1};
 }});
 return {read:store.read,publish(target,raw){
  const record=validateQuotaRuntimeRecord(raw,binding);
  assert.equal(record.project,project,'runtime quota project');assert.equal(record.global,globalDirectory,'runtime quota registry');
  return store.publish(target,raw);
 }};
}
