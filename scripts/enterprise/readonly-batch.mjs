import assert from 'node:assert/strict';
export function readonlyBatch(plan,progress,args){
 assert.equal(args[0],'batch','readonly fresh validation requires batch mode');
 const rest=args.slice(1);
 assert.equal(rest.filter(s=>s==='--validate-only').length,1,'readonly validation flag required once');
 assert(rest.every((v,i)=>v==='--validate-only'||v==='--batch'||(rest[i-1]==='--batch'&&/^B\d{2}[A-Z]?$/.test(v))),'unknown argument');
 assert(rest.filter(s=>s==='--batch').length<=1,'duplicate batch selector');
 const index=rest.indexOf('--batch');
 if(index>=0)assert(/^B\d{2}[A-Z]?$/.test(rest[index+1]??''),'batch selector missing');
 const batch=plan.batches.find(b=>b.id===progress.activeBatchId);
 assert(batch,'readonly validation needs selected batch');
 if(index>=0)assert.equal(rest[index+1],batch.id,'active batch swap');
 return batch;
}
