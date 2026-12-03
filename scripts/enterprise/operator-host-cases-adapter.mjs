// Later external launchers import this entry directly and inject authenticated
// host services. Historical bootstraps are neither imported nor modified.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {runOperatorHostCases} from './operator-host-cases.mjs';
import {boundedJSON,sha256} from './operator-calibration.mjs';
export async function runOperatorHostCasesAdapter(options,services,finalRecords){
 assert.equal(typeof finalRecords,'function','final terminal/result/manifest producer required');
 const result=await runOperatorHostCases(options,services);
 // Return bytes to the callback's caller; never grant it unbounded write access.
 // Any callback, copy or final-write failure leaves source ownership untouched.
 const remaining=result.deadlineAt-Date.now();assert(remaining>0,'operator finalization deadline');
 let timer,records;
 try{records=await Promise.race([Promise.resolve().then(()=>finalRecords(result.outcome,{allocation:result.allocation.measure()})),
  new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('operator finalization deadline')),remaining);})]);}
 finally{clearTimeout(timer);}
 const expected=options.exportContract.callerFiles;
 assert(Array.isArray(records));
 assert.deepEqual(records.map(e=>e.path).sort(),expected.map(e=>e.path).sort(),'complete exact caller final write set');
 for(const e of records){const spec=expected.find(x=>x.path===e.path);const raw=Buffer.isBuffer(e.raw)?e.raw:boundedJSON(e.value,spec.maxBytes,e.path);result.allocation.write(e.path,raw);}
 result.recheck();
 const publication=result.allocation.finalize();
 for(const e of result.outcome.evidence){const raw=fs.readFileSync(join(options.here,'host-qualification',e.path));assert.equal(raw.length,e.bytes);assert.equal(sha256(raw),e.sha256,'final publication changed');}
 result.allocation.measure(false);
 result.verifySource();
 assert(Date.now()<result.deadlineAt,'operator finalization deadline');
 return {...result.outcome,publication,sourcePreserved:true,cleanupAuthorized:false};
}
