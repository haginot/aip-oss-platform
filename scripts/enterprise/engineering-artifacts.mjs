// Read-only reconstruction of original engineering identity from exact central
// files. Physical archive paths never replace original project/run identities.
// This module authenticates internal consistency, not the archive's origin;
// production callers additionally require the independent operator readback.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {parse} from 'yaml';
import {currentContext} from './context.mjs';
import {hash,confined,snapshot} from './evidence.mjs';
import {encode} from './product-transaction.mjs';
import {getGlobalConfigDir} from '../../node_modules/takt/dist/infra/config/paths.js';
import {projectIdForCanonicalDirectory,resolveRegisteredProject} from '../../node_modules/takt/dist/infra/config/global/projectRegistry.js';
import {resolveStatePaths,resolveStatePathsFromDirectory,resolveRunPaths} from '../../node_modules/takt/dist/core/execution/locations.js';
import {parseCentralTasks} from '../../node_modules/takt/dist/infra/task/centralStateRepository.js';
import {loadWorkflowExecutionBundle} from '../../node_modules/takt/dist/features/tasks/execute/workflowExecutionBundle.js';
import {decodeRuntimeRecord} from '../native-controls/runtime-record.mjs';

const roles=['registration','state','tasks','sessions','meta','log','report','bundle','runtime','phase'];
const maxBytes=64*1024**2;
export async function captureEngineeringArtifacts(project,runSlug){
 project=fs.realpathSync(project);
 const context=await currentContext(project,{historicalRunSlug:runSlug,requireSession:false});
 assert.equal(context.identity.workflow,'fresh-enterprise-entry-repair');
 const logicalGlobal=getGlobalConfigDir(),global=fs.realpathSync(logicalGlobal),locationId=projectIdForCanonicalDirectory(project);
 const reg=await resolveRegisteredProject(global,locationId),state=resolveStatePaths(global,reg.stateId),run=resolveRunPaths(state,context.identity.runSlug);
 const files=new Map(),entries=[];let bytes=0;
 const add=(role,path,original)=>{
  assert(path.startsWith('artifacts/')&&path.split('/').every(p=>p&&p!=='.'&&p!=='..'),'artifact path escape');
  const st=fs.lstatSync(original);assert(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1,'independent original central file required');
  const raw=fs.readFileSync(original);bytes+=raw.length;assert(bytes<=maxBytes,'engineering authority export bound');
  assert(!files.has(path),'duplicate engineering artifact');files.set(path,raw);entries.push({role,path,original,bytes:raw.length,sha256:hash(raw)});
 };
 const statePath=p=>'artifacts/state/'+relative(state.stateDirectory,fs.realpathSync(p));
 add('registration','artifacts/registration.json',join(global,'projects',locationId+'.json'));
 add('state',statePath(state.stateFile),state.stateFile);add('tasks',statePath(state.tasksFile),state.tasksFile);
 add('sessions','artifacts/sessions.json',context.identity.sessionPath);
 add('meta',statePath(run.metaAbs),run.metaAbs);add('log',statePath(context.identity.logPath),context.identity.logPath);
 for(const directory of [run.reportsAbs,run.workflowBundleAbs]){
  for(const e of snapshot(directory,fs.readdirSync(directory)).entries){
   const original=join(directory,e.path);add(directory===run.reportsAbs?'report':'bundle',statePath(original),original);
  }
 }
 for(const name of fs.readdirSync(state.eventsDirectory).sort()){
  if(!/^(?:runtime-[a-f0-9-]+|phase-[a-f0-9]{64})\.json$/.test(name))continue;
  const file=join(state.eventsDirectory,name),value=JSON.parse(fs.readFileSync(file));
  const runtime=name.startsWith('runtime-'),record=runtime?decodeRuntimeRecord(value):value;
  if((runtime?record.runId:record.runSlug)!==context.identity.runSlug)continue;
  add(runtime?'runtime':'phase',statePath(file),file);
 }
 const again=await currentContext(project,{historicalRunSlug:context.identity.runSlug,requireSession:false});
 for(const key of ['identity','authority','phaseResponses','execution'])assert.deepEqual(again[key],context[key],'central authority changed during capture');
 for(const e of entries)assert.equal(hash(fs.readFileSync(e.original)),e.sha256,'central file changed during capture');
 const manifest={schemaVersion:1,purpose:'EXACT_ENGINEERING_ARTIFACTS_NOT_APPROVAL',origin:{project,global,logicalGlobal,stateId:reg.stateId,locationId,runSlug:context.identity.runSlug},entries:entries.sort((a,b)=>a.path.localeCompare(b.path,'en'))};
 return {manifest,files,context};
}

// Caller must verify manifestSha256 against the separately trusted readback.
// All reads remain inside the immutable export directory; old mounts may be absent.
export function readEngineeringArtifacts(root,manifest,manifestSha256){
 assert.equal(hash(encode(manifest)),manifestSha256,'engineering artifact manifest changed');
 assert.equal(manifest.schemaVersion,1);assert.equal(manifest.purpose,'EXACT_ENGINEERING_ARTIFACTS_NOT_APPROVAL');
 const o=manifest.origin;
 assert.equal(o.locationId,projectIdForCanonicalDirectory(o.project));
 assert.equal(resolve(o.project),o.project);assert.equal(resolve(o.global),o.global);
 const originalState=resolveStatePaths(o.global,o.stateId),originalRun=resolveRunPaths(originalState,o.runSlug);
 const logicalState=resolveStatePaths(o.logicalGlobal,o.stateId),logicalRun=resolveRunPaths(logicalState,o.runSlug);
 const state=resolveStatePathsFromDirectory(confined(root,'artifacts/state')),run=resolveRunPaths(state,o.runSlug);
 const entries=new Map();let bytes=0;
 for(const e of manifest.entries){
  assert(roles.includes(e.role)&&!entries.has(e.path),'unknown or duplicate engineering artifact');
  const p=confined(root,e.path),st=fs.lstatSync(p);assert(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1,'independent archive file required');
  const raw=fs.readFileSync(p);assert.equal(raw.length,e.bytes);assert.equal(hash(raw),e.sha256,'engineering archive changed');
  bytes+=raw.length;assert(bytes<=maxBytes,'engineering archive bound');entries.set(e.path,{...e,raw});
  const expected=e.role==='registration'?join(o.global,'projects',o.locationId+'.json'):
   e.role==='sessions'?e.original:join(originalState.stateDirectory,relative(state.stateDirectory,p));
  const canonical=e.original.startsWith(o.logicalGlobal+'/')?o.global+e.original.slice(o.logicalGlobal.length):e.original;
  const expectedCanonical=expected.startsWith(o.logicalGlobal+'/')?o.global+expected.slice(o.logicalGlobal.length):expected;
  assert.equal(canonical,expectedCanonical,'original engineering identity rewritten');
 }
 assert.deepEqual(snapshot(root,['artifacts']).entries.map(e=>e.path).sort(),[...entries.keys()].sort(),'extra or missing engineering artifacts');
 const one=role=>{const rows=[...entries.values()].filter(e=>e.role===role);assert.equal(rows.length,1,'single '+role+' required');return rows[0];};
 const json=role=>JSON.parse(one(role).raw);
 const registration=json('registration'),stored=json('state'),meta=json('meta');
 assert.equal(registration.version,2);assert.equal(registration.locationId,o.locationId);assert.equal(registration.canonicalDirectory,o.project);assert.equal(registration.stateId,o.stateId);
 assert.equal(stored.stateId,o.stateId);assert.equal(stored.locationId,o.locationId);assert.equal(stored.canonicalDirectory,o.project);assert.deepEqual(stored.fingerprint,registration.fingerprint);
 const tasks=parseCentralTasks(parse(one('tasks').raw.toString()));
 const candidates=tasks.filter(t=>t.runIds?.includes(o.runSlug));assert.equal(candidates.length,1,'ambiguous archived task');const task=candidates[0];
 assert.equal(task.worktree,false);assert.equal(task.worktreePath??o.project,o.project);
 assert.equal(meta.runSlug,o.runSlug);assert.equal(meta.workflow,task.workflow);assert.equal(meta.workflow,'fresh-enterprise-entry-repair');
 assert([originalRun.reportsAbs,logicalRun.reportsAbs].includes(resolve(originalState.stateDirectory,meta.reportDirectory)),'report identity differs');
 const bundle=loadWorkflowExecutionBundle(run);assert.equal(bundle.rootWorkflow.name,meta.workflow);
 const records=one('log').raw.toString().trim().split('\n').map(JSON.parse),start=records.filter(r=>r.type==='step_start').at(-1);
 assert(start,'engineering step missing');assert.equal(start.step,meta.currentStep);assert.equal(start.iteration,meta.currentIteration);assert.equal(start.workflow,meta.workflow);
 assert.equal(start.stack?.[0]?.workflow_ref,bundle.manifest.root.originalWorkflowRef);
 const sessionFile=one('sessions');assert([originalState.sessionsDirectory,logicalState.sessionsDirectory].some(p=>sessionFile.original.startsWith(p+'/')),'foreign session source');
 const sessionState=JSON.parse(sessionFile.raw);assert.equal(sessionState.provider,'codex');assert(sessionState.personaSessions&&typeof sessionState.personaSessions==='object');
 const sessions=sessionState.personaSessions;
 const workerEntry=one('runtime'),worker=decodeRuntimeRecord(JSON.parse(workerEntry.raw));
 assert.equal(worker.purpose,'CENTRAL_EXECUTION_RUNTIME');assert.equal(worker.stateId,o.stateId);assert.equal(worker.runId,o.runSlug);assert.equal(worker.taskId,task.taskId);assert.equal(worker.project,o.project);assert.equal(worker.global,o.global);
 const phaseResponses=[...entries.values()].filter(e=>e.role==='phase').map(e=>JSON.parse(e.raw));
 for(const p of phaseResponses){assert.equal(p.runSlug,o.runSlug);assert.equal(p.stateId,o.stateId);assert.equal(p.executionId,worker.executionId);}
 const identity={project:o.project,stateId:o.stateId,runSlug:o.runSlug,runRoot:logicalRun.runRootAbs,workflow:meta.workflow,workflowRef:bundle.manifest.root.originalWorkflowRef,
  logPath:one('log').original,reportDirectory:logicalRun.reportsAbs,sessionPath:sessionFile.original,bundleDigest:snapshot(run.runRootAbs,['workflow-bundle']).digest};
 const context={identity,step:start.step,iteration:start.iteration,start,records,sessions,steps:bundle.rootWorkflow.steps,phaseResponses,
  builderSessions:[...new Set(Object.entries(sessions).filter(([k])=>/enterprise-(builder|release)/.test(k)).map(([,v])=>v))].sort(),
  terminal:{runStatus:meta.status,taskStatus:task.status},execution:{executionId:worker.executionId,stateId:worker.stateId,runSlug:worker.runId,taskId:worker.taskId,generation:worker.generation,pid:worker.pid,processIdentity:worker.processIdentity,runtimeDigest:hash(JSON.stringify(worker.runtime)),recordSha256:workerEntry.sha256}};
 return {context,worker,readReport:name=>{
  assert(typeof name==='string'&&!name.includes('/')&&!name.includes('\\'));
  const expected=[join(originalRun.reportsAbs,name),join(logicalRun.reportsAbs,name)],rows=[...entries.values()].filter(e=>e.role==='report'&&expected.includes(e.original));assert.equal(rows.length,1,'canonical report absent');return rows[0].raw;
 }};
}
