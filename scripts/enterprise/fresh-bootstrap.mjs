// Engineering-to-regular transition. prepare never registers/initializes progress;
// launch uses official HTTP only after exact independent implementation review.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {resolve,join,dirname,relative} from 'node:path';
import {pathToFileURL} from 'node:url';
import {hash,snapshot,confined} from './evidence.mjs';
import {currentContext} from './context.mjs';
import {completedOccurrence,actualSession} from './fresh-authority.mjs';
import {validateReadonlyDefinition} from './approval.mjs';
import {currentContracts,validateCurrentPlan} from './fresh-plan.mjs';
import {verifyFreshRuntime} from '../native-controls/fresh-runtime.mjs';
import {assertCapacity,capacityPolicy,measureDomains,admitLiveCapacity,admitPreparationCapacity} from './retention.mjs';
import {present,publishExclusive,encode} from './product-transaction.mjs';
import {sourceManifestPath,releaseSource,verifyReleaseSource,preparedFiles,preparationRecipe} from './release-source.mjs';
import {localUiOrigin,launchIntent,launchRegistration,launchRegistrationPath,readLaunchRegistration,matchLaunchObservation,reconcileFreshLaunch} from './launch-reconcile.mjs';
import {readLaunchResponse} from './launch-response.mjs';
import {validateAdmissionResponse} from './admission-response.mjs';
import {preparationStore} from './preparation-store.mjs';
import {runSuiteProcess} from './suite-process.mjs';
import {verifyPreparedProjection} from './prepared-projection.mjs';
import {verifyPreparedDependencies,verifyDependencyTargets} from './prepared-dependencies.mjs';
import {preparationEnvironment} from './bootstrap-executables.mjs';
import {readOperatorAuthority} from './operator-authority.mjs';
import {verifyRelocatedRuntime} from './runtime-relocation.mjs';
import {readPreparationAuthority} from './bootstrap-inputs.mjs';
import {capacityPolicyVersion} from './capacity-policy.mjs';
import {assertNoFreshHistory} from './fresh-history.mjs';
import {readSourceStorage,encodeSourceStorage} from '../native-controls/source-storage.mjs';
const source=resolve(import.meta.dirname,'../..');
export async function validateLegacyLaunchReview(root,launch){
 assert.equal(launch.schemaVersion,2);assert.equal(launch.purpose,'FRESH_REGULAR_ENTERPRISE_LAUNCH');
 const r=launch.review;assert(r,'independent implementation review required');
 const context=await currentContext(r.project,{requireSession:false,historicalRunSlug:r.runSlug});
 assert.equal(context.identity.workflow,'fresh-enterprise-entry-repair','wrong launch review workflow');
 const definition=context.steps.find(s=>s.name==='review-entry');validateReadonlyDefinition(definition,'implementation reviewer');
 const o=completedOccurrence(context,'review-entry',r.iteration,'fresh-launch-attestation');
 const att=o.att;assert.equal(att.schemaVersion,2);assert.equal(att.purpose,'FRESH_ENTRY_IMPLEMENTATION_REVIEW');assert.equal(att.verdict,'APPROVE');assert.deepEqual(att.unresolvedFindings,[]);
 assert.equal(o.start.provider,'codex');assert.equal(o.start.model,'gpt-6-astra');assert.equal(o.start.providerOptions?.codex?.reasoningEffort,'high');
 const session=actualSession(context,o.start,definition);assert.equal(att.providerSessionId,session);
 const builder=context.records.filter(x=>x.type==='step_start'&&x.step==='implement-entry'&&x.iteration<r.iteration).at(-1);assert(builder);
 assert.notEqual(session,actualSession(context,builder,context.steps.find(s=>s.name==='implement-entry')));
 assert.equal(att.runSlug,context.identity.runSlug);assert.equal(att.bundleDigest,context.identity.bundleDigest);
 const manifestRaw=fs.readFileSync(confined(root,sourceManifestPath)),manifest=JSON.parse(manifestRaw);
 assert.equal(manifest.schemaVersion,1);assert.equal(manifest.purpose,'FRESH_ENTRY_RELEASE_SOURCE');
 assert.equal(att.releaseSourceManifestSha256,hash(manifestRaw),'reviewed release source differs');
 assert.equal(att.runtimeManifestSha256,manifest.runtimeManifestSha256);
 assert.equal(att.upstreamManifestSha256,manifest.upstreamManifestSha256);
 assert.equal(att.preparationRecipeSha256,manifest.preparationRecipeSha256);
 assert.equal(manifest.runtimePackageSha256,verifyFreshRuntime(launch.runtime).digest,'reviewed runtime differs');
 for(const [key,value] of Object.entries({stateId:context.identity.stateId,project:context.identity.project,workflowRef:context.identity.workflowRef,
  step:'review-entry',iteration:r.iteration,sessionKey:definition.sessionKey}))assert.deepEqual(att[key],value,'implementation review '+key);
 assert.deepEqual(att.stack,o.start.stack,'implementation review stack');
 const report=confined(context.identity.runRoot,relative(context.identity.runRoot,context.identity.reportDirectory)+'/'+definition.outputContracts[0].name),raw=fs.readFileSync(report);
 assert.equal(hash(raw),r.reportSha256);assert(raw.toString()===o.raw||raw.toString()===o.raw+'\n');
 assert(!context.records.slice(o.end).some(x=>x.type==='step_start'&&['implement-entry','review-entry'].includes(x.step)),'launch review superseded');
 // Actual native checks, not a inherited approval boolean or a skip count.
 assert.equal(att.nativeChecks.failed,0);assert.equal(att.nativeChecks.skipped,0);assert(att.nativeChecks.aggregateEnospc&&att.nativeChecks.crashCleanup&&att.nativeChecks.readonlyProvider);
 return att;
}
// Schema 2 is historical only. A current approval comes from the fixed operator
// readback namespace and exact archived engine records, never the launch JSON.
export async function validateLaunchReview(root,launch){
 assert.equal(launch.schemaVersion,3,'current launch requires prospective schema 3; legacy review is not current authority');
 assert.equal(launch.purpose,'FRESH_REGULAR_ENTERPRISE_LAUNCH');
 assert.match(launch.sourceManifestSha256??'',/^[a-f0-9]{64}$/,'reviewed source digest required');
 const sourceRaw=readSourceStorage(confined(root,sourceManifestPath));assert.equal(hash(sourceRaw),launch.sourceManifestSha256,'launch source manifest changed');
 const authority=readOperatorAuthority(launch.sourceManifestSha256);
 assert.deepEqual(authority.source.manifestRaw,sourceRaw,'source differs from independent readback');
 verifyRelocatedRuntime(launch.runtime,authority.source.manifest);
 assert.equal(authority.source.manifest.upstreamManifestSha256,authority.review.att.upstreamManifestSha256);
 const att=authority.review.att;
 assert.deepEqual(launch.review,{project:att.project,runSlug:att.runSlug,iteration:att.iteration,reportSha256:authority.review.reportSha256},'launch review identity');
 return att;
}
export function inspectBootstrap(){
 const contracts=currentContracts(source),check=validateCurrentPlan(source,contracts.plan,contracts.coverage);
 const stat=fs.statfsSync(source);
 return {status:'BLOCKED_NOT_IMPLEMENTED',check,designManifestSha256:hash(fs.readFileSync(join(source,'work/enterprise/fresh-entry-design/v8/review-inventory.json'))),
  releaseSourceManifestSha256:present(join(source,sourceManifestPath))?hash(readSourceStorage(join(source,sourceManifestPath))):null,
  availableBytes:stat.bavail*stat.bsize,domainCapacity:stat.blocks*stat.bsize,capacityPolicy,currentEngineeringPolicy:capacityPolicyVersion(2),
  prerequisites:['independent review-entry for exact source and next candidate','verified quiescent historical archival and physical forecast',
   'independent operator readback of portable terminal authority and current schema-3 qualification',
   'owned next regular hard-cap domain and stage-aware reservation transition',
   'passing engineering B00 calibration plus enforceable whole-run receipt limits and remaining-step forecast',
   'current exact native qualification with separately preserved original outcomes and eligible host complements',
   'separate regular design-architecture and review-architecture; engineering review grants no enterprise approval']};
}
export async function prepareBootstrap(destination,runtime,sourceManifestSha256){
 assert(arguments.length===2||arguments.length===3,'preparation context overrides forbidden');
 // Preserve the existing two-argument command as a local digest selector. The
 // detached path passes the explicit reviewed digest; neither path trusts a
 // local review.json or reads source payloads from the former project.
 sourceManifestSha256??=hash(readSourceStorage(join(source,sourceManifestPath)));
 destination=resolve(destination);runtime=fs.realpathSync(runtime);
 const parent=fs.realpathSync(dirname(destination));assert.equal(parent,dirname(destination),'destination symlink');
 const {authority,sourceRaw,manifest,launch,files,links}=readPreparationAuthority(runtime,sourceManifestSha256);
 const capacityDescriptor=JSON.parse(files.get('work/enterprise/fresh/capacity.json'));
 admitPreparationCapacity(parent,capacityDescriptor,files,authority.exportRoot);
 const capacity=fs.statfsSync(parent);assert(capacity.blocks*capacity.bsize<=capacityPolicy.hotLimit,'destination not hard capped');
 assert.notEqual(fs.statSync(parent).dev,fs.statSync('/').dev,'destination must be an owned volume');
 const bytes=[...files.values()].reduce((n,raw)=>n+raw.length,0);
 assert(bytes+128*1024**2<capacity.bavail*capacity.bsize,'source staging lacks 128 MiB reserve');
 const recheck=async()=>{
  const current=readPreparationAuthority(runtime,sourceManifestSha256);
  assert.equal(current.authority.anchorSha256,authority.anchorSha256,'preparation authority changed');
  assert.deepEqual(current.sourceRaw,sourceRaw);assert.deepEqual(current.files,files);
  assert.deepEqual(current.launch,launch);assert.deepEqual(current.links,links);
  admitPreparationCapacity(parent,capacityDescriptor,current.files,current.authority.exportRoot);
 };
 await recheck();
 return preparationStore(destination,{sourceManifestSha256:hash(sourceRaw),review:launch.review,
  preparationRecipeSha256:manifest.preparationRecipeSha256,runtime,runtimeDigest:manifest.runtimePackageSha256},files,links,async lease=>{
  const stage=lease.stage;
  await recheck();
  let doctor=lease.validationResult;
  if(!doctor){
   await lease.validate();
   const env=preparationEnvironment(manifest.bootstrapExecutables);
   const result=await runSuiteProcess({argv:[process.execPath,join(runtime,'bin/takt'),'workflow','doctor','enterprise-lifecycle'],cwd:stage,env,
    stdout:'pipe',stderr:'pipe',captureLimit:512*1024,timeoutMs:30000,recheck:async()=>{await lease.check();await recheck();}});
   doctor={...result,error:result.error?.message??null};
   await lease.recordValidation(doctor);
  }
  assert.equal(doctor.error,null);assert.equal(doctor.status,0,doctor.stderr);
  assert(doctor.capture.complete&&doctor.supervision.cleanupConfirmed,'compiler result incomplete or group live');
  const preparedState=await lease.check();await recheck();
  const stat=fs.statSync(stage);
  const prepared={schemaVersion:2,purpose:'FRESH_PREPARED_NOT_REGISTERED',releaseSourceManifestSha256:hash(sourceRaw),
   review:launch.review,preparationRecipeSha256:manifest.preparationRecipeSha256,runtime,runtimeDigest:manifest.runtimePackageSha256,
   destination:{path:destination,dev:stat.dev,ino:stat.ino},dependencyLinks:links,
   files:preparedState.files.sort((a,b)=>a.path.localeCompare(b.path,'en'))};
  await recheck();await lease.commit(new Map([
   ['evidence/fresh-release/prepared.json',encode(prepared)],
   ['work/enterprise/fresh/launch.json',encode({...launch,preparedManifestSha256:hash(encode(prepared))})]
  ]));
  return {destination,runtimeDigest:prepared.runtimeDigest,preparedManifestSha256:hash(encode(prepared)),doctor:doctor.stdout,recoveredMaterialization:lease.recovered,alreadyPublished:lease.published};
 },manifest.bootstrapExecutables);
}
const launchIntentPath='evidence/fresh-launch-intent.json';
// Deliberately not exported: only launchBootstrap supplies the full verifier.
// Test fixtures evaluate these exact private function bytes in isolation.
async function publishFreshLaunch(root,origin,preparedSha256,verify){
 const url=localUiOrigin(origin);
 assert.equal(typeof verify,'function','launch verifier required');
 const path=confined(root,launchIntentPath);
 const absent=()=>assert(!present(path),'launch intent exists: reconcile official HTTP; do not resubmit');
 const exact=raw=>assert.deepEqual(fs.readFileSync(confined(root,launchIntentPath)),raw,'launch intent changed during publication');
 const get=async path=>{
  const response=await fetch(new URL(path,url),{redirect:'error',headers:{origin:url.origin},signal:AbortSignal.timeout(10000)});
  return readLaunchResponse(response);
 };
 const unregistered=async()=>{
  const discovery=await get('/api/projects');
  assert(Array.isArray(discovery.projects)&&Array.isArray(discovery.warnings),'invalid registry discovery');
  assert.deepEqual(discovery.warnings,[],'ambiguous registry discovery');
  const identity=fs.statSync(root);
  for(const project of discovery.projects){
   assert(typeof project.projectDirectory==='string'&&project.projectDirectory,'invalid registry project');
   assert(project.projectDirectory!==root&&project.canonicalDirectory!==root&&project.id!==hash(root)
    &&!(project.fingerprint?.dev===identity.dev&&project.fingerprint?.ino===identity.ino),
    'existing registration is not a fresh project');
  }
 };
 absent();await verify(null);absent();
 await unregistered();await verify(null);absent();
 const session=await get('/api/session'),token=session.token;assert(typeof token==='string'&&token);
 await verify(null);absent();await unregistered();
 await verify(null);absent();
 const intent=launchIntent(root,preparedSha256,url.origin),raw=encode(intent);
 publishExclusive(root,launchIntentPath,raw);
 let registrationRaw=null;
 const exactRegistration=()=>assert.deepEqual(readLaunchRegistration(root,raw),registrationRaw,'launch registration changed during publication');
 const check=async()=>{exact(raw);exactRegistration();await verify(raw,registrationRaw);exact(raw);exactRegistration();};
 const post=async(path,body)=>{
  await check();
  const response=await fetch(new URL(path,url),{method:'POST',redirect:'error',headers:{origin:url.origin,'content-type':'application/json','x-takt-web-token':token},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
  return readLaunchResponse(response);
 };
 const project=await post('/api/projects',{projectDirectory:root});
 const registration=project.project??project,projectId=registration.id;
 assert.equal(projectId,hash(root),'registration location differs');
 assert.equal(registration.locationId,projectId,'registration location alias differs');
 assert.equal(registration.projectDirectory,root,'registration directory differs');
 assert.equal(registration.canonicalDirectory,root,'registration canonical directory differs');
 assert.equal(registration.available,true,'registration unavailable');
 assert.match(registration.stateId??'',/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,'registration state identity');
 const identity=fs.statSync(root);assert.deepEqual(registration.fingerprint,{dev:identity.dev,ino:identity.ino},'registration fingerprint differs');
 await check();
 registrationRaw=encode(launchRegistration(raw,registration));
 publishExclusive(root,launchRegistrationPath,registrationRaw);
 await check();const state=await get('/api/fresh-launch-state?project='+encodeURIComponent(projectId));await check();
 assert.equal(state.schemaVersion,1,'registration state schema');assert.equal(state.purpose,'FRESH_LAUNCH_STATE_READ_ONLY','registration state purpose');
 for(const key of ['id','stateId','locationId','projectDirectory'])assert.equal(state.project?.[key],registration[key],'registration changed before task '+key);
 assert.deepEqual(state.tasks,[],'registration already contains task history');
 const task=await post('/api/tasks',{projectId,workflow:intent.workflow,prompt:intent.prompt,worktree:false,autoPr:false,draftPr:false});
 // The installed launcher returns a worker acknowledgement, not a task ID.
 // Reuse is not a fresh launch. Never turn either response into acceptance.
 assert(Number.isSafeInteger(task.pid)&&task.pid>1&&task.disposition==='started'&&task.mode==='run','invalid fresh launch acknowledgement');
 // Execution may already change authored source, so only the durable intent
 // and directory identity remain invariant during this read-only observation.
 const afterSubmission=()=>{
  exact(raw);exactRegistration();assert.equal(fs.realpathSync(root),root,'launch directory changed');
  const current=fs.statSync(root);assert(current.dev===identity.dev&&current.ino===identity.ino,'launch directory changed');
 };
 afterSubmission();
 const observed=await get('/api/fresh-launch-state?project='+encodeURIComponent(projectId));
 afterSubmission();
 for(const key of ['id','stateId','locationId','projectDirectory'])assert.equal(observed.project?.[key],registration[key],'registration changed after task '+key);
 const observation=matchLaunchObservation(intent,observed);
 assert.equal(observation.status,'LAUNCH_OBSERVED_NOT_ACCEPTANCE','submitted task not observed: reconcile without resubmission');
 publishExclusive(root,'evidence/fresh-launch-result.json',encode({schemaVersion:2,intentSha256:hash(raw),project,task,observation}));
 return {project,task,observation};
}
function preparedLaunchVerifier(root){
 root=fs.realpathSync(root);
 const launchRaw=fs.readFileSync(confined(root,'work/enterprise/fresh/launch.json')),launch=JSON.parse(launchRaw);
 const preparedRaw=fs.readFileSync(confined(root,'evidence/fresh-release/prepared.json')),prepared=JSON.parse(preparedRaw);
 assert.equal(hash(preparedRaw),launch.preparedManifestSha256);assert.equal(prepared.schemaVersion,2);
 assert.equal(prepared.purpose,'FRESH_PREPARED_NOT_REGISTERED');
 const sourceManifestRaw=readSourceStorage(confined(root,sourceManifestPath)),sourceManifest=JSON.parse(sourceManifestRaw);
 const verify=async (launchIntentRaw,launchRegistrationRaw=null)=>{
 assert.deepEqual(fs.readFileSync(confined(root,'work/enterprise/fresh/launch.json')),launchRaw,'launch descriptor changed');
 assert.deepEqual(fs.readFileSync(confined(root,'evidence/fresh-release/prepared.json')),preparedRaw,'prepared manifest changed');
 assert.deepEqual(readSourceStorage(confined(root,sourceManifestPath)),sourceManifestRaw,'release source manifest changed');
 await validateLaunchReview(root,launch);
 const capacity=JSON.parse(fs.readFileSync(confined(root,'work/enterprise/fresh/capacity.json')));admitLiveCapacity(root,capacity);
 const authority=readOperatorAuthority(hash(sourceManifestRaw));
 assert.deepEqual(authority.source.manifestRaw,sourceManifestRaw,'portable source manifest differs');
 assert.equal(prepared.releaseSourceManifestSha256,hash(sourceManifestRaw));
 assert.equal(prepared.preparationRecipeSha256,sourceManifest.preparationRecipeSha256);
 assert.equal(prepared.runtimeDigest,sourceManifest.runtimePackageSha256);assert.equal(prepared.runtime,launch.runtime);
 assert.deepEqual(prepared.review,launch.review);
 const dependencyLinks=verifyDependencyTargets(launch.runtime,sourceManifest.preparedDependencies);
 verifyPreparedProjection(root,authority.source.preparedFiles,prepared,launch,hash(sourceManifestRaw),dependencyLinks,launchIntentRaw,launchRegistrationRaw);
 const stat=fs.statSync(root);assert.deepEqual(prepared.destination,{path:root,dev:stat.dev,ino:stat.ino});
 for(const link of prepared.dependencyLinks)assert.equal(fs.realpathSync(join(root,'node_modules',link.name)),link.target);
 assert.deepEqual(fs.readdirSync(join(root,'node_modules')).sort(),prepared.dependencyLinks.map(l=>l.name).sort());
 const generated=new Set(['evidence/fresh-release/prepared.json','work/enterprise/fresh/launch.json']);
 if(launchIntentRaw!==null)generated.add(launchIntentPath);
 if(launchRegistrationRaw!==null)generated.add(launchRegistrationPath);
 const actual=snapshot(root,fs.readdirSync(root).filter(p=>p!=='node_modules')).entries.filter(e=>!generated.has(e.path));
 assert.deepEqual(actual,prepared.files,'prepared complete file set changed');
 for(const e of prepared.files)assert.equal(hash(fs.readFileSync(confined(root,e.path))),e.sha256,'prepared source changed '+e.path);
 assertNoFreshHistory(root);
 };
 return {verify,preparedRaw,launch};
}
// Server calls this only after authenticating these module bytes against the
// independently anchored release. It performs no registration or state writes.
export async function verifyPreparedForAdmission(root,intentRaw){
 const {verify,preparedRaw,launch}=preparedLaunchVerifier(root);
 const intent=JSON.parse(intentRaw);
 assert.equal(intent.project,fs.realpathSync(root));assert.equal(intent.preparedManifestSha256,hash(preparedRaw));
 await verify(intentRaw,null);
 return {runtime:launch.runtime,sourceManifestSha256:launch.sourceManifestSha256,
  preparedManifestSha256:hash(preparedRaw),workflowSha256:hash(fs.readFileSync(confined(root,'.takt/workflows/enterprise-lifecycle.yaml')))};
}
export async function launchBootstrap(root,origin){
 root=fs.realpathSync(root);const url=localUiOrigin(origin);
 const {verify,preparedRaw}=preparedLaunchVerifier(root);
 const path=confined(root,launchIntentPath);
 assert(!present(path),'launch intent exists: reconcile the same admission; never submit a new nonce');
 await verify(null);
 const session=await readLaunchResponse(await fetch(new URL('/api/session',url),{redirect:'error',headers:{origin:url.origin},signal:AbortSignal.timeout(10000)}));
 assert(typeof session.token==='string'&&session.token);
 await verify(null);
 const intent=launchIntent(root,hash(preparedRaw),url.origin),raw=encode(intent);
 publishExclusive(root,launchIntentPath,raw);await verify(raw);
 const response=await readLaunchResponse(await fetch(new URL('/api/fresh-project-launches',url),{
  method:'POST',redirect:'error',headers:{origin:url.origin,'content-type':'application/json','x-takt-web-token':session.token},
  body:JSON.stringify({schemaVersion:1,intent}),signal:AbortSignal.timeout(30000)}));
 validateAdmissionResponse(root,raw,response);
 assert.deepEqual(fs.readFileSync(path),raw,'local launch intent changed');
 saveAdmissionResult(root,raw,response);
 return response;
}
function saveAdmissionResult(root,raw,response){
 if(response.status!=='LAUNCHED_NOT_ACCEPTED')return;
 for(const [path,bytes] of [[launchRegistrationPath,encode(launchRegistration(raw,response.registered))],['evidence/fresh-launch-result.json',encode(response)]]){
  if(present(confined(root,path)))assert.deepEqual(fs.readFileSync(confined(root,path)),bytes,'existing admission result differs');
  else publishExclusive(root,path,bytes);
 }
}
// Resume sends only the original durable intent. The server revalidates current
// authority before spawning or returns its original result without spawning.
// No caller session/context/approval value is accepted here.
export async function resumeAdmission(root,origin,readOnly=false){
 root=fs.realpathSync(root);const url=localUiOrigin(origin),raw=fs.readFileSync(confined(root,launchIntentPath)),intent=JSON.parse(raw);
 assert.equal(intent.schemaVersion,3);assert.equal(intent.project,root);assert.equal(intent.origin,url.origin);
 assert.equal(hash(fs.readFileSync(confined(root,'evidence/fresh-release/prepared.json'))),intent.preparedManifestSha256);
 const identity=fs.statSync(root),get=async path=>readLaunchResponse(await fetch(new URL(path,url),{redirect:'error',headers:{origin:url.origin},signal:AbortSignal.timeout(30000)}));
 let response;
 if(readOnly)response=await get('/api/fresh-project-launches?project='+encodeURIComponent(root)+'&nonce='+encodeURIComponent(intent.nonce));
 else{
  const session=await get('/api/session');assert(typeof session.token==='string'&&session.token);
  response=await readLaunchResponse(await fetch(new URL('/api/fresh-project-launches',url),{method:'POST',redirect:'error',
   headers:{origin:url.origin,'content-type':'application/json','x-takt-web-token':session.token},body:JSON.stringify({schemaVersion:1,intent}),signal:AbortSignal.timeout(30000)}));
 }
 const after=fs.statSync(root);assert.equal(after.dev,identity.dev);assert.equal(after.ino,identity.ino);
 assert.deepEqual(fs.readFileSync(confined(root,launchIntentPath)),raw,'durable intent changed');
 validateAdmissionResponse(root,raw,response);if(!readOnly)saveAdmissionResult(root,raw,response);return response;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{const [mode,a,b,c,...extra]=process.argv.slice(2);assert(!extra.length);
  let result;if(mode==='inspect'){assert(!a&&!b&&!c);result=inspectBootstrap();}
  else if(mode==='seal-source'){assert(a&&!b&&!c);const manifest=releaseSource(source,fs.realpathSync(a));publishExclusive(source,sourceManifestPath,encodeSourceStorage(encode(manifest)));result={path:sourceManifestPath,sha256:hash(encode(manifest))};}
  else if(mode==='prepare'){assert(a&&b);result=c?await prepareBootstrap(a,b,c):await prepareBootstrap(a,b);}
  else if(mode==='launch'){assert(a&&b&&!c);result=await launchBootstrap(a,b);}
  else if(mode==='reconcile'){assert(a&&b&&!c);result=await reconcileFreshLaunch(a,b);}
  else if(mode==='resume-admission'||mode==='observe-admission'){assert(a&&b&&!c);result=await resumeAdmission(a,b,mode==='observe-admission');}
  else throw Error('usage: fresh-bootstrap.mjs inspect | seal-source RUNTIME | prepare NEW_PROJECT SEALED_RUNTIME [REVIEWED_SOURCE_SHA256] | launch PROJECT UI_ORIGIN | resume-admission PROJECT UI_ORIGIN | observe-admission PROJECT UI_ORIGIN | reconcile PROJECT UI_ORIGIN');
  console.log(JSON.stringify(result,null,2));
 }catch(e){console.error('fresh-bootstrap: '+e.message);process.exitCode=1;}
}
