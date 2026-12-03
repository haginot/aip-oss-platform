// Actual patched preparation bodies with an isolated owner adapter. This is
// not production registration, a kernel quota proof or enterprise approval.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {syncBuiltinESMExports} from 'node:module';
import {freshRuntimeSources} from '../../scripts/native-controls/fresh-runtime.mjs';
import {createOwnerHistory} from '../../scripts/native-controls/owner-history.mjs';
import {createOwnerWritePort} from '../../scripts/native-controls/owner-write.mjs';
import {provisionQuotaHeadAt,readAnchoredQuotaAt,reserveAnchoredQuotaAt} from '../../scripts/native-controls/quota-head.mjs';
import {loadWorkflowFromFile} from '../../node_modules/takt/dist/infra/config/loaders/workflowFileLoader.js';
import {resolveRunPaths} from '../../node_modules/takt/dist/core/execution/locations.js';
const sources=freshRuntimeSources(),live=fs.realpathSync(new URL('../../node_modules/takt',import.meta.url));
const modulePaths=['dist/features/tasks/attachments.js','dist/features/tasks/execute/taskSpecContext.js','dist/features/tasks/execute/workflowExecutionBundle.js',
 'dist/core/workflow/engine/WorkflowEngineSetup.js','dist/core/workflow/report-inheritance.js','dist/infra/task/enqueueService.js'];
async function fixture(t,enabled=true){
 const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'preparation-writer-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const name of ['public','input','objects','claims','head'])fs.mkdirSync(join(root,name),{mode:0o700});
 const binding={executionId:'preparation-test',profileSha256:'a'.repeat(64)},genesis={profileSha256:binding.profileSha256};
 const external=join(root,'external');provisionQuotaHeadAt(external,genesis);
 const args=[external,genesis,join(root,'claims'),join(root,'head'),binding];
 const read=()=>readAnchoredQuotaAt(...args),reserve=c=>reserveAnchoredQuotaAt(...args,c);
 const history=createOwnerHistory({directory:join(root,'objects'),read,reserve});
 const port=createOwnerWritePort({domains:{metadata:{path:root,device:fs.statSync(root).dev}},publicRoots:[join(root,'public')],
  occurrence:()=>({iteration:1,phase:0}),read,reserve,history});
 const adapter=join(root,'adapter.mjs');
 fs.writeFileSync(adapter,"let port;export const install=p=>port=p;export const quotaOwnerPerform=(p,c,o,a)=>port?port.perform(p,c,o,a):a();export const quotaOwnerDirectories=(r,p,a)=>port?port.performDirectories(r,p,a):a();export const quotaOwnerEnsureDirectories=(r,p,a)=>port?port.ensureDirectories(r,p):a();export const quotaOwnerTemporaryTree=(p,n,c)=>port?port.temporaryTree(p,n,c):null;export const quotaRetainPreparationFailure=e=>{if(!port)return false;port.poison(e);return true;};");
 (await import(pathToFileURL(adapter))).install(enabled?port:null);
 const targets=new Map(modulePaths.map((p,n)=>[resolve(live,p),join(root,'module-'+n+'.mjs')]));
 for(const path of modulePaths){
  const text=sources[path].replace(/(from\s+['"])([^'"]+)(['"])/g,(_,a,s,b)=>{
   const abs=resolve(live,dirname(path),s);
   const target=s.endsWith('/occurrence-quota.mjs')?pathToFileURL(adapter).href:
    s.startsWith('.')?pathToFileURL(targets.get(abs)??abs).href:s;
   return a+target+b;
  });
  fs.writeFileSync(targets.get(resolve(live,path)),text);
 }
 const [attachments,context,bundle,setup,inheritance,enqueue]=await Promise.all([...targets.values()].map(p=>import(pathToFileURL(p))));
 const sourceTaskDir=join(root,'input'),contextTaskAbs=join(root,'public','task');
 fs.mkdirSync(join(sourceTaskDir,'attachments'));fs.writeFileSync(join(sourceTaskDir,'attachments','item'),'original');
 const paths={slug:'synthetic-run',contextTaskAbs,contextTaskOrderAbs:join(contextTaskAbs,'order.md'),
  workflowBundleAbs:join(root,'public','workflow-bundle')};
 for(const [key,rel] of [['workflowBundleObjectsAbs','objects'],['workflowBundleResourcesAbs','resources'],['workflowBundleManifestAbs','manifest.json'],['workflowBundleManifestHashAbs','manifest.sha256']])paths[key]=join(paths.workflowBundleAbs,rel);
 const spec={runSlug:paths.slug,sourceTaskDir,stagedOrderContent:'exact order',attachmentManifest:attachments.resolveTaskAttachmentManifest(sourceTaskDir)};
 return {root,read,reserve,history,port,context,bundle,attachments,setup,inheritance,enqueue,paths,spec};
}
function prepared(f){return f.bundle.prepareWorkflowExecutionBundle({projectCwd:f.root,centralExecution:true,
 rootWorkflow:{name:'synthetic',initialStep:'inspect',steps:[{name:'inspect',persona:'synthetic persona',instruction:'test'}]},
 rootWorkflowRefOverride:'project:synthetic-test',workflowCallResolver:()=>null});}
test('real task staging charges and retains exact order, attachment and empty directory',async t=>{
 const f=await fixture(t);fs.mkdirSync(join(f.spec.sourceTaskDir,'attachments','empty'));
 f.spec.attachmentManifest=f.attachments.resolveTaskAttachmentManifest(f.spec.sourceTaskDir);
 f.context.stageTaskSpecForExecution(f.spec,f.paths);f.port.healthy();
 assert.equal(fs.readFileSync(f.paths.contextTaskOrderAbs,'utf8'),'exact order');
 assert.equal(fs.readFileSync(join(f.paths.contextTaskAbs,'attachments','item'),'utf8'),'original');
 assert(fs.statSync(join(f.paths.contextTaskAbs,'attachments','empty')).isDirectory());
 const histories=f.read().claims.filter(c=>c.history);
 assert.deepEqual(histories.map(c=>Buffer.concat([...f.history.readVersion(c.id)]).toString()).sort(),['exact order','original']);
 const directories=f.read().claims.filter(c=>c.operation==='directory');
 assert.equal(directories.length,1);assert.equal(directories[0].directoryTree.newCount,3);
 assert.equal(directories[0].bytes,65536+3*16384);assert.equal(directories[0].objects,15);
});
test('attachment mutation preserves failed context under quota and keeps legacy rollback',async t=>{
 for(const enabled of [true,false]){
  const f=await fixture(t,enabled),copy=fs.copyFileSync;
  const mock=t.mock.method(fs,'copyFileSync',(source,destination,...args)=>{copy(source,destination,...args);fs.writeFileSync(source,'changed');});syncBuiltinESMExports();
  try{assert.throws(()=>f.context.stageTaskSpecForExecution(f.spec,f.paths),/content changed/);}
  finally{mock.mock.restore();syncBuiltinESMExports();}
  assert.equal(fs.existsSync(f.paths.contextTaskAbs),enabled);
  if(enabled){assert.equal(fs.readFileSync(f.paths.contextTaskOrderAbs,'utf8'),'exact order');assert.throws(()=>f.port.healthy(),/content changed/);}
 }
});
test('startup order quota refuses before writing its bytes and retains charged directory',async t=>{
 const f=await fixture(t);f.spec.stagedOrderContent='x'.repeat(2*1024**2);
 assert.throws(()=>f.context.stageTaskSpecForExecution(f.spec,f.paths),/public phase quota/);
 assert(fs.existsSync(f.paths.contextTaskAbs));assert(!fs.existsSync(f.paths.contextTaskOrderAbs));
 assert.equal(f.read().claims.filter(c=>c.write).length,1);
});
test('empty attachment trees cannot bypass the byte and object reservations',async t=>{
 const f=await fixture(t);for(let n=0;n<125;n++)fs.mkdirSync(join(f.spec.sourceTaskDir,'attachments','empty-'+n));
 f.spec.attachmentManifest=f.attachments.resolveTaskAttachmentManifest(f.spec.sourceTaskDir);
 assert.throws(()=>f.context.stageTaskSpecForExecution(f.spec,f.paths),/public phase quota/);
 assert.equal(f.read().used.provider,0);assert(!fs.existsSync(f.paths.contextTaskAbs));
});
test('forty empty attachment directories retain individual allocation under one tree grant',async t=>{
 const f=await fixture(t);for(let n=0;n<40;n++)fs.mkdirSync(join(f.spec.sourceTaskDir,'attachments','empty-'+n));
 f.spec.attachmentManifest=f.attachments.resolveTaskAttachmentManifest(f.spec.sourceTaskDir);
 f.context.stageTaskSpecForExecution(f.spec,f.paths);f.port.healthy();
 const grants=f.read().claims.filter(c=>c.operation==='directory');
 assert.equal(grants.length,1);assert.equal(grants[0].directoryTree.newCount,42);
 assert.equal(grants[0].bytes,65536+42*16384);assert.equal(grants[0].objects,54);
 assert.equal(fs.readdirSync(join(f.paths.contextTaskAbs,'attachments')).length,41);
});
test('untrusted attachment manifest cannot create paths outside the task, including legacy dispatch',async t=>{
 for(const enabled of [true,false]){
  const f=await fixture(t,enabled),escape=join(f.root,'escaped');
  f.spec.attachmentManifest=[...f.spec.attachmentManifest,{kind:'directory',relativePath:'../../escaped',contentSha256:'0'.repeat(64)}];
  assert.throws(()=>f.context.stageTaskSpecForExecution(f.spec,f.paths));
  assert(!fs.existsSync(escape));
  if(enabled){assert(!fs.existsSync(f.paths.contextTaskAbs));assert.equal(f.read().sequence,0);}
 }
});
test('real workflow bundle publication preserves reader contract and all captured bytes',async t=>{
 const f=await fixture(t),value=prepared(f);f.bundle.publishWorkflowExecutionBundle(f.paths,value);f.port.healthy();
 const loaded=f.bundle.loadWorkflowExecutionBundle(f.paths);assert.deepEqual(loaded.manifest,value.manifest);
 assert.deepEqual([...loaded.prepared.resources],[...value.resources]);
 assert(!fs.readdirSync(join(f.root,'public')).some(n=>n.startsWith('.workflow-bundle-')));
 for(const c of f.read().claims.filter(c=>c.history))assert.equal(Buffer.concat([...f.history.readVersion(c.id)]).length,c.write.expectedBytes);
});
test('bundle temporary root is reserved by its actual inode before publication',async t=>{
 const f=await fixture(t),value=prepared(f);
 f.bundle.publishWorkflowExecutionBundle(f.paths,value);f.port.healthy();
 const inode=fs.statSync(f.paths.workflowBundleAbs).ino,state=f.read();
 const complete=state.claims.find(c=>c.kind==='write-state'&&c.state==='SEALED'&&c.receipt?.inode===inode);
 assert(complete,'published bundle root must have its own directory receipt');
 const grant=state.claims.find(c=>c.id===complete.grantId);
 assert.equal(grant.operation,'directory');assert.equal(grant.directoryTree.newCount,3);
 assert.equal(grant.objects,15);assert.equal(grant.bytes,65536+3*16384);
});
test('actual next enterprise workflow compiles and publishes within the unchanged startup quota',async t=>{
 const f=await fixture(t),project=resolve(import.meta.dirname,'../..');
 const workflow=loadWorkflowFromFile(join(project,'work/enterprise/fresh/enterprise-lifecycle.yaml'),project);
 assert.equal(workflow.maxSteps,236);assert.equal(workflow.steps.length,6);
 const value=f.bundle.prepareWorkflowExecutionBundle({projectCwd:project,lookupCwd:project,centralExecution:true,
  rootWorkflow:workflow,rootWorkflowRefOverride:'project:enterprise-lifecycle',workflowCallResolver:()=>null});
 f.bundle.publishWorkflowExecutionBundle(f.paths,value);f.port.healthy();
 assert.deepEqual(f.bundle.loadWorkflowExecutionBundle(f.paths).manifest,value.manifest);
 const state=f.read();assert(state.used.provider>0&&state.used.provider<=2*1024**2);
 assert.equal(state.claims.filter(c=>c.operation==='directory').length,1);
 t.diagnostic(JSON.stringify({purpose:'BUNDLE_ONLY_NOT_LAUNCH',chargedBytes:state.used.provider,objects:state.objects,
  workflowObjects:value.objects.size,resources:value.resources.size}));
});
test('combined task, bundle and engine directories fit the unchanged startup quota',async t=>{
 const f=await fixture(t),project=resolve(import.meta.dirname,'../..');
 const paths=resolveRunPaths({runsDirectory:join(f.root,'public')},'startup');
 f.spec.runSlug=paths.slug;
 const workflow=loadWorkflowFromFile(join(project,'work/enterprise/fresh/enterprise-lifecycle.yaml'),project);
 const value=f.bundle.prepareWorkflowExecutionBundle({projectCwd:project,lookupCwd:project,centralExecution:true,
  rootWorkflow:workflow,rootWorkflowRefOverride:'project:enterprise-lifecycle',workflowCallResolver:()=>null});
 const observations=[];
 try{
  f.context.stageTaskSpecForExecution(f.spec,paths);observations.push({stage:'task',bytes:f.read().used.provider});
  f.bundle.publishWorkflowExecutionBundle(paths,value);observations.push({stage:'bundle',bytes:f.read().used.provider});
  f.setup.ensureRunDirsExist(paths);observations.push({stage:'directories',bytes:f.read().used.provider});
  f.port.healthy();assert.deepEqual(f.bundle.loadWorkflowExecutionBundle(paths).manifest,value.manifest);
  assert.equal(fs.readFileSync(paths.contextTaskOrderAbs,'utf8'),'exact order');
  assert(f.read().used.provider<=2*1024**2);
 }finally{t.diagnostic(JSON.stringify({purpose:'PARTIAL_STARTUP_NOT_B00',observations,total:f.read().used.provider,objects:f.read().objects}));}
});
test('partial bundle publication stays failed and retained, while legacy cleanup is unchanged',async t=>{
 for(const enabled of [true,false]){
  const f=await fixture(t,enabled),value=prepared(f),write=fs.writeFileSync;
  const error=Object.assign(Error('injected bundle ENOSPC'),{code:'ENOSPC'});
  const mock=t.mock.method(fs,'writeFileSync',(path,content,...args)=>{if(String(path).endsWith('/manifest.json')){write(path,'part');throw error;}return write(path,content,...args);});syncBuiltinESMExports();
  try{assert.throws(()=>f.bundle.publishWorkflowExecutionBundle(f.paths,value),e=>e===error);}
  finally{mock.mock.restore();syncBuiltinESMExports();}
  assert(!fs.existsSync(f.paths.workflowBundleAbs));
  const partial=fs.readdirSync(join(f.root,'public')).filter(n=>n.startsWith('.workflow-bundle-'));
  assert.equal(partial.length,enabled?1:0);
  if(enabled){assert.equal(fs.readFileSync(join(f.root,'public',partial[0],'manifest.json'),'utf8'),'part');assert.equal(f.read().claims.at(-1).state,'FAILED');assert.throws(()=>f.port.healthy(),e=>e===error);}
 }
});
function runDirectories(root){
 const run=join(root,'public','new-run');
 return {runRootAbs:run,reportsAbs:join(run,'reports'),contextAbs:join(run,'context'),
  contextKnowledgeAbs:join(run,'context','knowledge'),contextPolicyAbs:join(run,'context','policy'),
  contextPreviousResponsesAbs:join(run,'context','previous'),logsAbs:join(run,'logs')};
}
test('actual workflow setup reserves every new directory and does not recharge existing directories',async t=>{
 const f=await fixture(t),paths=runDirectories(f.root);
 f.setup.ensureRunDirsExist(paths);f.port.healthy();
 for(const path of Object.values(paths))assert(fs.statSync(path).isDirectory());
 const grants=f.read().claims.filter(c=>c.operation==='directory');assert.equal(grants.length,1);
 assert.equal(grants[0].objects,19);assert.equal(grants[0].bytes,65536+7*16384);
 assert.equal(grants[0].directoryTree.count,7);assert.equal(grants[0].directoryTree.newCount,7);
 const before=f.read();f.setup.ensureRunDirsExist(paths);assert.deepEqual(f.read(),before);
});
test('workflow setup quota refusal precedes directory creation; partial IO remains failed',async t=>{
 for(const fault of ['quota','io'])await t.test(fault,async t=>{
  const f=await fixture(t),paths=runDirectories(f.root);
  if(fault==='quota')f.reserve({id:'occupied',kind:'bytes',class:'provider',scope:'public',phase:0,iteration:1,bytes:2*1024**2,objects:0});
  const mkdir=fs.mkdirSync;
  const mock=fault==='io'?t.mock.method(fs,'mkdirSync',(path,...args)=>{const v=mkdir(path,...args);if(path===paths.runRootAbs)throw Error('injected directory failure');return v;}):null;
  syncBuiltinESMExports();
  try{assert.throws(()=>f.setup.ensureRunDirsExist(paths),fault==='quota'?/public phase quota/:/injected directory failure/);}
  finally{mock?.mock.restore();syncBuiltinESMExports();}
  assert.equal(fs.existsSync(paths.runRootAbs),fault==='io');assert(!fs.existsSync(paths.reportsAbs));
  if(fault==='io')assert.equal(f.read().claims.at(-1).state,'FAILED');
  assert.throws(()=>f.port.healthy());
 });
});
test('attachment promotion reserves exact bytes and refuses excess without publishing the file',async t=>{
 for(const large of [false,true])await t.test(large?'quota refusal':'exact bytes',async t=>{
  const f=await fixture(t),task=join(f.root,'public','promoted'),temp=join(f.root,'input','image.png');
  fs.mkdirSync(task);const raw=large?Buffer.alloc(2*1024**2,9):Buffer.from([137,80,78,71,0,255,10]);fs.writeFileSync(temp,raw);
  const attachment={placeholder:'[Image #1]',fileName:'image.png',tempPath:temp},target=join(task,'attachments','image.png');
  if(large){assert.throws(()=>f.attachments.promoteTaskAttachments(task,[attachment]),/public phase quota/);assert(!fs.existsSync(target));}
  else{
   f.attachments.promoteTaskAttachments(task,[attachment]);f.port.healthy();assert.deepEqual(fs.readFileSync(target),raw);
   const c=f.read().claims.find(c=>c.history);assert(c);assert.deepEqual(Buffer.concat([...f.history.readVersion(c.id)]),raw);
   assert.throws(()=>f.attachments.promoteTaskAttachments(task,[attachment]),/already exists/);assert.deepEqual(fs.readFileSync(target),raw);
  }
 });
});
test('report inheritance charges destination directories, copy and diagnostic without changing report bytes',async t=>{
 const f=await fixture(t),runs=join(f.root,'public'),source=join(runs,'source-run','reports');
 fs.mkdirSync(source,{recursive:true});fs.writeFileSync(join(source,'result.md'),'prior reviewed bytes');
 const options={cwd:f.root,runsDirectory:runs,sourceRunSlug:'source-run',currentRunSlug:'current-run',
  targetReportDirectory:join(runs,'current-run','reports'),reviewReportNames:['result.md']};
 const result=f.inheritance.inheritReviewReports(options);assert.equal(result.status,'copied');
 f.inheritance.writeReviewReportInheritanceDiagnostic(options,result);f.port.healthy();
 assert.equal(fs.readFileSync(join(options.targetReportDirectory,'result.md'),'utf8'),'prior reviewed bytes');
 assert.equal(f.read().claims.filter(c=>c.operation==='directory').length,2);
 assert.equal(f.read().claims.filter(c=>c.history).length,2);
});
test('report inheritance cannot swallow an exhausted directory allowance into a healthy owner',async t=>{
 const f=await fixture(t),paths=runDirectories(f.root);
 f.reserve({id:'occupied',kind:'bytes',class:'provider',scope:'public',phase:0,iteration:1,bytes:2*1024**2,objects:0});
 const result=f.inheritance.inheritReviewReports({cwd:f.root,runsDirectory:join(f.root,'public'),currentRunSlug:'new-run',
  targetReportDirectory:paths.reportsAbs,reviewReportNames:['result.md']});
 assert.equal(result.status,'unavailable');assert.match(result.skipped[0].reason,/public phase quota/);
 assert(!fs.existsSync(paths.runRootAbs));assert.throws(()=>f.port.healthy(),/public phase quota/);
});
test('actual attachment preparation includes its enqueue directories and exact order in retained history',async t=>{
 const f=await fixture(t),cwd=join(f.root,'public'),temp=join(f.root,'input','new.png');
 const bytes=Buffer.from([137,80,78,71,0,254]);fs.writeFileSync(temp,bytes);
 const prepared=f.attachments.prepareTaskSpecDirectory(cwd,'inspect [Image #1]',[
  {placeholder:'[Image #1]',fileName:'new.png',tempPath:temp}]);
 f.port.healthy();const order=fs.readFileSync(join(prepared.taskDir,'order.md'));
 assert(order.includes(Buffer.from('inspect [Image #1]')));
 assert.deepEqual(fs.readFileSync(join(prepared.taskDir,'attachments','new.png')),bytes);
 const histories=f.read().claims.filter(c=>c.history).map(c=>Buffer.concat([...f.history.readVersion(c.id)]));
 assert(histories.some(b=>b.equals(order)));assert(histories.some(b=>b.equals(bytes)));
 assert.equal(f.read().claims.filter(c=>c.operation==='directory').length,3);
 const second=f.enqueue.reserveTaskSpecDirectory(cwd,'inspect [Image #1]');
 assert.notEqual(second.taskDir,prepared.taskDir);f.port.healthy();
});
test('enqueue failure and subsequent explicit cleanup retain partial evidence only when quota-bound',async t=>{
 for(const enabled of [true,false])await t.test(enabled?'quota':'legacy',async t=>{
  const f=await fixture(t,enabled),cwd=join(f.root,'public'),write=fs.writeFileSync;
  const error=Object.assign(Error('injected order ENOSPC'),{code:'ENOSPC'});let target;
  const mock=t.mock.method(fs,'writeFileSync',(path,content,...args)=>{
   if(String(path).endsWith('/order.md')){target=path;write(path,'partial');throw error;}
   return write(path,content,...args);
  });syncBuiltinESMExports();
  try{assert.throws(()=>f.attachments.prepareTaskSpecDirectory(cwd,'write order',[]),e=>e===error);}
  finally{mock.mock.restore();syncBuiltinESMExports();}
  assert(target);assert.equal(fs.existsSync(target),enabled);
  f.attachments.cleanupPreparedTaskSpec(dirname(target));
  assert.equal(fs.existsSync(target),enabled);
  if(enabled){assert.equal(fs.readFileSync(target,'utf8'),'partial');assert.throws(()=>f.port.healthy(),e=>e===error);assert.equal(f.read().claims.at(-1).state,'FAILED');}
 });
});
