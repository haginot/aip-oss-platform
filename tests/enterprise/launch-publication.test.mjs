// Real HTTP and filesystem operations; authority is a labeled isolated fixture.
// These tests do not register a TAKT project or create actual enterprise approval.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {hash,confined} from '../../scripts/enterprise/evidence.mjs';
import {present,publishExclusive,encode} from '../../scripts/enterprise/product-transaction.mjs';
import {localUiOrigin,launchIntent,launchRegistration,launchRegistrationPath,readLaunchRegistration,matchLaunchObservation} from '../../scripts/enterprise/launch-reconcile.mjs';
import {readLaunchResponse} from '../../scripts/enterprise/launch-response.mjs';
import * as bootstrap from '../../scripts/enterprise/fresh-bootstrap.mjs';
// No alternate production API accepts a verifier. Evaluate the exact private
// function bytes with the real I/O dependencies and isolated fixture authority.
const source=fs.readFileSync(new URL('../../scripts/enterprise/fresh-bootstrap.mjs',import.meta.url),'utf8');
const start=source.indexOf('async function publishFreshLaunch('),end=source.indexOf('function preparedLaunchVerifier(',start);
assert(start>=0&&end>start);assert.equal(source.indexOf('async function publishFreshLaunch(',start+1),-1);
assert.equal(Object.hasOwn(bootstrap,'publishFreshLaunch'),false);
const launchIntentPath='evidence/fresh-launch-intent.json';
const publishFreshLaunch=new Function('assert','fs','hash','confined','present','publishExclusive','encode','localUiOrigin','launchIntent','launchIntentPath','readLaunchResponse','matchLaunchObservation','launchRegistration','launchRegistrationPath','readLaunchRegistration',
 'return ('+source.slice(start,end).trim()+');')(assert,fs,hash,confined,present,publishExclusive,encode,localUiOrigin,launchIntent,launchIntentPath,readLaunchResponse,matchLaunchObservation,launchRegistration,launchRegistrationPath,readLaunchRegistration);
async function fixture(t,hook=()=>{}){
 const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'launch-publication-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(join(root,'evidence'));
 const source=join(root,'source'),authority=join(root,'authority');
 fs.writeFileSync(source,'fixture source');fs.writeFileSync(authority,'fixture authority');
 const stat=fs.statSync(root),project={id:hash(root),locationId:hash(root),stateId:'11111111-1111-4111-8111-111111111111',
  projectDirectory:root,canonicalDirectory:root,available:true,fingerprint:{dev:stat.dev,ino:stat.ino}};
 const requests=[],checks=[],tasks=[];
 const server=createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;
  const row={method:req.method,path:req.url,body:raw?JSON.parse(raw):null};requests.push(row);
  res.setHeader('content-type','application/json');
  if(await hook({root,source,authority,row,res,project,tasks})===false)return;
  if(req.url==='/api/session')res.end(JSON.stringify({token:'isolated-test-token'}));
  else if(req.url==='/api/projects')res.end(JSON.stringify(req.method==='GET'?{projects:[],warnings:[]}:project));
  else if(req.url.startsWith('/api/fresh-launch-state?'))res.end(JSON.stringify({schemaVersion:1,purpose:'FRESH_LAUNCH_STATE_READ_ONLY',project,tasks}));
  else if(req.url==='/api/tasks'){
   tasks.push({taskId:'fixture-task',task:row.body.prompt,workflow:row.body.workflow,worktree:row.body.worktree,
    autoPr:row.body.autoPr,draftPr:row.body.draftPr,status:'starting',runIds:['fixture-run']});
   res.end(JSON.stringify({pid:12345,disposition:'started',mode:'run'}));
  }
  else{res.writeHead(404);res.end('{}');}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
 const verify=async raw=>{
  checks.push(raw);
  assert.equal(fs.readFileSync(source,'utf8'),'fixture source','source changed');
  assert.equal(fs.readFileSync(authority,'utf8'),'fixture authority','authority changed');
  if(raw!==null)assert.deepEqual(fs.readFileSync(join(root,launchIntentPath)),raw);
 };
 const origin='http://127.0.0.1:'+server.address().port;
 return {root,project,requests,checks,verify,run:()=>publishFreshLaunch(root,origin,hash('prepared fixture'),verify)};
}
test('launch requires post-submission observation and preserves actual failed task status',async t=>{
 const f=await fixture(t,({row,tasks})=>{if(row.path.startsWith('/api/fresh-launch-state?')&&tasks.length)tasks[0].status='failed';});
 const result=await f.run();assert.equal(result.observation?.observedTaskStatus,'failed');
 assert.equal(result.observation.authority,'NONE');assert.equal(result.observation.resubmitAllowed,false);
 assert.equal(result.observation.taskId,'fixture-task');
});
test('registration is durable before task submission and survives a lost task response',async t=>{
 let binding;
 const f=await fixture(t,({row,res,root,project})=>{
  if(row.path==='/api/tasks'){
   if(fs.existsSync(join(root,'evidence/fresh-launch-registration.json')))binding=JSON.parse(fs.readFileSync(join(root,'evidence/fresh-launch-registration.json')));
   res.destroy();return false;
  }
 });
 await assert.rejects(f.run());assert(binding,'registration not persisted before POST');
 assert.equal(binding.intentSha256,hash(fs.readFileSync(join(f.root,launchIntentPath))));
 assert.deepEqual(binding.project,f.project);
 assert.equal(f.requests.filter(r=>r.path==='/api/tasks').length,1);
 assert(!fs.existsSync(join(f.root,'evidence/fresh-launch-result.json')));
});
test('changed or lost registration binding refuses task submission and preserves the intent',async t=>{
 for(const kind of ['changed','missing','hardlink','lost-state-response'])await t.test(kind,async t=>{
  const f=await fixture(t,({row,res,root})=>{
   if(row.path.startsWith('/api/fresh-launch-state?')){
    const path=join(root,launchRegistrationPath);
    if(kind==='changed')fs.writeFileSync(path,'{}');
    if(kind==='missing')fs.unlinkSync(path);
    if(kind==='hardlink')fs.linkSync(path,join(root,'registration-alias'));
    if(kind==='lost-state-response'){res.destroy();return false;}
   }
  });
  await assert.rejects(f.run());assert(!f.requests.some(r=>r.path==='/api/tasks'));
  assert(fs.existsSync(join(f.root,launchIntentPath)));
  assert(!fs.existsSync(join(f.root,'evidence/fresh-launch-result.json')));
  const count=f.requests.length;await assert.rejects(f.run(),/reconcile/);assert.equal(f.requests.length,count);
 });
});
test('a new CLI process reconciles a lost task response against the persisted registration',async t=>{
 let submitted=false;
 const f=await fixture(t,({row,res,project,tasks})=>{
  if(submitted&&row.method==='GET'&&row.path==='/api/projects'){
   res.end(JSON.stringify({projects:[project],warnings:[]}));return false;
  }
  if(row.path==='/api/tasks'){
   submitted=true;tasks.push({taskId:'fixture-task',task:row.body.prompt,workflow:row.body.workflow,
    worktree:false,autoPr:false,draftPr:false,status:'failed',runIds:['fixture-run']});
   res.destroy();return false;
  }
 });
 fs.mkdirSync(join(f.root,'evidence/fresh-release'));
 fs.writeFileSync(join(f.root,'evidence/fresh-release/prepared.json'),'prepared fixture');
 await assert.rejects(f.run());
 const paths=[launchIntentPath,launchRegistrationPath],before=paths.map(p=>fs.readFileSync(join(f.root,p)));
 const origin=JSON.parse(before[0]).origin;
 const command=()=>promisify(execFile)(process.execPath,[fileURLToPath(new URL('../../scripts/enterprise/fresh-bootstrap.mjs',import.meta.url)),
  'reconcile',f.root,origin],{timeout:15000,maxBuffer:64*1024,env:{HOME:process.env.HOME,TMPDIR:tmpdir(),PATH:process.env.PATH}});
 const result=JSON.parse((await command()).stdout);
 assert.equal(result.observedTaskStatus,'failed');assert.equal(result.authority,'NONE');assert.equal(result.resubmitAllowed,false);
 f.project.stateId='22222222-2222-4222-8222-222222222222';
 await assert.rejects(command(),e=>e.code===1&&/persisted registration differs/.test(e.stderr));
 assert.equal(f.requests.filter(r=>r.path==='/api/tasks').length,1);
 assert.deepEqual(paths.map(p=>fs.readFileSync(join(f.root,p))),before);
 assert(!fs.existsSync(join(f.root,'evidence/fresh-launch-result.json')));
});
test('unconfirmed or conflicting task submission retains intent without result or retry',async t=>{
 for(const kind of ['empty','workflow','prompt','flags','duplicate','project','status','run-ids','intent','lost','redirect','oversize'])await t.test(kind,async t=>{
  const f=await fixture(t,({row,res,tasks,project,root})=>{
   if(!row.path.startsWith('/api/fresh-launch-state?')||!tasks.length)return;
   const state={schemaVersion:1,purpose:'FRESH_LAUNCH_STATE_READ_ONLY',project:{...project},tasks:structuredClone(tasks)};
   if(kind==='lost'){res.destroy();return false;}
   if(kind==='redirect'){res.writeHead(307,{location:'/other'});res.end();return false;}
   if(kind==='oversize')state.padding='x'.repeat(1024**2);
   if(kind==='empty')state.tasks=[];
   if(kind==='workflow')state.tasks[0].workflow='platform-lifecycle';
   if(kind==='prompt')state.tasks[0].task='foreign prompt';
   if(kind==='flags')state.tasks[0].autoPr=true;
   if(kind==='duplicate')state.tasks.push({...state.tasks[0],taskId:'foreign'});
   if(kind==='project')state.project.stateId='22222222-2222-4222-8222-222222222222';
   if(kind==='status')state.tasks[0].status='invented-success';
   if(kind==='run-ids')state.tasks[0].runIds=['duplicate','duplicate'];
   if(kind==='intent')fs.writeFileSync(join(root,launchIntentPath),'replaced');
   res.end(JSON.stringify(state));return false;
  });
  await assert.rejects(f.run());
  assert(fs.existsSync(join(f.root,launchIntentPath)));assert(!fs.existsSync(join(f.root,'evidence/fresh-launch-result.json')));
  assert.equal(f.requests.filter(r=>r.path==='/api/tasks').length,1);
  const count=f.requests.length;await assert.rejects(f.run(),/reconcile/);assert.equal(f.requests.length,count);
 });
});
test('malformed or reused launch acknowledgement cannot publish a confirmed result',async t=>{
 for(const body of [{},{pid:0,disposition:'started',mode:'run'},{pid:123,disposition:'reused',mode:'run'},{pid:123,disposition:'started',mode:'watch'}])await t.test(JSON.stringify(body),async t=>{
  const f=await fixture(t,({row,res})=>{if(row.path==='/api/tasks'){res.end(JSON.stringify(body));return false;}});
  await assert.rejects(f.run(),/acknowledgement/);assert(!fs.existsSync(join(f.root,'evidence/fresh-launch-result.json')));
  assert(fs.existsSync(join(f.root,launchIntentPath)));
 });
});
test('launch rechecks after session and before each POST, with one durable intent and literal task',async t=>{
 const f=await fixture(t);const result=await f.run();
 assert.equal(result.observation.taskId,'fixture-task');assert.deepEqual(result.task,{pid:12345,disposition:'started',mode:'run'});assert.equal(f.checks.length,9);
 assert.deepEqual(f.checks.slice(0,4),[null,null,null,null]);for(const check of f.checks.slice(4))assert.deepEqual(check,f.checks[4]);
 assert.deepEqual(f.requests.map(r=>[r.method,r.path]),[['GET','/api/projects'],['GET','/api/session'],['GET','/api/projects'],['POST','/api/projects'],['GET','/api/fresh-launch-state?project='+hash(f.root)],['POST','/api/tasks'],['GET','/api/fresh-launch-state?project='+hash(f.root)]]);
 const intent=JSON.parse(fs.readFileSync(join(f.root,launchIntentPath)));
 assert.deepEqual(f.requests[5].body,{projectId:hash(f.root),workflow:'enterprise-lifecycle',prompt:intent.prompt,worktree:false,autoPr:false,draftPr:false});
 const stored=fs.readFileSync(join(f.root,'evidence/fresh-launch-result.json'),'utf8');
 assert(!stored.includes('isolated-test-token'));assert.equal(JSON.parse(stored).intentSha256,hash(f.checks[4]));
 await assert.rejects(f.run(),/reconcile/);assert.equal(f.requests.length,7);
});
test('changed source or authority during session response rejects before any intent or POST',async t=>{
 for(const field of ['source','authority'])await t.test(field,async t=>{
  const f=await fixture(t,args=>{if(args.row.path==='/api/session')fs.writeFileSync(args[field],'changed');});
  await assert.rejects(f.run(),/changed/);
  assert.equal(f.requests.length,2);assert(f.requests.every(r=>r.method==='GET'));assert(!fs.existsSync(join(f.root,launchIntentPath)));
 });
});
test('revocation during registration retains intent and prevents task creation and retry',async t=>{
 for(const field of ['source','authority','intent'])await t.test(field,async t=>{
  const f=await fixture(t,args=>{
   if(args.row.method==='POST'&&args.row.path==='/api/projects')fs.writeFileSync(field==='intent'?join(args.root,launchIntentPath):args[field],'changed');
  });
  await assert.rejects(f.run(),/changed|publication/);
  assert.deepEqual(f.requests.filter(r=>r.method==='POST').map(r=>r.path),['/api/projects']);
  assert(fs.existsSync(join(f.root,launchIntentPath)));assert(!fs.existsSync(join(f.root,'evidence/fresh-launch-result.json')));
  await assert.rejects(f.run(),/reconcile/);assert.equal(f.requests.length,4);
 });
});
test('lost registration or task response never causes automatic POST retry',async t=>{
 for(const lost of ['/api/projects','/api/tasks'])await t.test(lost,async t=>{
  const f=await fixture(t,({row,res})=>{if(row.method==='POST'&&row.path===lost){res.destroy();return false;}});
  await assert.rejects(f.run());
  const count=f.requests.length;assert.equal(f.requests.filter(r=>r.method==='POST'&&r.path===lost).length,1);
  assert(fs.existsSync(join(f.root,launchIntentPath)));assert(!fs.existsSync(join(f.root,'evidence/fresh-launch-result.json')));
  await assert.rejects(f.run(),/reconcile/);assert.equal(f.requests.length,count);
 });
});
test('parallel launch calls cannot publish two intents or duplicate a task',async t=>{
 const f=await fixture(t);const results=await Promise.allSettled([f.run(),f.run()]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 assert.equal(f.requests.filter(r=>r.method==='POST'&&r.path==='/api/projects').length,1);
 assert.equal(f.requests.filter(r=>r.path==='/api/tasks').length,1);
});
test('actual task response is retained when the started task changes source',async t=>{
 const f=await fixture(t,({row,source})=>{if(row.path==='/api/tasks')fs.writeFileSync(source,'task is executing');});
 assert.equal((await f.run()).observation.observedTaskStatus,'starting');
 assert.equal(JSON.parse(fs.readFileSync(join(f.root,'evidence/fresh-launch-result.json'))).observation.observedTaskStatus,'starting');
});
test('existing or ambiguous registration refuses before intent and registration POST',async t=>{
 for(const kind of ['existing','unavailable','alias','warning','malformed'])await t.test(kind,async t=>{
  const f=await fixture(t,({root,row,res})=>{
   if(row.method==='GET'&&row.path==='/api/projects'){
    const st=fs.statSync(root);
    const projects=kind==='alias'?[{id:'old',projectDirectory:'/old-name',fingerprint:{dev:st.dev,ino:st.ino}}]
     :kind==='existing'||kind==='unavailable'?[{id:'old',projectDirectory:root,available:kind==='existing'}]:[];
    res.end(JSON.stringify(kind==='malformed'?{}:{projects,warnings:kind==='warning'?['unreadable registration']:[]}));return false;
   }
  });
  await assert.rejects(f.run(),/registration|registry/);
  assert(f.requests.every(r=>r.method==='GET'));
  assert(!fs.existsSync(join(f.root,launchIntentPath)));
 });
});
test('registration response for another project cannot create a task',async t=>{
 const f=await fixture(t,({row,res})=>{
  if(row.method==='POST'&&row.path==='/api/projects'){
   res.end(JSON.stringify({id:'foreign',stateId:'foreign',locationId:'foreign',projectDirectory:'/another-project',available:true}));return false;
  }
 });
 await assert.rejects(f.run(),/registration/);
 assert(!f.requests.some(r=>r.path==='/api/tasks'));
});
test('registration appearing during session request refuses without local publication or POST',async t=>{
 let sessionSeen=false;
 const f=await fixture(t,({root,row,res})=>{
  if(row.path==='/api/session')sessionSeen=true;
  if(row.method==='GET'&&row.path==='/api/projects'&&sessionSeen){
   res.end(JSON.stringify({projects:[{id:hash(root),projectDirectory:root}],warnings:[]}));return false;
  }
 });
 await assert.rejects(f.run(),/existing registration/);
 assert(f.requests.every(r=>r.method==='GET'));assert(!fs.existsSync(join(f.root,launchIntentPath)));
});
test('changed registration and existing task history retain intent without creating or retrying a task',async t=>{
 for(const kind of ['state','directory','schema','tasks','missing-tasks'])await t.test(kind,async t=>{
  const f=await fixture(t,({root,row,res})=>{
   if(row.path.startsWith('/api/fresh-launch-state?')){
    const project={id:hash(root),locationId:hash(root),stateId:'11111111-1111-4111-8111-111111111111',projectDirectory:root};
    const state={schemaVersion:1,purpose:'FRESH_LAUNCH_STATE_READ_ONLY',project,tasks:[]};
    if(kind==='state')project.stateId='22222222-2222-4222-8222-222222222222';
    if(kind==='directory')project.projectDirectory='/old-project';
    if(kind==='schema')state.schemaVersion=2;
    if(kind==='tasks')state.tasks=[{taskId:'old-pending',workflow:'platform-lifecycle',status:'pending'}];
    if(kind==='missing-tasks')delete state.tasks;
    res.end(JSON.stringify(state));return false;
   }
  });
  await assert.rejects(f.run(),/registration/);
  assert(fs.existsSync(join(f.root,launchIntentPath)));assert(!f.requests.some(r=>r.path==='/api/tasks'));
  const count=f.requests.length;await assert.rejects(f.run(),/reconcile/);assert.equal(f.requests.length,count);
 });
});
test('redirects cannot forward session or mutation requests to another endpoint',async t=>{
 for(const target of ['discovery','session','registration','state','task'])await t.test(target,async t=>{
  const f=await fixture(t,({row,res})=>{
   const selected=target==='discovery'?row.method==='GET'&&row.path==='/api/projects'
    :target==='session'?row.path==='/api/session'
    :target==='registration'?row.method==='POST'&&row.path==='/api/projects'
    :target==='state'?row.path.startsWith('/api/fresh-launch-state?'):row.path==='/api/tasks';
   if(selected){res.writeHead(307,{location:'/redirected'});res.end();return false;}
  });
  await assert.rejects(f.run(),/fetch failed/);
  assert(!f.requests.some(r=>r.path==='/redirected'));
  if(['discovery','session'].includes(target))assert(!fs.existsSync(join(f.root,launchIntentPath)));
  else{const count=f.requests.length;await assert.rejects(f.run(),/reconcile/);assert.equal(f.requests.length,count);}
 });
});
test('oversized HTTP responses cannot publish a result or trigger a POST retry',async t=>{
 for(const target of ['discovery','session','registration','state','task'])await t.test(target,async t=>{
  const f=await fixture(t,({root,row,res})=>{
   const selected=target==='discovery'?row.method==='GET'&&row.path==='/api/projects'
    :target==='session'?row.path==='/api/session'
    :target==='registration'?row.method==='POST'&&row.path==='/api/projects'
    :target==='state'?row.path.startsWith('/api/fresh-launch-state?'):row.path==='/api/tasks';
   if(!selected)return;
   const st=fs.statSync(root),project={id:hash(root),locationId:hash(root),stateId:'11111111-1111-4111-8111-111111111111',
    projectDirectory:root,canonicalDirectory:root,available:true,fingerprint:{dev:st.dev,ino:st.ino}};
   const body=target==='discovery'?{projects:[],warnings:[]}:target==='session'?{token:'fixture-token'}
    :target==='registration'?project:target==='state'?{schemaVersion:1,purpose:'FRESH_LAUNCH_STATE_READ_ONLY',project,tasks:[]}
    :{taskId:'fixture-task',status:'queued'};
   res.end(JSON.stringify({...body,padding:'x'.repeat(1024**2)}));return false;
  });
  await assert.rejects(f.run(),/response.*limit/);
  assert(!fs.existsSync(join(f.root,'evidence/fresh-launch-result.json')));
  if(['discovery','session'].includes(target))assert(!fs.existsSync(join(f.root,launchIntentPath)));
  else {const count=f.requests.length;await assert.rejects(f.run(),/reconcile/);assert.equal(f.requests.length,count);}
 });
});
