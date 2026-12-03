// Read-only counterpart to the real worker's quota binding. No caller-supplied
// context, profile boolean or session can grant a quota lease here.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {hash} from './evidence.mjs';
import {readRetainedFile} from './retained-file.mjs';
import {inspectHardDomain} from '../native-controls/hard-quota.mjs';
import {quotaHeadPath,verifyQuotaCapacity,readAnchoredQuotaAt} from '../native-controls/quota-head.mjs';
import {readSourceStorage} from '../native-controls/source-storage.mjs';
import {assertSealedQuotaObjects} from '../native-controls/quota-object.mjs';
export function validateWorkerQuota(root,global,paths,task,runtime){
 const execution=task.activeExecution,base=join(global,'enterprise-quotas',hash(root));
 const raw=readRetainedFile(join(paths.eventsDirectory,'quota-'+execution.executionId+'.json'),{maxBytes:64*1024,exact:false});
 const proof=JSON.parse(raw),profileRaw=readRetainedFile(join(base,'profile.json'),{maxBytes:64*1024,exact:false}),profile=JSON.parse(profileRaw);
 const binding={stateId:runtime.stateId,taskId:task.taskId,generation:task.generation,executionId:execution.executionId,runSlug:execution.runId,
  profileSha256:hash(profileRaw),sourceSha256:hash(readSourceStorage(join(root,'evidence/fresh-release/source.json'))),runtimeSha256:hash(JSON.stringify(runtime.runtime))};
 assert.equal(proof.schemaVersion,1);assert.equal(proof.purpose,'ENGINE_HARD_QUOTA_BINDING');
 for(const [key,value] of Object.entries(binding))assert.equal(proof[key],value,'worker quota '+key);
 assert.deepEqual(proof.domains,profile.domains,'worker quota domains changed');
 for(const domain of Object.values(proof.domains))inspectHardDomain(domain);
 assert.equal(profile.schemaVersion,2,'external quota authority required');
 verifyQuotaCapacity(profile.capacity,profile.domains);
 const genesis={purpose:'EXTERNAL_QUOTA_GENESIS',project:root,profileSha256:hash(profileRaw),capacity:profile.capacity};
 const journal=readAnchoredQuotaAt(quotaHeadPath(root,profile.capacity),genesis,join(base,'claims'),join(base,'head'),binding);
 assertSealedQuotaObjects(journal);
 return {binding,domains:proof.domains,journal};
}
