// Isolated official HTTP/worker fixture. Provider is explicitly mock, never
// evidence of an actual model session, tier selection, or enterprise acceptance.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {decodeRuntimeRecord} from '../../scripts/native-controls/runtime-record.mjs';
const [runtime,base]=process.argv.slice(2);
const put=(p,value)=>{fs.mkdirSync(join(p,'..'),{recursive:true});fs.writeFileSync(p,typeof value==='string'?value:JSON.stringify(value));};
const global=process.env.TAKT_CONFIG_DIR,home=process.env.HOME,project=join(base,'project');
fs.mkdirSync(project,{recursive:true});fs.mkdirSync(join(project,'node_modules'));fs.symlinkSync(runtime,join(project,'node_modules/takt'));
fs.symlinkSync(global,join(home,'.takt'));
put(join(global,'config.yaml'),{workflow_command_gates:{custom_scripts:true}});
put(process.env.TAKT_MOCK_SCENARIO,[{content:'mock provider success; not product acceptance',delay_ms:20},{content:'mock report; not an approval'},{content:'[STEP:1]',structured_output:{step:1}}]);
put(join(project,'.takt/runtime.yaml'),{version:1,provider:{profiles:{mock:{provider:'mock',model:'mock-model'}},defaults:{profile:'mock'}},loop_analysis:{enabled:false,output:'file'}});
const gate=join(project,'probe.mjs');
put(gate,`import assert from 'node:assert/strict';import fs from 'node:fs';import {getGlobalConfigDir} from './node_modules/takt/dist/infra/config/paths.js';
assert.equal(fs.realpathSync(getGlobalConfigDir()),${JSON.stringify(fs.realpathSync(global))});
assert.equal(Object.keys(process.env).filter(k=>k.startsWith('TAKT_CENTRAL_')||k==='TAKT_CONFIG_DIR').length,0);
fs.writeFileSync('probe.json',JSON.stringify({registry:fs.realpathSync(getGlobalConfigDir()),ownerEnvironment:[],provider:'mock'}));`);
put(join(project,'.takt/workflows/probe.yaml'),{name:'probe',initial_step:'inspect',max_steps:2,steps:[{name:'inspect',persona:'Isolated mock control fixture',edit:true,instruction:'Mock test only.',output_contracts:{report:[{name:'mock-report.md',format:'Mock report, not approval.'}]},quality_gates:[{type:'command',name:'registry-no-owner',command:`${process.execPath} ${gate}`,timeout_ms:20000}],rules:[{condition:'done',next:'COMPLETE'}]}]});
const {startWebUi}=await import(pathToFileURL(join(runtime,'dist/features/web-ui/index.js')));
const ui=await startWebUi({port:0});
const request=async(path,body,token)=>{const r=await fetch(ui.origin+path,{method:body?'POST':'GET',headers:{origin:ui.origin,...(token?{'x-takt-web-token':token}:{}),...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});assert(r.ok,`${path}: ${r.status}`);return r.json();};
let result;
try{
 const token=(await request('/api/session')).token;
 const response=await request('/api/projects',{projectDirectory:project},token);
 const id=response.project?.id??response.id;assert(id,JSON.stringify(response));
 const {resolveStatePaths}=await import(pathToFileURL(join(runtime,'dist/core/execution/locations.js')));
 const registered=response.project??response,paths=resolveStatePaths(global,registered.stateId);
 assert(!fs.existsSync(paths.tasksFile),'registration unexpectedly created task state');
 const empty=await request('/api/fresh-launch-state?project='+encodeURIComponent(id));
 assert.deepEqual(empty.tasks,[]);assert(!fs.existsSync(paths.tasksFile),'read created task state');
 const oldProject=join(base,'old-project');fs.mkdirSync(oldProject);
 const oldResponse=await request('/api/projects',{projectDirectory:oldProject},token),oldRegistration=oldResponse.project??oldResponse;
 const oldPaths=resolveStatePaths(global,oldRegistration.stateId);
 put(oldPaths.tasksFile,{version:1,tasks:[]});
 const oldRaw=fs.readFileSync(oldPaths.tasksFile),oldStat=fs.statSync(oldPaths.tasksFile);
 const oldSaved=oldPaths.tasksFile+'.original';fs.renameSync(oldPaths.tasksFile,oldSaved);fs.symlinkSync(oldSaved,oldPaths.tasksFile);
 const linked=await fetch(ui.origin+'/api/fresh-launch-state?project='+encodeURIComponent(oldRegistration.id),{headers:{origin:ui.origin}});
 assert(!linked.ok,'linked task authority must be refused');assert.deepEqual(fs.readFileSync(oldSaved),oldRaw);
 fs.unlinkSync(oldPaths.tasksFile);fs.renameSync(oldSaved,oldPaths.tasksFile);
 const launch=await request('/api/tasks',{projectId:id,workflow:'probe',prompt:'Isolated mock runtime verification.',worktree:false,autoPr:false,draftPr:false},token);
 let proof;
 for(let n=0;n<200&&!proof;n++){await sleep(100);if(fs.existsSync(join(project,'probe.json')))proof=JSON.parse(fs.readFileSync(join(project,'probe.json')));}
 assert(proof,'gate did not publish proof');
 const projects=join(global,'state/projects'),records=[],phases=[];
 const storedRuntime=[];
 for(const state of fs.readdirSync(projects)){const events=join(projects,state,'events');if(fs.existsSync(events))for(const name of fs.readdirSync(events)){if(/^runtime-.*\.json$/.test(name)){const stored=JSON.parse(fs.readFileSync(join(events,name)));storedRuntime.push(stored);records.push(decodeRuntimeRecord(stored));}if(/^phase-.*\.json$/.test(name))phases.push(JSON.parse(fs.readFileSync(join(events,name))));}}
 assert.equal(storedRuntime.length,1);assert.equal(storedRuntime[0].schemaVersion,2);
 assert.equal(records.length,1);assert.equal(records[0].project,fs.realpathSync(project));assert.equal(records[0].runtime.packageRoot,fs.realpathSync(runtime));
 assert.equal(phases.length,2);phases.sort((a,b)=>a.phase-b.phase);
 assert.equal(phases[0].providerSessionId,phases[1].providerSessionId);assert.equal(phases[1].resumedFrom,phases[0].providerSessionId);
 assert.equal(phases[0].sessionKey,phases[1].sessionKey);assert(phases[0].providerSessionId.startsWith('mock-session-'));
 let observed=await request('/api/fresh-launch-state?project='+encodeURIComponent(id));
 for(let n=0;n<200&&observed.tasks[0]?.status!=='completed';n++){
  assert.notEqual(observed.tasks[0]?.status,'failed','mock central task failed at terminal commit');
  await sleep(100);observed=await request('/api/fresh-launch-state?project='+encodeURIComponent(id));
 }
 assert.equal(observed.tasks[0]?.status,'completed','central terminal commit was not observed');
 assert.equal(observed.purpose,'FRESH_LAUNCH_STATE_READ_ONLY');assert.equal(observed.project.id,id);assert.equal(observed.tasks.length,1);
 assert.equal(observed.tasks[0].task,'Isolated mock runtime verification.');assert.equal(observed.tasks[0].workflow,'probe');
 assert.deepEqual(Object.keys(observed.tasks[0]).sort(),['autoPr','draftPr','runIds','status','task','taskId','workflow','worktree'].sort());
 assert.deepEqual(fs.readFileSync(oldPaths.tasksFile),oldRaw);assert.equal(fs.statSync(oldPaths.tasksFile).mtimeMs,oldStat.mtimeMs);
 const missing=await fetch(ui.origin+'/api/fresh-launch-state?project=unregistered',{headers:{origin:ui.origin}});assert(!missing.ok);
 result={status:'PASS_MOCK_CONTROL_ONLY',runtimeStorage:{schemaVersion:storedRuntime[0].schemaVersion,storedBytes:Buffer.byteLength(JSON.stringify(storedRuntime[0])),runtimeBytes:storedRuntime[0].runtimeBlob.bytes},phaseResponses:phases,launch,proof,launchReadState:{emptyRegistrationUnchanged:true,otherProjectUnchanged:true,linkedAuthorityRefused:true,observed},runtime:records[0].runtime.packageRoot,packages:records[0].runtime.dependencies.length};
}finally{ui.server.closeAllConnections();await new Promise(done=>ui.server.close(done));if(result)put(join(base,'fresh-runtime-result.json'),result);}
