// This adapter isolates admission concurrency from approval validation. It is
// not an approval, actual-provider test, or formal enterprise initialization.
import assert from 'node:assert/strict';
import {mock} from 'node:test';
import fs from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID,createHash} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {launchIntent} from '../../scripts/enterprise/launch-reconcile.mjs';
import {resumeAdmission} from '../../scripts/enterprise/fresh-bootstrap.mjs';
const [runtime,base]=process.argv.slice(2),global=process.env.TAKT_CONFIG_DIR;
const hash=b=>createHash('sha256').update(b).digest('hex');
const put=(p,v)=>{fs.mkdirSync(join(p,'..'),{recursive:true});fs.writeFileSync(p,typeof v==='string'?v:JSON.stringify(v));};
let authorityCalls=0;
mock.module(pathToFileURL(join(runtime,'dist/features/web-ui/native-fresh-admission-authority.mjs')).href,{
 namedExports:{verifyFreshAdmissionAuthority:async(project,request)=>{
  authorityCalls++;assert.equal(request.project,project);await sleep(15);
  assert(!project.endsWith('unauthorized'),'SYNTHETIC_AUTHORITY_REFUSAL');
  return {purpose:'TEST_ADAPTER_NOT_APPROVAL',runtime};
 }}
});
fs.symlinkSync(global,join(process.env.HOME,'.takt'));
put(join(global,'config.yaml'),{workflow_command_gates:{custom_scripts:true}});
put(process.env.TAKT_MOCK_SCENARIO,[{content:'explicit mock control test',delay_ms:30},{content:'mock report, not approval'},{content:'[STEP:1]',structured_output:{step:1}}]);
const {startWebUi}=await import(pathToFileURL(join(runtime,'dist/features/web-ui/index.js')));
const {registerProject}=await import(pathToFileURL(join(runtime,'dist/infra/config/global/projectRegistry.js')));
const {resolveStatePaths}=await import(pathToFileURL(join(runtime,'dist/core/execution/locations.js')));
const {CentralTaskRepository}=await import(pathToFileURL(join(runtime,'dist/infra/task/centralStateRepository.js')));
const ui=await startWebUi({port:0});
let token;
async function request(path,body){const r=await fetch(ui.origin+path,{method:body?'POST':'GET',headers:{origin:ui.origin,...(token?{'x-takt-web-token':token}:{}),...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json()};}
function create(name){
 const project=join(base,name);fs.mkdirSync(project);fs.mkdirSync(join(project,'node_modules'));fs.symlinkSync(runtime,join(project,'node_modules/takt'));
 put(join(project,'.takt/runtime.yaml'),{version:1,provider:{profiles:{mock:{provider:'mock',model:'mock-model'}},defaults:{profile:'mock'}},loop_analysis:{enabled:false,output:'file'}});
 put(join(project,'.takt/workflows/enterprise-lifecycle.yaml'),{name:'enterprise-lifecycle',initial_step:'probe',max_steps:2,steps:[{name:'probe',persona:'Mock admission fixture',edit:true,instruction:'Mock control only, no enterprise initialization.',output_contracts:{report:[{name:'mock.md',format:'NOT APPROVAL'}]},rules:[{condition:'done',next:'COMPLETE'}]}]});
 const prepared='TEST_PREPARED_BYTES_NOT_APPROVAL';put(join(project,'evidence/fresh-release/prepared.json'),prepared);
 const intent=launchIntent(project,hash(prepared),ui.origin);intent.prompt=`Fresh enterprise launch ${intent.nonce}. Mock admission only.`;
 put(join(project,'evidence/fresh-launch-intent.json'),intent);
 return {schemaVersion:1,intent};
}
try{
 token=(await request('/api/session')).body.token;
 const denied=create('unauthorized'),denial=await request('/api/fresh-project-launches',denied);assert.equal(denial.status,500);
 assert(!fs.existsSync(join(global,'fresh-project-admissions',hash(denied.intent.project))));
 const old=create('old'),reg=await request('/api/projects',{projectDirectory:old.intent.project});assert.equal(reg.status,201);
 const oldPaths=resolveStatePaths(global,(reg.body.project??reg.body).stateId);
 const calls=authorityCalls;const refusal=await request('/api/fresh-project-launches',old);assert.equal(refusal.status,500);assert.equal(authorityCalls,calls);assert(!fs.existsSync(oldPaths.tasksFile));
 const body=create('fresh');
 const replies=await Promise.all([request('/api/fresh-project-launches',body),request('/api/fresh-project-launches',body)]);
 for(const r of replies)assert.equal(r.status,202,JSON.stringify(r));
 assert.deepEqual(replies[0].body,replies[1].body);const result=replies[0].body;
 assert.equal(result.status,'LAUNCHED_NOT_ACCEPTED');assert(!JSON.stringify(result).includes('ownerToken'));
 const registration=result.registered,paths=resolveStatePaths(global,registration.stateId);
 let stored;
 for(let n=0;n<300;n++){stored=JSON.parse(fs.readFileSync(paths.tasksFile));if(stored.tasks[0].status==='completed')break;await sleep(100);}
 assert.equal(stored.tasks.length,1);assert.equal(stored.tasks[0].status,'completed',JSON.stringify(stored));
 assert.equal(stored.tasks[0].taskId,result.reserved.taskId);assert.deepEqual(stored.tasks[0].runIds,[result.reserved.runId]);
 const before=fs.readFileSync(paths.tasksFile);
 assert.equal((await request('/api/projects',{projectDirectory:body.intent.project})).status,400);
 assert.equal((await request('/api/tasks',{projectId:registration.id,workflow:'enterprise-lifecycle',prompt:'conflict',worktree:false})).status,500);
 await assert.rejects(registerProject({globalConfigDirectory:global,projectDirectory:body.intent.project,command:'test-cli'}),/FRESH_ADMISSION_OWNS_PROJECT/);
 const repository=await CentralTaskRepository.open({globalConfigDirectory:global,...registration});
 await assert.rejects(repository.enqueueAndClaim({task:'direct conflicting writer',workflow:'enterprise-lifecycle',worktree:false}),/FRESH_ADMISSION/);
 assert.deepEqual(fs.readFileSync(paths.tasksFile),before);
 const different=structuredClone(body);different.intent.prompt+=' changed';assert.equal((await request('/api/fresh-project-launches',different)).status,500);
 const retry=await request('/api/fresh-project-launches',body);assert.deepEqual(retry.body,result);
 assert.deepEqual(await resumeAdmission(body.intent.project,ui.origin),result);
 assert.deepEqual(await resumeAdmission(body.intent.project,ui.origin),result);
 assert.deepEqual(await resumeAdmission(body.intent.project,ui.origin,true),result);
 const observation=await request('/api/fresh-project-launches?project='+encodeURIComponent(body.intent.project)+'&nonce='+body.intent.nonce);
 assert.deepEqual(observation.body,result);assert.deepEqual(fs.readFileSync(paths.tasksFile),before);
 assert.equal((await request('/api/fresh-project-launches?project='+encodeURIComponent(body.intent.project)+'&nonce='+randomUUID())).status,500);
 // Simulate only the lost-response boundary by removing the result projection
 // in this disposable fixture. The durable spawn prevents any second worker.
 const resultPath=join(global,'fresh-project-admissions',hash(body.intent.project),'result.json');fs.renameSync(resultPath,resultPath+'.saved');
 const unknown=await request('/api/fresh-project-launches',body);assert.equal(unknown.body.status,'SPAWN_OUTCOME_UNKNOWN_RECONCILE');assert.equal(unknown.body.resubmitAllowed,false);assert.deepEqual(fs.readFileSync(paths.tasksFile),before);
 fs.renameSync(resultPath+'.saved',resultPath);
 assert(!fs.existsSync(join(body.intent.project,'work/enterprise/progress.json')));
 put(join(base,'admission-result.json'),{purpose:'MOCK_AUTHORITY_AND_PROVIDER_CONTROL_ONLY',status:'PASS',authorityCalls,result,
  checks:['authority-refusal-before-write','existing-project-no-mutation','parallel-identical-one-worker','replay-exact-result','changed-prompt-conflict','ordinary-http-writers-refused','direct-registry-and-repository-writers-refused','durable-spawn-ambiguous-no-respawn']});
}finally{ui.server.closeAllConnections();await new Promise(done=>ui.server.close(done));mock.restoreAll();}
