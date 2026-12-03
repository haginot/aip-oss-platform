// Execute the actual owner-binding body with explicit mount/capacity adapters.
// Real files, anchored journal and object stores; NOT production admission proof.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';
import {loadWorkflowFromFile} from '../../node_modules/takt/dist/infra/config/loaders/workflowFileLoader.js';
import {resolveRunPaths} from '../../node_modules/takt/dist/core/execution/locations.js';
import {freshRuntimeSources} from '../../scripts/native-controls/fresh-runtime.mjs';
import {encodeRuntimeRecord,decodeRuntimeRecord} from '../../scripts/native-controls/runtime-record.mjs';
import {describeRuntime} from '../../scripts/native-controls/describe-runtime.mjs';
import {launchIntent} from '../../scripts/enterprise/launch-reconcile.mjs';
import {provisionQuotaHeadAt,readAnchoredQuotaAt,reserveAnchoredQuotaAt} from '../../scripts/native-controls/quota-head.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
async function fixture(t,runtimeValue={testOnly:true}){
 const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'quota-binding-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const project=join(root,'source'),global=join(root,'metadata'),home=join(root,'provider'),scratch=join(root,'scratch');
 const domains=Object.fromEntries(['source','metadata','provider','scratch','output','diagnostic'].map((role,n)=>{
  const path=role==='output'?join(project,'evidence/enterprise'):join(root,role);
  fs.mkdirSync(path,{recursive:true,mode:0o700});return [role,{path,device:role==='metadata'?fs.statSync(path).dev:n+100,inode:fs.statSync(path).ino,bytes:(role==='metadata'?8:2)*1024**2}];
 }));
 const realStat=fs.statSync;
 t.mock.method(fs,'statSync',(path,...args)=>{
  const st=realStat(path,...args),p=String(path),d=Object.values(domains).filter(d=>p===d.path||p.startsWith(d.path+'/')).sort((a,b)=>b.path.length-a.path.length)[0];
  if(d)st.dev=d.device;else if(p===root)st.dev=1;return st;
 });
 const realLstat=fs.lstatSync,realStatfs=fs.statfsSync,mountDevices=new Map(Object.values(domains).map(d=>[d.path,d.device]));
 t.mock.method(fs,'lstatSync',(path,...args)=>{const st=realLstat(path,...args);if(mountDevices.has(path))st.dev=mountDevices.get(path);return st;});
 t.mock.method(fs,'statfsSync',(path,...args)=>mountDevices.has(path)?{blocks:512,bsize:4096,bavail:512,bfree:512}:realStatfs(path,...args));
 const oldHome=process.env.HOME,oldTmp=process.env.TMPDIR;process.env.HOME=home;process.env.TMPDIR=scratch;
 t.after(()=>{process.env.HOME=oldHome;if(oldTmp===undefined)delete process.env.TMPDIR;else process.env.TMPDIR=oldTmp;});
 fs.mkdirSync(join(project,'work/enterprise'),{recursive:true});fs.writeFileSync(join(project,'work/enterprise/plan.json'),JSON.stringify({entryMode:'fresh-project'}));
 fs.mkdirSync(join(project,'evidence/fresh-release'),{recursive:true});fs.writeFileSync(join(project,'evidence/fresh-release/source.json'),'{}');
 const runtime=runtimeValue,base=join(global,'enterprise-quotas',hash(project));
 fs.mkdirSync(base,{recursive:true});for(const n of ['claims','head'])fs.mkdirSync(join(base,n),{mode:0o700});
 const profile={schemaVersion:2,purpose:'CENTRAL_HARD_QUOTA_PROFILE',project,sourceSha256:hash('{}'),runtimeSha256:hash(JSON.stringify(runtime)),domains,capacity:{testOnly:true}};
 const raw=JSON.stringify(profile),profilePath=join(base,'profile.json');fs.writeFileSync(profilePath,raw,{mode:0o600});
 const external=join(root,'external'),genesis={purpose:'EXTERNAL_QUOTA_GENESIS',project,profileSha256:hash(raw),capacity:profile.capacity};provisionQuotaHeadAt(external,genesis);
 const task={workflow:'enterprise-lifecycle',taskId:'t',generation:1,activeExecution:{executionId:'abcdef',runId:'run'}};
 const binding={stateId:'s',taskId:'t',generation:1,executionId:'abcdef',runSlug:'run',profileSha256:hash(raw),sourceSha256:profile.sourceSha256,runtimeSha256:profile.runtimeSha256};
 const events=join(global,'events');fs.mkdirSync(events,{mode:0o700});
 const targetRoot=join(root,'archive');fs.mkdirSync(targetRoot,{mode:0o700});
 const target={directory:targetRoot,bytes:2*1024**2,domain:{path:targetRoot,device:999}};
 const adapterPath=join(root,'adapter.mjs'),headURL=new URL('../../scripts/native-controls/quota-head.mjs',import.meta.url).href;
 const ledger={schemaVersion:2,stage:'REGULAR',reservations:[
  {id:'hot',status:'LIVE',role:'hot',bytes:32*1024**2,domain:{path:root,device:1,inode:1}},
  ...Object.entries(domains).map(([role,d])=>({id:role,status:'LIVE',role:'scratch',parent:'hot',bytes:d.bytes,domain:{path:d.path,device:d.device,inode:d.inode}}))]};
 fs.writeFileSync(adapterPath,`export {readAnchoredQuotaAt,reserveAnchoredQuotaAt} from ${JSON.stringify(headURL)};
 import {selectQuotaDomainReservations} from ${JSON.stringify(headURL)};
 import {inspectHardDomain} from ${JSON.stringify(new URL('../../scripts/native-controls/hard-quota.mjs',import.meta.url).href)};
 let ledger=${JSON.stringify(ledger)};export const setLedger=value=>ledger=value;
 let target=${JSON.stringify(target)},failure=false;export const setTarget=x=>target=x;export const failCapacity=()=>failure=true;
 export const quotaHeadPath=()=>${JSON.stringify(external)};export const verifyQuotaCapacity=(_,domains)=>{if(failure)throw Error('capacity changed');if(domains){selectQuotaDomainReservations(ledger,domains);for(const d of Object.values(domains))inspectHardDomain(d);}};
 export const quotaCopyTarget=()=>{verifyQuotaCapacity();return target;};
 export {inspectHardDomain};export const quotaCommand=()=>{throw Error('no spawn in binding test');};export const assertPrivateStdio=()=>{};
 export {resolveRunPaths} from ${JSON.stringify(new URL('../../node_modules/takt/dist/core/execution/locations.js',import.meta.url).href)};`);
 const sourcePath=new URL('../../scripts/native-controls/occurrence-quota.mjs',import.meta.url);
 let source=fs.readFileSync(sourcePath,'utf8').replace(/(from\s+['"])([^'"]+)(['"])/g,(_,a,p,b)=>{
  if(p.endsWith('/quota-head.mjs')||p.endsWith('/hard-quota.mjs')||p.endsWith('/locations.js'))return a+pathToFileURL(adapterPath).href+b;
  return a+(p.startsWith('.')?new URL(p,sourcePath).href:p)+b;
 });
 const modulePath=join(root,'owner.mjs');fs.writeFileSync(modulePath,source);
 const owner=await import(pathToFileURL(modulePath)),adapter=await import(pathToFileURL(adapterPath));
 const runtimePath='dist/core/runtime/runtime-environment.js',live=fs.realpathSync(new URL('../../node_modules/takt',import.meta.url));
 const runtimeSource=freshRuntimeSources()[runtimePath].replace(/(from\s+['"])([^'"]+)(['"])/g,(_,a,p,b)=>{
  if(p.endsWith('/occurrence-quota.mjs'))return a+pathToFileURL(modulePath).href+b;
  return a+(p.startsWith('.')?pathToFileURL(resolve(live,'dist/core/runtime',p)).href:p)+b;
 });
 const runtimeModule=join(root,'runtime-environment.mjs');fs.writeFileSync(runtimeModule,runtimeSource);
 const preparation=await import(pathToFileURL(runtimeModule));
 const args=[external,genesis,join(base,'claims'),join(base,'head'),binding],read=()=>readAnchoredQuotaAt(...args);
 const repository={globalConfigDirectory:global,state:{stateId:'s'},paths:{eventsDirectory:events,runsDirectory:join(global,'runs')}};
 const snapshot=()=>{
  const rows=[];const walk=p=>{for(const n of fs.readdirSync(p).sort()){const path=join(p,n),s=fs.lstatSync(path);rows.push([path,s.ino,s.mode,s.size,s.mtimeMs,s.isFile()?hash(fs.readFileSync(path)):s.isSymbolicLink()?fs.readlinkSync(path):null]);if(s.isDirectory())walk(path);}};walk(root);return rows;
 };
 const sessionWriters=async()=>{
  const paths=['dist/shared/utils/private-file.js','dist/infra/fs/session.js','dist/features/tasks/execute/sessionLogger.js',
   'dist/features/tasks/attachments.js','dist/features/tasks/execute/taskSpecContext.js','dist/features/tasks/execute/workflowExecutionBundle.js',
   'dist/core/workflow/engine/WorkflowEngineSetup.js','dist/infra/config/project/sessionStore.js',
   'dist/features/tasks/execute/runMeta.js'];
  const copies=new Map(paths.map((p,n)=>[resolve(live,p),join(root,'session-'+n+'.mjs')]));
  const generated=freshRuntimeSources();
  for(const p of paths){
   const text=(generated[p]??fs.readFileSync(join(live,p),'utf8')).replace(/(from\s+['"])([^'"]+)(['"])/g,(_,a,s,b)=>{
    const absolute=resolve(live,dirname(p),s);
    const target=s.endsWith('/occurrence-quota.mjs')?modulePath:
     p.endsWith('/sessionLogger.js')&&s==='../../../infra/fs/index.js'?copies.get(resolve(live,'dist/infra/fs/session.js')):
     copies.get(absolute)??absolute;
    if(p.endsWith('/runMeta.js')&&s==='../../../infra/config/index.js')return a+pathToFileURL(join(root,'meta-config.mjs')).href+b;
    return a+(s.startsWith('.')?pathToFileURL(target).href:s)+b;
   });
   fs.writeFileSync(copies.get(resolve(live,p)),text);
  }
  fs.writeFileSync(join(root,'meta-config.mjs'),`export {writeFileAtomic} from ${JSON.stringify(pathToFileURL(copies.get(resolve(live,paths[7]))).href)};export {ensureDir} from ${JSON.stringify(pathToFileURL(resolve(live,'dist/infra/config/paths.js')).href)};`);
  const session=await import(pathToFileURL(copies.get(resolve(live,paths[1]))));
  const {SessionLogger}=await import(pathToFileURL(copies.get(resolve(live,paths[2]))));
  const [attachments,context,bundle,setup,sessionStore,meta]=await Promise.all(paths.slice(3).map(p=>import(pathToFileURL(copies.get(resolve(live,p))))));
  return {session,SessionLogger,attachments,context,bundle,setup,sessionStore,meta};
 };
 return {root,project,global,domains,mountDevices,ledger,target,adapter,owner,preparation,sessionWriters,args,read,snapshot,bind:(candidate=task)=>owner.bindOccurrenceQuota(repository,candidate,project,runtime),reserve:c=>reserveAnchoredQuotaAt(...args,c)};
}
test('bound startup retains task runtime bundle and session before first SDK reservation',async t=>{
 const runtime=describeRuntime(fs.realpathSync('node_modules/takt'));
 const f=await fixture(t,runtime),{session,SessionLogger,attachments,context,bundle,setup,meta}=await f.sessionWriters();
 const project=resolve(import.meta.dirname,'../..'),paths=resolveRunPaths({runsDirectory:join(f.global,'runs')},'run');
 const sourceTaskDir=join(f.root,'task');fs.mkdirSync(join(sourceTaskDir,'attachments'),{recursive:true});
 fs.writeFileSync(join(sourceTaskDir,'attachments/item'),'original');
 const intent=launchIntent(f.project,'a'.repeat(64),'http://127.0.0.1:9999');
 const spec={runSlug:paths.slug,sourceTaskDir,stagedOrderContent:intent.prompt,attachmentManifest:attachments.resolveTaskAttachmentManifest(sourceTaskDir)};
 const workflow=loadWorkflowFromFile(join(project,'work/enterprise/fresh/enterprise-lifecycle.yaml'),project);
 const value=bundle.prepareWorkflowExecutionBundle({projectCwd:project,lookupCwd:project,centralExecution:true,
  rootWorkflow:workflow,rootWorkflowRefOverride:'project:enterprise-lifecycle',workflowCallResolver:()=>null});
 const observations=[],observe=stage=>{const state=f.read();observations.push({stage,provider:state.used.provider,source:state.used.source,
  phase0:state.claims.filter(c=>c.class==='provider'&&c.scope==='public'&&c.phase===0).reduce((sum,c)=>sum+c.bytes,0)});};
 try{
  f.bind();observe('binding');
  const record={schemaVersion:1,purpose:'CENTRAL_EXECUTION_RUNTIME',stateId:'s',taskId:'t',generation:1,
   executionId:'abcdef',runId:'run',project:f.project,global:f.global,pid:process.pid,processIdentity:{testOnly:true},runtime};
  f.owner.quotaOwnerRuntimeRecord(join(f.global,'events/runtime-abcdef.json'),JSON.stringify(encodeRuntimeRecord(record))+'\n');observe('runtime');
  context.stageTaskSpecForExecution(spec,paths);observe('task');
  bundle.publishWorkflowExecutionBundle(paths,value);observe('bundle');
  setup.ensureRunDirsExist(paths);observe('directories');
  const manager=new meta.RunMetaManager(paths,intent.prompt,'enterprise-lifecycle',undefined,{operationJournalRunSlug:paths.slug,operationClaimToken:'synthetic'});observe('metadata');
  const log=session.initNdjsonLog('synthetic','test','enterprise-lifecycle',{logsDir:paths.logsAbs});observe('session');
  const logger=new SessionLogger(log,true),step={name:'design-architecture',personaDisplayName:'architect'};
  logger.onStepStart(step,1,workflow.steps[0].instruction);observe('step');
  const instruction='x'.repeat(1024**2);
  logger.onPhaseStart(step,1,'execute',instruction,{systemPrompt:'system',userInstruction:instruction},undefined,'design-architecture:1:1:1',1);observe('phase');
  f.owner.quotaBeginProviderAttempt();f.owner.quotaEndProviderAttempt();observe('SDK-reservation');
  f.owner.assertQuotaHealthy();assert.deepEqual(bundle.loadWorkflowExecutionBundle(paths).manifest,value.manifest);
  assert.equal(fs.readFileSync(paths.contextTaskOrderAbs,'utf8'),intent.prompt);
  assert(observations.at(-1).phase0<=3*1024**2);
 }finally{t.diagnostic(JSON.stringify({purpose:'BOUND_STARTUP_NOT_PROVIDER_EXECUTION',observations}));}
});
test('actual session phase start charges its own allowance before the first provider attempt',async t=>{
 const f=await fixture(t),{session,SessionLogger}=await f.sessionWriters();f.bind();
 const logsDir=join(f.global,'runs/run/logs');fs.mkdirSync(logsDir,{recursive:true,mode:0o700});
 const path=session.initNdjsonLog('synthetic','test','enterprise-lifecycle',{logsDir});
 const logger=new SessionLogger(path,true),step={name:'design-architecture',personaDisplayName:'architect'};
 logger.onStepStart(step,1,'test');
 const before=f.read(),instruction='x'.repeat(1024**2);
 logger.onPhaseStart(step,1,'execute',instruction,{systemPrompt:'system',userInstruction:instruction},undefined,'design-architecture:1:1:1',1);
 const state=f.read(),grants=state.claims.slice(before.claims.length).filter(c=>c.write);
 assert(grants.length>0);assert(grants.every(c=>c.phase===1&&c.iteration===1));
 assert.equal(state.claims.filter(c=>c.class==='provider'&&c.scope==='public'&&c.phase===0).reduce((s,c)=>s+c.bytes,0),
  before.claims.filter(c=>c.class==='provider'&&c.scope==='public'&&c.phase===0).reduce((s,c)=>s+c.bytes,0));
 assert.equal(JSON.parse(fs.readFileSync(path,'utf8').trim().split('\n').at(-1)).instruction,instruction);
 f.owner.quotaBeginProviderAttempt();f.owner.quotaEndProviderAttempt();
 assert(f.read().claims.some(c=>c.kind==='provider-call'&&c.phase===1&&c.iteration===1));f.owner.assertQuotaHealthy();
});
test('phase allowances require the exact durable step and actual phase identity',async t=>{
 for(const fault of ['missing-step','step','iteration','stack','workflow','phase','name','execution','sequence'])await t.test(fault,async t=>{
  const f=await fixture(t),{session,SessionLogger}=await f.sessionWriters();f.bind();
  const logsDir=join(f.global,'runs/run/logs');fs.mkdirSync(logsDir,{recursive:true,mode:0o700});
  const path=session.initNdjsonLog('synthetic','test','enterprise-lifecycle',{logsDir});
  const logger=new SessionLogger(path,true),step={name:'design',personaDisplayName:'architect'};
  if(fault!=='missing-step')logger.onStepStart(step,1,'test');
  const record={type:'phase_start',step:'design',iteration:1,phase:1,phaseName:'execute',phaseExecutionId:'design:1:1:1'};
  if(fault==='step')record.step='other';if(fault==='iteration')record.iteration=2;
  if(fault==='stack')record.stack=[];if(fault==='workflow')record.workflow='other';
  if(fault==='phase')record.phase=4;if(fault==='name')record.phaseName='report';
  if(fault==='execution')record.phaseExecutionId='other:1:1:1';if(fault==='sequence')record.phaseExecutionId='design:1:1:0';
  const before=f.read(),raw=fs.readFileSync(path);
  assert.throws(()=>session.appendNdjsonLine(path,record),/quota phase/);
  assert.deepEqual(f.read(),before);assert.deepEqual(fs.readFileSync(path),raw);
  assert.throws(()=>f.owner.quotaBeginProviderAttempt(),/quota phase/);
 });
});
test('report and judge starts use their own grants and secondary logs cannot introduce phases',async t=>{
 const f=await fixture(t),{session,SessionLogger}=await f.sessionWriters();f.bind();
 const logsDir=join(f.global,'runs/run/logs');fs.mkdirSync(logsDir,{recursive:true,mode:0o700});
 const path=session.initNdjsonLog('synthetic','test','enterprise-lifecycle',{logsDir});
 const logger=new SessionLogger(path,true),step={name:'design',personaDisplayName:'architect'};
 logger.onStepStart(step,1,'test');
 for(const phase of [1,2,3]){
  const before=f.read().claims.length;
  logger.onPhaseStart(step,phase,['execute','report','judge'][phase-1],'instruction',{systemPrompt:'system',userInstruction:'instruction'},undefined,`design:1:${phase}:1`,1);
  assert(f.read().claims.slice(before).filter(c=>c.write).every(c=>c.phase===phase));
  f.owner.quotaBeginProviderAttempt();f.owner.quotaEndProviderAttempt();
 }
 const secondary=join(logsDir,'synthetic-prompts.jsonl'),before=f.read().claims.length;
 session.appendNdjsonLine(secondary,{type:'phase_start',step:'fake',iteration:236,phase:1});
 assert(f.read().claims.slice(before).filter(c=>c.write).every(c=>c.iteration===1&&c.phase===3));
 f.owner.assertQuotaHealthy();
});
test('failed phase publication stays charged and cannot authorize a provider call',async t=>{
 const f=await fixture(t),{session,SessionLogger}=await f.sessionWriters();f.bind();
 const logsDir=join(f.global,'runs/run/logs');fs.mkdirSync(logsDir,{recursive:true,mode:0o700});
 const path=session.initNdjsonLog('synthetic','test','enterprise-lifecycle',{logsDir});
 const logger=new SessionLogger(path,true),step={name:'design',personaDisplayName:'architect'};
 logger.onStepStart(step,1,'test');const append=fs.appendFileSync,error=Error('injected phase write failure');
 const mock=t.mock.method(fs,'appendFileSync',(target,data,...args)=>{append(target,data,...args);throw error;});syncBuiltinESMExports();
 try{assert.throws(()=>logger.onPhaseStart(step,1,'execute','instruction',{systemPrompt:'system',userInstruction:'instruction'},undefined,'design:1:1:1',1),e=>e===error);}
 finally{mock.mock.restore();syncBuiltinESMExports();}
 assert.equal(f.read().claims.at(-1).state,'FAILED');assert(f.read().claims.some(c=>c.write&&c.phase===1));
 const before=f.read();assert.throws(()=>f.owner.quotaBeginProviderAttempt(),e=>e===error);assert.deepEqual(f.read(),before);
 assert(!before.claims.some(c=>c.kind==='provider-call'));
});
test('complete owner binding reserves storage and publishes its public record',async t=>{
 const f=await fixture(t);f.bind();f.owner.assertQuotaHealthy();
 assert(f.read().claims.some(c=>c.id==='persistent:metadata'));
 assert(fs.existsSync(join(f.domains.diagnostic.path,'failure-reserve-abcdef')));
 assert(fs.existsSync(join(f.global,'events/quota-abcdef.json')));
 assert.throws(f.bind,/already bound/);
});
test('bound owner publishes only its exact runtime through the source store and fences rejection',async t=>{
 const f=await fixture(t);f.bind();
 const path=join(f.global,'events/runtime-abcdef.json');
 const record={schemaVersion:1,purpose:'CENTRAL_EXECUTION_RUNTIME',stateId:'s',taskId:'t',generation:1,
  executionId:'abcdef',runId:'run',project:f.project,global:f.global,pid:process.pid,
  processIdentity:{testOnly:true},runtime:{testOnly:true}};
 const raw=JSON.stringify(encodeRuntimeRecord(record))+'\n',before=f.read();
 assert.equal(f.owner.quotaOwnerRuntimeRecord(path,raw),true);
 assert.deepEqual(decodeRuntimeRecord(JSON.parse(fs.readFileSync(path))),record);
 const after=f.read();assert.equal(after.used.provider,before.used.provider);
 assert(after.used.source>before.used.source);
 assert(after.claims.some(c=>c.scope==='runtime'&&c.class==='source'&&c.object?.path===path));
 f.owner.assertQuotaHealthy();
 assert.equal(f.owner.quotaOwnerRuntimeRecord(path,raw),true);assert.deepEqual(f.read(),after);
 const wrong=JSON.stringify(encodeRuntimeRecord({...record,runtime:{other:true}}));
 const snapshot=f.snapshot();assert.throws(()=>f.owner.quotaOwnerRuntimeRecord(path,wrong),/executing manifest/);
 assert.deepEqual(f.snapshot(),snapshot);assert.deepEqual(f.read(),after);
 assert.throws(()=>f.owner.assertQuotaHealthy(),/executing manifest/);
});
test('unbound runtime publication leaves legacy storage to its caller',async t=>{
 const f=await fixture(t),before=f.snapshot();
 assert.equal(f.owner.quotaOwnerRuntimeRecord(join(f.global,'events/runtime-abcdef.json'),'{}'),false);
 assert.deepEqual(f.snapshot(),before);
});
test('missing archive fails before the first write and can be corrected without resetting authority',async t=>{
 const f=await fixture(t);f.adapter.setTarget(null);const before=f.snapshot();
 assert.throws(f.bind,/admitted archive/);assert.deepEqual(f.snapshot(),before);assert.equal(f.read().sequence,0);
 f.adapter.setTarget(f.target);f.bind();f.owner.assertQuotaHealthy();
});
test('invalid archive and changed capacity refuse without startup mutation',async t=>{
 for(const fault of ['shared','exposed','unknown','capacity'])await t.test(fault,async t=>{
  const f=await fixture(t);
  if(fault==='shared')f.adapter.setTarget({...f.target,domain:{...f.target.domain,device:f.domains.source.device}});
  if(fault==='exposed')f.adapter.setTarget({...f.target,domain:{...f.target.domain,path:join(f.project,'exposed')}});
  if(fault==='unknown')fs.writeFileSync(join(f.target.directory,'unknown'),'retained');
  if(fault==='capacity')f.adapter.failCapacity();
  const before=f.snapshot();assert.throws(f.bind);assert.deepEqual(f.snapshot(),before);
 });
});
test('existing same-execution history is refused before startup without erasing it',async t=>{
 const f=await fixture(t);f.reserve({id:'old',iteration:1,kind:'bytes',class:'diagnostic',bytes:1,objects:1});
 const before=f.snapshot();assert.throws(f.bind,/reviewed continuation/);assert.deepEqual(f.snapshot(),before);assert.equal(f.read().sequence,1);
});
test('other workflows and historical enterprise plans keep their original dispatch',async t=>{
 const f=await fixture(t);f.adapter.setTarget(null);
 const before=f.snapshot();f.bind({workflow:'other'});assert.deepEqual(f.snapshot(),before);
 fs.writeFileSync(join(f.project,'work/enterprise/plan.json'),JSON.stringify({entryMode:'historical'}));
 const historical=f.snapshot();f.bind();assert.deepEqual(f.snapshot(),historical);assert.equal(f.read().sequence,0);
});
test('unreserved class mount refuses before startup and after binding without additional writes',async t=>{
 const f=await fixture(t),changed=structuredClone(f.ledger);
 changed.reservations=changed.reservations.filter(r=>r.id!=='provider');f.adapter.setLedger(changed);
 const before=f.snapshot();assert.throws(f.bind,/provider reservation absent/);assert.deepEqual(f.snapshot(),before);
 f.adapter.setLedger(f.ledger);f.bind();f.owner.assertQuotaHealthy();
 f.adapter.setLedger(changed);const bound=f.snapshot();
 assert.throws(()=>f.owner.assertQuotaHealthy(),/provider reservation absent/);assert.deepEqual(f.snapshot(),bound);
});
test('owner publication rechecks every live mount between provider or gate calls',async t=>{
 for(const role of ['source','metadata','provider','scratch','output','diagnostic'])await t.test(role,async t=>{
  const f=await fixture(t);f.bind();f.owner.assertQuotaHealthy();
  const output=join(f.global,'events/probe.json'),prior=f.read();
  f.mountDevices.set(f.domains[role].path,9999);
  const before=f.snapshot();
  assert.throws(()=>f.owner.quotaOwnerRecord(output,'{}'),/device changed/);
  assert.deepEqual(f.snapshot(),before);assert.deepEqual(f.read(),prior);assert(!fs.existsSync(output));
 });
});
test('fresh runtime accepts absent or empty preparation without writes or environment changes',async t=>{
 const f=await fixture(t);f.bind();const before=f.snapshot(),env={...process.env};
 for(const runtime of [undefined,{}, {prepare:[]}])assert.equal(f.preparation.prepareRuntimeEnvironment(f.project,runtime),undefined);
 assert.deepEqual(f.snapshot(),before);assert.deepEqual({...process.env},env);f.owner.assertQuotaHealthy();
});
test('fresh runtime refuses preset, custom and malformed preparation before side effects',async t=>{
 for(const prepare of [['node'],['gradle'],['./write-outside.sh'],['/tmp/write-outside.sh'],'node',null])await t.test(JSON.stringify(prepare),async t=>{
  const f=await fixture(t);f.bind();const before=f.snapshot(),env={...process.env};
  assert.throws(()=>f.preparation.prepareRuntimeEnvironment(f.project,{prepare}),/runtime.prepare is not qualified/);
  assert.deepEqual(f.snapshot(),before);assert.deepEqual({...process.env},env);
  assert.throws(()=>f.owner.assertQuotaHealthy(),/runtime.prepare is not qualified/);
  assert(!fs.existsSync(join(f.project,'.takt/.runtime')));
 });
});
test('legacy dispatch does not apply the fresh runtime preparation restriction',async t=>{
 const f=await fixture(t);f.bind({workflow:'other'});
 assert.doesNotThrow(()=>f.owner.assertQuotaRuntimePreparation({prepare:['node']}));
 assert.equal(f.preparation.prepareRuntimeEnvironment(f.project,undefined),undefined);
});
test('unbound legacy preparation still runs its real shell hook and writes its environment file',async t=>{
 const f=await fixture(t),cwd=join(f.root,'legacy'),temporary=join(f.root,'legacy-tmp');
 fs.mkdirSync(cwd,{mode:0o700});fs.mkdirSync(temporary,{mode:0o700});
 fs.writeFileSync(join(cwd,'prepare.sh'),"printf 'TAKT_PREPARATION_FIXTURE=executed\\n'\n");
 const env={...process.env},realpath=fs.realpathSync;
 // Keep the legacy /tmp layout inside this owned disposable fixture.
 const redirect=t.mock.method(fs,'realpathSync',(path,...args)=>path==='/tmp'?temporary:realpath(path,...args));
 syncBuiltinESMExports();
 try{
  const result=f.preparation.prepareRuntimeEnvironment(cwd,{prepare:['./prepare.sh']});
  assert.equal(result.injectedEnv.TAKT_PREPARATION_FIXTURE,'executed');
  assert.equal(process.env.TAKT_PREPARATION_FIXTURE,'executed');
  assert.match(fs.readFileSync(result.envFile,'utf8'),/export TAKT_PREPARATION_FIXTURE='executed'/);
  assert(result.injectedEnv.TMPDIR.startsWith(temporary+'/'));
 }finally{
  redirect.mock.restore();syncBuiltinESMExports();
  for(const key of Object.keys(process.env))if(!(key in env))delete process.env[key];
  Object.assign(process.env,env);
 }
});
