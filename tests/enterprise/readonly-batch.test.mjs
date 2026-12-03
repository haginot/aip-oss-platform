import test from 'node:test';
import assert from 'node:assert/strict';
import {readonlyBatch} from '../../scripts/enterprise/readonly-batch.mjs';
test('readonly fresh gate accepts only its selected batch and complete known arguments',()=>{
 const plan={batches:[{id:'B00'},{id:'B05A'}]},progress={activeBatchId:'B05A'};
 for(const args of [['batch','--validate-only'],['batch','--batch','B05A','--validate-only']])assert.equal(readonlyBatch(plan,progress,args),plan.batches[1]);
 for(const args of [['all','--validate-only'],['batch','--validate-only','--unknown'],['batch','--validate-only','--batch'],
  ['batch','--batch','B00','--validate-only'],['batch','--validate-only','--validate-only'],['batch','--batch','B05A','--batch','B05A','--validate-only']])
  assert.throws(()=>readonlyBatch(plan,progress,args));
 assert.throws(()=>readonlyBatch(plan,{},['batch','--validate-only']),/selected batch/);
});
