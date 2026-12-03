import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ChildProcess,spawn,spawnSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {createFixtureCoordination,createCoordinatedVolume,coordinationAuthority,coordinationSources} from '../native-controls/fixture-coordination.mjs';
import * as original from '../native-controls/volume.mjs';
import {hash} from '../../scripts/enterprise/evidence.mjs';

const source=fs.readFileSync(new URL('../native-controls/fixture-coordination.rb',import.meta.url),'utf8');
const open=createFixtureCoordination({executable:'/usr/bin/ruby',source});
function temporary(t){const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'coordination-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;}
function worker(t,config){
 const child=spawn(process.execPath,[new URL('../native-controls/fixture-coordination-worker.mjs',import.meta.url).pathname,JSON.stringify(config)],{stdio:['pipe','pipe','pipe']});
 const state={child,out:'',err:'',done:false};
 child.stdout.on('data',b=>state.out+=b);child.stderr.on('data',b=>state.err+=b);
 state.exit=new Promise(resolve=>child.on('close',(code,signal)=>{state.done=true;resolve({code,signal});}));
 t.after(async()=>{if(!state.done){child.kill('SIGKILL');await state.exit;}});
 return state;
}
async function until(predicate){const end=Date.now()+8000;while(!predicate()){assert(Date.now()<end,'portable process deadline');await delay(10);}}

test('real launch captures CLI output in its execution temporary directory',async t=>{
 const root=temporary(t),script=join(root,'probe.mjs');
 fs.writeFileSync(script,'process.stdout.write("conflict stdout");process.stderr.write("conflict stderr");process.exitCode=7;');
 const {launch,cache}=await import('../native-controls/helpers.mjs');
 const result=await launch(script,[],{...process.env,TMPDIR:root},root).done;
 assert.equal(result.code,7);assert.equal(result.outputComplete,true);
 for(const name of ['stdout','stderr']){
  assert.equal(join(result.outputs[name],'..'),root);
  assert(!result.outputs[name].startsWith(cache+'/'));
  assert.equal(fs.readFileSync(result.outputs[name],'utf8'),'conflict '+name);
 }
});

test('real partial launch log acquisition closes owned FD and preserves the unowned collision',async t=>{
 const root=temporary(t),script=join(root,'probe.mjs');
 fs.writeFileSync(script,'throw new Error("must not spawn");');
 const {launch}=await import('../native-controls/helpers.mjs');
 const openSync=fs.openSync;
 let ownedFD,ownedPath,unownedPath,failure;
 const spawnProbe=t.mock.method(ChildProcess.prototype,'spawn',()=>{assert.fail('partial setup must not spawn');});
 const openProbe=t.mock.method(fs,'openSync',function(path,...args){
  if(typeof path==='string'&&path.startsWith(root+'/output-')){
   if(path.endsWith('-stdout.log')){
    ownedPath=path;ownedFD=openSync.call(fs,path,...args);return ownedFD;
   }
   unownedPath=path;
   fs.writeFileSync(path,'unowned existing log');
   try{return openSync.call(fs,path,...args);}catch(error){failure=error;throw error;}
  }
  return openSync.call(fs,path,...args);
 });
 try{
  assert.throws(()=>launch(script,[],{...process.env,TMPDIR:root},root),error=>{
   assert.equal(error,failure);assert.equal(error.code,'EEXIST');return true;
  });
  assert.equal(typeof ownedFD,'number');
  assert.throws(()=>fs.fstatSync(ownedFD),{code:'EBADF'});
  assert.equal(fs.existsSync(ownedPath),false);
  assert.equal(fs.readFileSync(unownedPath,'utf8'),'unowned existing log');
  assert.equal(spawnProbe.mock.callCount(),0);
  assert.deepEqual(fs.readdirSync(root).sort(),[unownedPath.slice(root.length+1),'probe.mjs'].sort());
 }finally{openProbe.mock.restore();spawnProbe.mock.restore();}
});

test('command completion retains the mutation lease through failure cleanup',async t=>{
 const root=temporary(t),image=join(root,'bounded.sparseimage');fs.writeFileSync(image,'owned');
 const actor=worker(t,{root,command:'STDOUT.write("completed")',wait:true});
 await until(()=>actor.out.includes('completed'));
 const census=worker(t,{root,mode:'census'});await until(()=>census.out.includes('census-ready'));
 await delay(150);assert(!census.done,'command completion released mutation lease');
 fs.rmSync(image);actor.child.stdin.end('failure cleanup finished');
 assert.equal((await actor.exit).code,0,actor.err);
 assert.equal((await census.exit).code,0,census.err);
});

test('inherited directory FD retains flock across Ruby exit; shared readers coexist and writers exclude',async t=>{
 const root=temporary(t),lease=open(root);t.after(()=>lease.close());lease.shared();
 const reader=worker(t,{root,mode:'shared',wait:true});await until(()=>reader.out.includes('held'));
 const writer=worker(t,{root,wait:true});await delay(150);assert(!writer.out.includes('held'));
 lease.unlock();await delay(100);assert(!writer.out.includes('held'));
 reader.child.stdin.end('release');assert.equal((await reader.exit).code,0);
 await until(()=>writer.out.includes('held'));
 const next=worker(t,{root,mode:'shared'});await delay(100);assert(!next.done);
 writer.child.stdin.end('release');assert.equal((await writer.exit).code,0);assert.equal((await next.exit).code,0);
 lease.exclusive();assert.throws(()=>lease.shared(),/recursive/);lease.close();assert.throws(()=>lease.exclusive(),/closed/);
});

test('source mutation, duplicate source, root alias/replacement and forged helper lease fail closed',t=>{
 const files=coordinationSources.map(path=>{const raw=fs.readFileSync(new URL('../../'+path,import.meta.url));return {path,bytes:raw.length,sha256:hash(raw)};});
 const manifest={purpose:'FRESH_ENTRY_RELEASE_SOURCE',files,directoryRuntime:{purpose:'IMMUTABLE_SYSTEM_DIRECTORY_RUNTIME'}};
 const read=p=>fs.readFileSync(new URL('../../'+p,import.meta.url));
 coordinationAuthority(manifest,read);
 assert.throws(()=>coordinationAuthority(manifest,p=>Buffer.concat([read(p),Buffer.from('x')])));
 assert.throws(()=>coordinationAuthority({...manifest,files:[...files,files[0]]},read),/ambiguous/);
 const root=temporary(t),alias=root+'-alias';fs.symlinkSync(root,alias);t.after(()=>fs.rmSync(alias));assert.throws(()=>open(alias),/alias/);
 const lease=open(root);fs.renameSync(root,root+'-old');fs.mkdirSync(root);t.after(()=>fs.rmSync(root+'-old',{recursive:true}));
 assert.throws(()=>lease.shared(),/inode replaced/);lease.close();
 const forged=createFixtureCoordination({executable:'/fake',source:''},(_f,_a,o)=>({status:0,signal:null,stdout:JSON.stringify({action:'shared',identity:[0,0,0,0,0]})}))(root);
 assert.throws(()=>forged.shared(),/forged/);forged.close();
 const denied=open(root);denied.exclusive();assert.throws(()=>denied.execute('/bin/sh',['-c','true'],{timeout:100}),/helper refused/);denied.close();
});

test('public strict census waits for the cooperative lifecycle lease and rejects reader overrides',async t=>{
 const root=temporary(t),lease=open(root);t.after(()=>lease.close());lease.exclusive();
 fs.writeFileSync(join(root,'allocated'),Buffer.alloc(65537,3));
 const census=worker(t,{root,mode:'census'});await until(()=>census.out.includes('census-ready'));
 await delay(150);assert(!census.done);assert.equal(census.out,'census-ready\n');
 lease.unlock();assert.equal((await census.exit).code,0,census.err);
 const expected=(fs.statSync(root).blocks+fs.statSync(join(root,'allocated')).blocks)*512;
 assert.equal(JSON.parse(census.out.trim().split('\n').at(-1)).bytes,expected);
});

test('supervisor drains complete output and kills descendants after command result',async t=>{
 const root=temporary(t),marker=join(root,'heartbeat');
 const command='fork { loop { File.open('+JSON.stringify(marker)+', "a") { |f| f.write("x") }; sleep 0.02 } }; sleep 0.005 until File.exist?('+JSON.stringify(marker)+'); STDOUT.write("x" * 120000); STDERR.write("y" * 120000)';
 const child=worker(t,{root,command,timeout:3000});assert.equal((await child.exit).code,0,child.err);
 const result=JSON.parse(child.out.trim().split('\n').at(-1));assert.equal(result.output,'x'.repeat(120000));
 const lease=open(root);lease.exclusive();lease.close();
 const size=fs.statSync(marker).size;await delay(100);assert.equal(fs.statSync(marker).size,size,'command result released lease before descendants stopped');
});

test('parent/helper TERM/KILL and transport timeout revoke command descendants before lease becomes available',async t=>{
 for(const target of ['parent-term','parent-kill','helper-term','helper-kill','transport']){
  const root=temporary(t),marker=join(root,'heartbeat');
  const command='fork { loop { File.open('+JSON.stringify(marker)+', "a") { |f| f.write("x") }; sleep 0.02 } }; sleep 20';
  const actor=worker(t,{root,command,timeout:1800,...(target==='transport'?{transportTimeout:700}:{})});
  await until(()=>fs.existsSync(marker));
  if(target.startsWith('parent'))actor.child.kill(target.endsWith('term')?'SIGTERM':'SIGKILL');
  if(target.startsWith('helper'))process.kill(Number(fs.readFileSync(join(root,'helper.json'),'utf8')),target.endsWith('term')?'SIGTERM':'SIGKILL');
  const reader=worker(t,{root,mode:'shared'});
  assert.equal((await reader.exit).code,0,reader.err);
  const size=fs.statSync(marker).size;await delay(100);assert.equal(fs.statSync(marker).size,size,target+' released lease before descendants stopped');
  await actor.exit;
 }
});

test('unchanged native volume lifecycle coordinates create/attach/run/cleanup and bounded reuse without recursion',async t=>{
 for(const scenario of ['success','create','attach','run','detach','bounded','reuse']){
  const root=temporary(t),events=[];let mode=null,attached=false,image,mount;
  const realOpen=path=>{
   const lease=open(path);return {
    exclusive(){lease.exclusive();mode='exclusive';events.push('lock');},
    unlock(){lease.unlock();mode=null;events.push('unlock');},
    checkExclusive(){lease.checkExclusive();assert.equal(mode,'exclusive');},
    close(){lease.close();mode=null;events.push('close');},
   };
  };
  const disk={...fs,statSync:path=>({dev:scenario==='reuse'&&path.startsWith(root)?3:attached&&path===mount?2:1}),
   statfsSync:()=>({bsize:1,blocks:64*1024**2,bavail:256*1024**2})};
  const host={fs:disk,platform:'darwin',fixture:name=>{events.push('fixture:'+name);return fs.mkdtempSync(join(root,name+'-'));},
   execFileSync(file,args,settings){
    assert.equal(mode,'exclusive');events.push(args[0]);
    if(file.endsWith('plutil'))return settings.input;
    if(args[0]==='create'){image=args.at(-1);fs.writeFileSync(image,'image');if(scenario==='create')throw Error('create');}
    if(args[0]==='attach'){mount=args.at(-2);attached=true;if(scenario==='attach')throw Error('attach');}
    if(args[0]==='detach'){if(scenario==='detach')throw Error('detach');attached=false;for(const name of fs.readdirSync(mount))fs.rmSync(join(mount,name),{recursive:true});}
    if(args[0]==='info')return JSON.stringify({images:attached?[{'image-path':image,'system-entities':[{'dev-entry':'/dev/owned'}]}]:[]});
    return '';
   }};
  const bound=createCoordinatedVolume(original,host.fixture,root,realOpen);
  const method=['bounded','reuse'].includes(scenario)?'withBoundedVolume':'withVolume';
  const execute=()=>bound[method](async context=>{
   assert.equal(mode,null);events.push('run');const shared=open(root);shared.shared();shared.close();
   await Promise.resolve();if(scenario==='run'||scenario==='detach')throw Error('run');
   if(scenario==='bounded')assert.equal(context.writeRoot,join(context.mount,'work'));
   if(scenario==='reuse')assert.equal(context.owned,false);return 42;
  },host);
  if(['create','attach','run','detach'].includes(scenario))await assert.rejects(execute);else assert.equal(await execute(),42);
  assert.equal(events[0],'lock');assert.equal(events.at(-1),'close');
  if(events.includes('run')){
   assert.equal(events[events.indexOf('run')-1],'unlock');assert.equal(events[events.indexOf('run')+1],'lock');
   if(scenario!=='reuse')assert(events.indexOf('detach')>events.indexOf('run'));
  }else assert(!events.includes('unlock'));
  if(scenario==='create')assert(!events.includes('attach')&&!events.includes('detach'));
  if(scenario==='attach')assert(events.includes('detach'));
  if(scenario!=='reuse'){
   const evidence=JSON.parse(fs.readFileSync(join(image,'..','volume-lifecycle.json')));
   assert.equal(evidence.cleanup,scenario==='detach'?'failed; ownership retained':'removed');
   assert.equal(fs.existsSync(image),scenario==='detach');
  }
 }
});
