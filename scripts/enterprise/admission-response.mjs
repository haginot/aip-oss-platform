import assert from 'node:assert/strict';
import fs from 'node:fs';
import {hash} from './evidence.mjs';
import {launchRegistration} from './launch-reconcile.mjs';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export function validateAdmissionResponse(root,intentRaw,response){
 const intent=JSON.parse(intentRaw);
 assert.equal(response.schemaVersion,1);assert.equal(response.purpose,'FRESH_ADMISSION_NOT_ACCEPTANCE');
 assert.equal(response.nonce,intent.nonce);assert.equal(response.project,root);
 assert.equal(response.admissionId,hash(JSON.stringify(intent)),'admission response changed');
 assert.deepEqual(Object.keys(response.reserved).sort(),['executionId','runId','stateId','taskId']);
 for(const key of ['executionId','stateId','taskId'])assert.match(response.reserved[key],uuid);
 assert.match(response.reserved.runId,/^\d{14}-[a-f0-9]{8}$/);
 assert(['LAUNCHED_NOT_ACCEPTED','SPAWN_OUTCOME_UNKNOWN_RECONCILE','ADMISSION_PENDING_SAME_INTENT'].includes(response.status));
 if(response.status==='LAUNCHED_NOT_ACCEPTED'){
  const r=launchRegistration(intentRaw,response.registered);assert.equal(r.project.stateId,response.reserved.stateId);
  const s=fs.statSync(root);assert.deepEqual(r.project.fingerprint,{dev:s.dev,ino:s.ino});
  const a=response.acknowledgement;assert(a&&Number.isSafeInteger(a.pid)&&a.pid>1&&a.disposition==='started'&&a.mode==='run','invalid fresh admission acknowledgement');
 }else{
  assert.equal(response.resubmitAllowed,false);assert(!response.registered&&!response.acknowledgement,'incomplete admission cannot claim worker acknowledgement');
 }
 assert(!JSON.stringify(response).includes('ownerToken'),'server exposed owner capability');
 return response;
}
