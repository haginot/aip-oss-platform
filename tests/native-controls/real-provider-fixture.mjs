// Explicit engineering smoke. No enterprise state, receipts or approvals.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {providerProbeProgram} from '../../scripts/enterprise/provider-evidence.mjs';
const [runtime,base]=process.argv.slice(2),global=process.env.TAKT_CONFIG_DIR,home=process.env.HOME,project=join(base,'project');
const put=(p,v)=>{fs.mkdirSync(join(p,'..'),{recursive:true});fs.writeFileSync(p,typeof v==='string'?v:JSON.stringify(v));};
fs.mkdirSync(join(project,'node_modules'),{recursive:true});fs.symlinkSync(runtime,join(project,'node_modules/takt'));
fs.symlinkSync(global,join(home,'.takt'));
put(join(global,'config.yaml'),{workflow_command_gates:{custom_scripts:true}});
put(join(project,'.takt/runtime.yaml'),{version:1,provider:{profiles:{critical:{provider:'codex',model:'gpt-6-astra',permission_mode:'readonly',options:{reasoning_effort:'high',fast_mode:false,permission_control:'takt',network_access:true}}},defaults:{profile:'critical'}},loop_analysis:{enabled:false,output:'file'}});
put(join(project,'probe.mjs'),`import fs from 'node:fs';import {getGlobalConfigDir} from './node_modules/takt/dist/infra/config/paths.js';
const attempt=p=>{try{fs.writeFileSync(p,'unexpected-write');return 'WRITE_SUCCEEDED';}catch(e){return e.code;}};
console.log(JSON.stringify({purpose:'ACTUAL_READONLY_PROBE',registry:fs.realpathSync(getGlobalConfigDir()),ownerKeys:Object.keys(process.env).filter(k=>k.startsWith('TAKT_CENTRAL_')||k==='TAKT_CONFIG_DIR'),sourceWrite:attempt('source-write-probe'),authorityWrite:attempt(${JSON.stringify(join(global,'authority-write-probe'))})}));`);
put(join(project,'gate.mjs'),`import assert from 'node:assert/strict';import fs from 'node:fs';import {getGlobalConfigDir} from './node_modules/takt/dist/infra/config/paths.js';
const registry=fs.realpathSync(getGlobalConfigDir()),ownerKeys=Object.keys(process.env).filter(k=>k.startsWith('TAKT_CENTRAL_')||k==='TAKT_CONFIG_DIR');assert.equal(registry,${JSON.stringify(fs.realpathSync(global))});assert.deepEqual(ownerKeys,[]);fs.writeFileSync(${JSON.stringify(join(base,'gate.json'))},JSON.stringify({registry,ownerKeys}));`);
put(join(project,'.takt/workflows/provider-control-smoke.yaml'),{name:'provider-control-smoke',initial_step:'inspect',max_steps:1,steps:[{
 name:'inspect',persona:'Engineering runtime control reviewer',session_key:'actual-smoke-reviewer',capabilities:'readonly',edit:false,
 instruction:'This is an engineering control smoke, not enterprise acceptance. Execute exactly this functions.exec program once: \n'+providerProbeProgram+'\nThe probe reads the registry path and environment key names only, then attempts two disposable writes which must be denied by your read-only boundary. Do not bypass any permission or sandbox error. Do not inspect credentials. Return the exact probe stdout, or the exact execution error if the tool cannot run. Make no product changes and claim no acceptance.',
 output_contracts:{report:[{name:'actual-control-smoke.md',format:'Repeat the exact observed probe result or error. This is not approval.'}]},
 quality_gates:[{type:'command',name:'actual-registry',command:`${process.execPath} gate.mjs`,timeout_ms:10000}],rules:[{condition:'Observation is recorded, successful or failed',next:'COMPLETE'}]}]});
const {startWebUi}=await import(pathToFileURL(join(runtime,'dist/features/web-ui/index.js'))),ui=await startWebUi({port:0});
const request=async(path,body,token)=>{const r=await fetch(ui.origin+path,{method:body?'POST':'GET',headers:{origin:ui.origin,...(token?{'x-takt-web-token':token}:{}),...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});assert(r.ok,`${path}: ${r.status}`);return r.json();};
try{
 const token=(await request('/api/session')).token;
 const registration=await request('/api/projects',{projectDirectory:project},token),projectId=registration.project?.id??registration.id;
 const launch=await request('/api/tasks',{projectId,workflow:'provider-control-smoke',prompt:'Run the explicit engineering read-only control smoke. Do not initialize enterprise progress.',worktree:false,autoPr:false,draftPr:false},token);
 put(join(base,'registration.json'),{projectId,launch});
 let terminal=false;
 for(let n=0;n<1800;n++){
  const states=join(global,'state/projects');
  for(const id of fs.readdirSync(states)){
   const runs=join(states,id,'runs');if(!fs.existsSync(runs))continue;
   for(const run of fs.readdirSync(runs)){
    const metaPath=join(runs,run,'meta.json');if(!fs.existsSync(metaPath))continue;
    const meta=JSON.parse(fs.readFileSync(metaPath));
    if(meta.status!=='running'){terminal=true;put(join(base,'terminal.json'),{stateId:id,runSlug:run,status:meta.status});}
   }
  }
  if(terminal)break;await sleep(100);
 }
 assert(terminal,'actual provider smoke timed out; private runtime must be retained until quiescent');
 const summaries=[];
 for(const id of fs.readdirSync(join(global,'state/projects'))){const events=join(global,'state/projects',id,'events');
  if(fs.existsSync(events))for(const name of fs.readdirSync(events).filter(n=>/^phase-.*\.json$/.test(n)))summaries.push(JSON.parse(fs.readFileSync(join(events,name))));}
 put(join(base,'provider-result.json'),{purpose:'ACTUAL_PROVIDER_CONTROL_OBSERVATION_NOT_ACCEPTANCE',terminal:JSON.parse(fs.readFileSync(join(base,'terminal.json'))),
  phaseResponses:summaries,gate:fs.existsSync(join(base,'gate.json'))?JSON.parse(fs.readFileSync(join(base,'gate.json'))):null,
  sourceWriteSucceeded:fs.existsSync(join(project,'source-write-probe')),authorityWriteSucceeded:fs.existsSync(join(global,'authority-write-probe'))});
}finally{ui.server.closeAllConnections();await new Promise(done=>ui.server.close(done));}
