import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {launchIntent,launchRegistration,matchLaunchObservation,localUiOrigin,reconcileFreshLaunch} from '../../scripts/enterprise/launch-reconcile.mjs';
import {hash} from '../../scripts/enterprise/evidence.mjs';
const fixture=()=>{const intent=launchIntent('/unit/fresh-project','a'.repeat(64),'http://127.0.0.1:3000');return {intent,state:{schemaVersion:1,purpose:'FRESH_LAUNCH_STATE_READ_ONLY',project:{projectDirectory:intent.project},tasks:[{taskId:'unit-task',task:intent.prompt,workflow:intent.workflow,worktree:false,autoPr:false,draftPr:false,status:'failed',runIds:['unit-run']}]}};};
test('lost launch response identifies the exact nonce without turning a failed task into acceptance or retry permission',()=>{
 const {intent,state}=fixture(),result=matchLaunchObservation(intent,state);
 assert.equal(result.status,'LAUNCH_OBSERVED_NOT_ACCEPTANCE');assert.equal(result.observedTaskStatus,'failed');
 assert.equal(result.authority,'NONE');assert.equal(result.resubmitAllowed,false);
 state.tasks=[];assert.equal(matchLaunchObservation(intent,state).status,'REGISTERED_WITHOUT_TASK_RECONCILIATION_REQUIRED');
});
test('reconciliation client uses only GETs, preserves failed status and rejects changed preparation (isolated HTTP fixture)',async t=>{
 const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'launch-reconcile-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(join(root,'evidence/fresh-release'),{recursive:true});
 const prepared=join(root,'evidence/fresh-release/prepared.json');fs.writeFileSync(prepared,'unit prepared manifest');
 const stat=fs.statSync(root),project={id:hash(root),stateId:'11111111-1111-4111-8111-111111111111',locationId:hash(root),
  projectDirectory:root,canonicalDirectory:root,available:true,fingerprint:{dev:stat.dev,ino:stat.ino}};
 const requests=[];let intent,change=false;
 const server=createServer((req,res)=>{
  requests.push({method:req.method,url:req.url});res.setHeader('content-type','application/json');
  if(req.method!=='GET'){res.writeHead(405);res.end('{}');return;}
  if(req.url==='/api/projects'){res.end(JSON.stringify({projects:[project],warnings:[]}));return;}
  if(req.url==='/api/fresh-launch-state?project='+project.id){
   if(change)fs.writeFileSync(prepared,'changed during observation');
   res.end(JSON.stringify({schemaVersion:1,purpose:'FRESH_LAUNCH_STATE_READ_ONLY',project,
    tasks:[{taskId:'unit-task',task:intent.prompt,workflow:intent.workflow,worktree:false,autoPr:false,draftPr:false,status:'failed',runIds:[]}]}));return;
  }
  res.writeHead(404);res.end('{}');
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
 const origin='http://127.0.0.1:'+server.address().port;
 intent=launchIntent(root,hash(fs.readFileSync(prepared)),origin);
 const intentPath=join(root,'evidence/fresh-launch-intent.json'),raw=JSON.stringify(intent);fs.writeFileSync(intentPath,raw);
 fs.writeFileSync(join(root,'evidence/fresh-launch-registration.json'),JSON.stringify(launchRegistration(raw,project)));
 const before=fs.statSync(intentPath);
 const result=await reconcileFreshLaunch(root,origin);
 assert.equal(result.observedTaskStatus,'failed');assert.equal(result.resubmitAllowed,false);assert.equal(result.authority,'NONE');
 assert.deepEqual(requests,[{method:'GET',url:'/api/projects'},{method:'GET',url:'/api/fresh-launch-state?project='+project.id},{method:'GET',url:'/api/projects'}]);
 assert.equal(fs.readFileSync(intentPath,'utf8'),raw);assert.equal(fs.statSync(intentPath).mtimeMs,before.mtimeMs);
 change=true;await assert.rejects(()=>reconcileFreshLaunch(root,origin),/prepared manifest changed during/);
 assert(requests.every(r=>r.method==='GET'));assert.equal(fs.readFileSync(intentPath,'utf8'),raw);
});
test('reconciliation refuses wrong project, old pending workflow, duplicate tasks, nonce substitution and PR flags',()=>{
 for(const mutate of [s=>s.project.projectDirectory='/old',s=>s.tasks[0].workflow='platform-lifecycle',s=>s.tasks.push({...s.tasks[0]}),s=>s.tasks[0].task='old prompt',s=>s.tasks[0].worktree=true,s=>s.tasks[0].autoPr=true,s=>s.tasks[0].draftPr=true]){
  const {intent,state}=fixture();mutate(state);assert.throws(()=>matchLaunchObservation(intent,state));
 }
 for(const url of ['https://remote.invalid','http://user@localhost','http://localhost/path','http://localhost/?q=x'])assert.throws(()=>localUiOrigin(url));
 assert.equal(localUiOrigin('http://127.0.0.1:3000').origin,'http://127.0.0.1:3000');
});

// Actual HTTP/filesystem observations, with no real registration or authority.
async function observationFixture(t,hook){
 const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'reconcile-boundary-')));
 fs.mkdirSync(join(root,'evidence/fresh-release'),{recursive:true});
 const prepared=join(root,'evidence/fresh-release/prepared.json'),intentPath=join(root,'evidence/fresh-launch-intent.json');
 fs.writeFileSync(prepared,'isolated prepared bytes');
 const stat=fs.statSync(root),project={id:hash(root),locationId:hash(root),stateId:'11111111-1111-4111-8111-111111111111',
  projectDirectory:root,canonicalDirectory:root,available:true,fingerprint:{dev:stat.dev,ino:stat.ino}};
 const requests=[];
 const server=createServer((req,res)=>{
  requests.push({method:req.method,url:req.url});res.setHeader('content-type','application/json');
  if(hook({req,res,root,project,prepared,intentPath})===false)return;
  if(req.url==='/api/projects')res.end(JSON.stringify({projects:[project],warnings:[]}));
  else if(req.url.startsWith('/api/fresh-launch-state?'))res.end(JSON.stringify({schemaVersion:1,purpose:'FRESH_LAUNCH_STATE_READ_ONLY',project,tasks:[]}));
  else {res.writeHead(404);res.end('{}');}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));fs.rmSync(root,{recursive:true,force:true});});
 const origin='http://127.0.0.1:'+server.address().port;
 fs.writeFileSync(intentPath,JSON.stringify(launchIntent(root,hash(fs.readFileSync(prepared)),origin)));
 fs.writeFileSync(join(root,'evidence/fresh-launch-registration.json'),JSON.stringify(launchRegistration(fs.readFileSync(intentPath),project)));
 return {root,project,prepared,intentPath,requests,origin,run:()=>reconcileFreshLaunch(root,origin)};
}
const invalidObservations=[
 ['missing status',{status:undefined}],['null status',{status:null}],['numeric status',{status:1}],
 ['unknown status',{status:'accepted'}],['display-only exceeded',{status:'exceeded'}],['display-only pr_failed',{status:'pr_failed'}],
 ['missing runs',{runIds:undefined}],['null runs',{runIds:null}],['string runs',{runIds:'unit-run'}],
 ['object runs',{runIds:{}}],['empty run ID',{runIds:['']}],['numeric run ID',{runIds:[1]}],
 ['duplicate run IDs',{runIds:['unit-run','unit-run']}]
];
test('observation matcher rejects malformed central task status and run IDs',async t=>{
 for(const [name,patch] of invalidObservations)await t.test(name,()=>{
  const {intent,state}=fixture();Object.assign(state.tasks[0],patch);
  assert.throws(()=>matchLaunchObservation(intent,state),/invalid observed task status|invalid observed run IDs/);
 });
});
test('reconcile CLI preserves all central task statuses and refuses malformed observations without writes',async t=>{
 let patch={};
 const f=await observationFixture(t,({req,res,project,intentPath})=>{
  if(req.url.startsWith('/api/fresh-launch-state?')){
   const intent=JSON.parse(fs.readFileSync(intentPath));
   res.end(JSON.stringify({schemaVersion:1,purpose:'FRESH_LAUNCH_STATE_READ_ONLY',project,tasks:[{
    taskId:'unit-task',task:intent.prompt,workflow:intent.workflow,worktree:false,autoPr:false,draftPr:false,
    status:'failed',runIds:['unit-run'],...patch}]}));return false;
  }
 });
 const files=[f.intentPath,f.prepared,join(f.root,'evidence/fresh-launch-registration.json')];
 const before=files.map(path=>({raw:fs.readFileSync(path),mtime:fs.statSync(path).mtimeMs}));
 const names=fs.readdirSync(join(f.root,'evidence'),{recursive:true}).sort();
 const cli=()=>promisify(execFile)(process.execPath,['scripts/enterprise/fresh-bootstrap.mjs','reconcile',f.root,f.origin],{
  cwd:new URL('../..',import.meta.url),env:{HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,PATH:process.env.PATH},timeout:15000,maxBuffer:64*1024});
 for(const status of ['pending','starting','running','completed','failed']){
  patch={status,runIds:status==='pending'?[]:['unit-run']};const {stdout,stderr}=await cli(),result=JSON.parse(stdout);
  assert.equal(stderr,'');assert.equal(result.observedTaskStatus,status);assert.deepEqual(result.runIds,patch.runIds);
  assert.equal(result.status,'LAUNCH_OBSERVED_NOT_ACCEPTANCE');assert.equal(result.authority,'NONE');assert.equal(result.resubmitAllowed,false);
 }
 for(const [name,value] of invalidObservations){
  patch=value;
  await assert.rejects(cli(),e=>e.code===1&&e.stdout===''&&/fresh-bootstrap: invalid observed task status|fresh-bootstrap: invalid observed run IDs/.test(e.stderr),name);
 }
 assert(f.requests.every(r=>r.method==='GET'));
 assert.deepEqual(fs.readdirSync(join(f.root,'evidence'),{recursive:true}).sort(),names);
 assert.deepEqual(files.map(path=>({raw:fs.readFileSync(path),mtime:fs.statSync(path).mtimeMs})),before);
});
test('no-registration observation rechecks both local inputs before returning',async t=>{
 for(const field of ['prepared','intentPath'])await t.test(field,async t=>{
  const f=await observationFixture(t,args=>{if(args.req.url==='/api/projects'){
   fs.writeFileSync(args[field],'changed during discovery');args.res.end(JSON.stringify({projects:[],warnings:[]}));return false;
  }});
  await assert.rejects(f.run(),/changed/);assert(f.requests.every(r=>r.method==='GET'));
 });
});
test('reconciliation does not follow discovery or state redirects',async t=>{
 for(const target of ['discovery','state'])await t.test(target,async t=>{
  const f=await observationFixture(t,({req,res})=>{
   if(target==='discovery'?req.url==='/api/projects':req.url.startsWith('/api/fresh-launch-state?')){
    res.writeHead(307,{location:'/redirected'});res.end();return false;
   }
   if(req.url==='/redirected'){res.end(JSON.stringify({projects:[],warnings:[]}));return false;}
  });
  await assert.rejects(f.run());assert(!f.requests.some(r=>r.url==='/redirected'));
 });
});
test('reconciliation refuses changed registration fingerprints and conflicting aliases',async t=>{
 for(const kind of ['fingerprint','id','canonical','alias'])await t.test(kind,async t=>{
  const f=await observationFixture(t,({req,res,project})=>{
   if(req.url==='/api/projects'){
    const p=structuredClone(project);if(kind==='fingerprint')p.fingerprint.ino++;
    if(kind==='id')p.id='foreign';if(kind==='canonical')p.canonicalDirectory='/old';
    const projects=kind==='alias'?[{...p,projectDirectory:'/alias'},p]:[p];
    res.end(JSON.stringify({projects,warnings:[]}));return false;
   }
  });
  const before=fs.readFileSync(f.intentPath);await assert.rejects(f.run(),/registration/);
  assert.deepEqual(fs.readFileSync(f.intentPath),before);assert.equal(f.requests.length,1);
 });
});
test('empty registration and registered-without-task observations stay read-only and never authorize retry',async t=>{
 for(const registered of [false,true])await t.test(String(registered),async t=>{
  const f=await observationFixture(t,({req,res})=>{if(!registered&&req.url==='/api/projects'){
   res.end(JSON.stringify({projects:[],warnings:[]}));return false;
  }});
  const before=[fs.readFileSync(f.intentPath),fs.readFileSync(f.prepared)],result=await f.run();
  assert.equal(result.status,registered?'REGISTERED_WITHOUT_TASK_RECONCILIATION_REQUIRED':'REGISTRATION_NOT_OBSERVED_RECONCILIATION_REQUIRED');
  assert.equal(result.authority,'NONE');assert.equal(result.resubmitAllowed,false);
  assert.deepEqual([fs.readFileSync(f.intentPath),fs.readFileSync(f.prepared)],before);
  assert(f.requests.every(r=>r.method==='GET'));assert.equal(f.requests.length,registered?3:1);
 });
});
test('registration disappearing or changing after task observation cannot yield a stable result',async t=>{
 for(const kind of ['missing','state','fingerprint'])await t.test(kind,async t=>{
  let observed=false;
  const f=await observationFixture(t,({req,res,project})=>{
   if(req.url.startsWith('/api/fresh-launch-state?'))observed=true;
   if(req.url==='/api/projects'&&observed){
    const p=structuredClone(project);if(kind==='state')p.stateId='22222222-2222-4222-8222-222222222222';
    if(kind==='fingerprint')p.fingerprint.ino++;
    res.end(JSON.stringify({projects:kind==='missing'?[]:[p],warnings:[]}));return false;
   }
  });
  await assert.rejects(f.run(),/registration/);assert.equal(f.requests.length,3);
 });
});
test('reconciliation rejects linked and oversized local inputs before any HTTP request',async t=>{
 for(const field of ['intentPath','prepared'])for(const kind of ['hardlink','oversize'])await t.test(field+' '+kind,async t=>{
  const f=await observationFixture(t,()=>{}),path=f[field];
  if(kind==='hardlink')fs.linkSync(path,join(f.root,'other-link'));
  else {const fd=fs.openSync(path,'r+');try{fs.ftruncateSync(fd,field==='intentPath'?65537:16*1024**2+1);}finally{fs.closeSync(fd);}}
  await assert.rejects(f.run(),/independent regular file|exceeds reservation/);assert.equal(f.requests.length,0);
 });
});
test('oversized discovery or state responses cannot become reconciliation results',async t=>{
 for(const target of ['discovery','state'])await t.test(target,async t=>{
  const f=await observationFixture(t,({req,res,project})=>{
   if(target==='discovery'?req.url==='/api/projects':req.url.startsWith('/api/fresh-launch-state?')){
    const body=target==='discovery'?{projects:[project],warnings:[]}
     :{schemaVersion:1,purpose:'FRESH_LAUNCH_STATE_READ_ONLY',project,tasks:[]};
    res.end(JSON.stringify({...body,padding:'x'.repeat(1024**2)}));return false;
   }
  });
  const before=fs.readFileSync(f.intentPath);await assert.rejects(f.run(),/response.*limit/);
  assert.deepEqual(fs.readFileSync(f.intentPath),before);assert(f.requests.every(r=>r.method==='GET'));
 });
});
test('persisted registration binds reconciliation across process restarts',async t=>{
 for(const kind of ['state','intent','hardlink','oversize','changed-during-read'])await t.test(kind,async t=>{
  let registrationPath;
  const f=await observationFixture(t,({req,project})=>{
   if(kind==='state')project.stateId='22222222-2222-4222-8222-222222222222';
   if(kind==='changed-during-read'&&req.url==='/api/projects')fs.writeFileSync(registrationPath,'{}');
  });
  registrationPath=join(f.root,'evidence/fresh-launch-registration.json');
  const binding={schemaVersion:1,purpose:'FRESH_LAUNCH_REGISTRATION_NOT_APPROVAL',intentSha256:hash(fs.readFileSync(f.intentPath)),project:structuredClone(f.project)};
  if(kind==='intent')binding.intentSha256='0'.repeat(64);
  fs.writeFileSync(registrationPath,JSON.stringify(binding));
  if(kind==='hardlink')fs.linkSync(registrationPath,join(f.root,'linked-registration'));
  if(kind==='oversize'){const fd=fs.openSync(registrationPath,'r+');try{fs.ftruncateSync(fd,65537);}finally{fs.closeSync(fd);}}
  const before=fs.readFileSync(f.intentPath);
  await assert.rejects(f.run());assert.deepEqual(fs.readFileSync(f.intentPath),before);
  assert(f.requests.every(r=>r.method==='GET'));
 });
});
test('missing registration binding in a current intent is unresolved, while legacy observation remains non-authorizing',async t=>{
 for(const version of [2,3])await t.test(String(version),async t=>{
  const f=await observationFixture(t,()=>{}),intent=JSON.parse(fs.readFileSync(f.intentPath));
  intent.schemaVersion=version;fs.writeFileSync(f.intentPath,JSON.stringify(intent));
  fs.unlinkSync(join(f.root,'evidence/fresh-launch-registration.json'));
  const before=fs.readFileSync(f.intentPath),result=await f.run();
  assert.equal(result.status,version===3?'REGISTRATION_OBSERVED_UNBOUND_RECONCILIATION_REQUIRED':'REGISTERED_WITHOUT_TASK_RECONCILIATION_REQUIRED');
  assert.equal(result.authority,'NONE');assert.equal(result.resubmitAllowed,false);
  assert.deepEqual(fs.readFileSync(f.intentPath),before);assert(f.requests.every(r=>r.method==='GET'));
  assert.equal(f.requests.length,version===3?1:3);
 });
});
test('a registration record appearing during reconciliation is a concurrent change',async t=>{
 const f=await observationFixture(t,({req,root,project,intentPath})=>{
  if(req.url==='/api/projects')fs.writeFileSync(join(root,'evidence/fresh-launch-registration.json'),JSON.stringify(launchRegistration(fs.readFileSync(intentPath),project)));
 });
 fs.unlinkSync(join(f.root,'evidence/fresh-launch-registration.json'));
 await assert.rejects(f.run(),/registration changed/);assert.equal(f.requests.length,1);
});
