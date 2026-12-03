import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {hash} from '../../scripts/enterprise/evidence.mjs';
import {launchIntent} from '../../scripts/enterprise/launch-reconcile.mjs';
import {validateAdmissionResponse} from '../../scripts/enterprise/admission-response.mjs';
test('atomic admission result binds exact request, registration, worker and uncertainty',t=>{
 const root=fs.mkdtempSync(join(tmpdir(),'admission-response-'));t.after(()=>fs.rmSync(root,{recursive:true}));
 const intent=launchIntent(root,'a'.repeat(64),'http://127.0.0.1:8080'),raw=Buffer.from(JSON.stringify(intent));
 const s=fs.statSync(root),stateId=randomUUID(),r={schemaVersion:1,purpose:'FRESH_ADMISSION_NOT_ACCEPTANCE',nonce:intent.nonce,project:root,admissionId:hash(JSON.stringify(intent)),
  reserved:{stateId,taskId:randomUUID(),executionId:randomUUID(),runId:'20261113121212-aabbccdd'},status:'LAUNCHED_NOT_ACCEPTED',
  registered:{id:hash(root),locationId:hash(root),stateId,projectDirectory:root,canonicalDirectory:root,available:true,fingerprint:{dev:s.dev,ino:s.ino}},
  acknowledgement:{pid:1234,disposition:'started',mode:'run'}};
 assert.deepEqual(validateAdmissionResponse(root,raw,r),r);
 for(const mutation of [x=>x.admissionId='b'.repeat(64),x=>x.reserved.stateId=randomUUID(),x=>x.acknowledgement.disposition='reused',x=>x.registered.fingerprint.ino++,x=>x.status='COMPLETE',x=>x.ownerToken='secret']){
  const bad=structuredClone(r);mutation(bad);assert.throws(()=>validateAdmissionResponse(root,raw,bad));
 }
 const uncertain=structuredClone(r);delete uncertain.registered;delete uncertain.acknowledgement;uncertain.status='SPAWN_OUTCOME_UNKNOWN_RECONCILE';uncertain.resubmitAllowed=false;
 assert.deepEqual(validateAdmissionResponse(root,raw,uncertain),uncertain);
 uncertain.resubmitAllowed=true;assert.throws(()=>validateAdmissionResponse(root,raw,uncertain));
});
