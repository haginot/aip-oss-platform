// Public entry has no root/context/session override. The source entrypoint fixes
// the checkout; actual central authority is reread before every publication.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {resolve,join} from 'node:path';
import {initializationBytes,inspectInitialization,initializeStore} from './initialization-store.mjs';
import {hash,confined} from './evidence.mjs';
import {freshContext,architectureAuthority} from './fresh-authority.mjs';
import {admitLiveCapacity} from './retention.mjs';
import {readCommit} from './product-transaction.mjs';
import {currentContractDigest} from './fresh-plan.mjs';
const root=resolve(import.meta.dirname,'../..');
const commitPath='evidence/enterprise/fresh-commit.json';
const read=p=>JSON.parse(fs.readFileSync(confined(root,p)));
async function preflight(){
 const context=await freshContext(root);
 assert.equal(context.step,'build-foundation','initializer requires build-foundation');
 assert.equal(context.sessionKey,'enterprise-builder');assert.equal(context.stepDefinition.edit,true);
 assert.equal(context.start.provider,'codex');assert.equal(context.start.model,'gpt-6-astra');assert.equal(context.start.providerOptions?.codex?.reasoningEffort,'high');
 const architecture=await architectureAuthority(root,context);
 const launch=read('work/enterprise/fresh/launch.json');
 for(const [name,path] of Object.entries({executionEnvelopeSha256:'work/enterprise/fresh/execution-envelope.json',capacityPlanSha256:'work/enterprise/fresh/capacity.json',providerConfigDigest:'work/enterprise/fresh/provider.json'}))
  assert.equal(architecture.att[name],hash(fs.readFileSync(confined(root,path))),`architecture ${name}`);
 assert.equal(architecture.att.upstreamManifestSha256,read('config/native-upstream.json').manifestDigest);
 assert.equal(architecture.att.contractDigest,currentContractDigest(root));
 // A launch must carry independently checked control approval for this candidate.
 // Inspection of that actual review is a separate authority path, never a boolean.
 const {validateLaunchReview}=await import('./fresh-bootstrap.mjs');
 await validateLaunchReview(root,launch);
 const capacity=read('work/enterprise/fresh/capacity.json');
 admitLiveCapacity(root,capacity);
 assert(context.iteration<context.plan.budget.proposedMaxSteps-context.plan.budget.handoffReserve,'step budget exhausted');
 return {context,architecture,launch,capacity};
}
export function validateFreshOrigin(checkout,progress){
 assert.equal(progress.schemaVersion,2);assert.equal(progress.entryMode,'fresh-project');
 const {commit,sha256}=readCommit(checkout,commitPath);assert.equal(progress.initializationCommitSha256,sha256,'fresh origin hash');
 assert.deepEqual(progress.runBinding,commit.runBinding,'fresh origin run binding');
 assert.equal(commit.initialBatchId,'B00');
 const initial=JSON.parse(fs.readFileSync(confined(checkout,commit.components.find(e=>e.role==='progress').path)));
 assert.deepEqual(initial.issues,{});assert.deepEqual(initial.approvals,{});
 if(progress.activeBatchId==='B00'){
  assert.equal(progress.entrySelection,initial.entrySelection,'B00 original selection required');
  assert.equal(progress.entrySelectionHash,initial.entrySelectionHash,'B00 original selection hash');
 }
 return commit;
}
function expectedStore(prepared){
 const {context,architecture}=prepared;
 const binding={stateId:context.registration.stateId,runSlug:context.identity.runSlug,inputsDigest:context.currentInputs.digest,architectureSha256:architecture.reportSha256};
 return initializationBytes({binding,runBinding:context.identity,inputs:context.currentInputs,architecture,planText:fs.readFileSync(join(root,'work/enterprise/plan.json'),'utf8')});
}
export async function inspectFreshProject(){
 assert.equal(arguments.length,0,'initializer overrides forbidden');
 const prepared=await preflight(),expected=expectedStore(prepared);
 return {status:inspectInitialization(root,expected),run:prepared.context.identity,architecture:prepared.architecture.reportSha256};
}
export async function initializeFreshProject(){
 assert.equal(arguments.length,0,'initializer overrides forbidden');
 const prepared=await preflight(),expected=expectedStore(prepared);
 const recheck=async()=>{
  const next=await preflight();
  assert.deepEqual(expectedStore(next),expected,'concurrent source or authority change');
 };
 return {...await initializeStore(root,expected,recheck),runSlug:prepared.context.identity.runSlug};
}
