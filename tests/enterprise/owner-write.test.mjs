import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import crypto from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';
import {createOwnerWritePort} from '../../scripts/native-controls/owner-write.mjs';
import {provisionQuotaHeadAt,readAnchoredQuotaAt,reserveAnchoredQuotaAt} from '../../scripts/native-controls/quota-head.mjs';
function fixture(t,publicBudgetVersion){
 const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'owner-write-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const n of ['public','journal','local'])fs.mkdirSync(join(root,n),{mode:0o700});
 const genesis={profileSha256:'a'.repeat(64)},binding={profileSha256:genesis.profileSha256,executionId:'test'};
 const external=join(root,'external');provisionQuotaHeadAt(external,genesis);
 const args=[external,genesis,join(root,'journal'),join(root,'local'),binding],read=()=>readAnchoredQuotaAt(...args);
 const reserve=claim=>reserveAnchoredQuotaAt(...args,claim);
 let phase=1;
 const options={domains:{metadata:{path:join(root,'public'),device:fs.statSync(root).dev}},publicRoots:[join(root,'public')],
  occurrence:()=>({iteration:1,phase,publicBudgetVersion}),read,reserve};
 const port=createOwnerWritePort(options);
 const path=join(root,'public','actual.jsonl');
 const write=b=>{port.perform(path,b,'append',()=>fs.appendFileSync(path,b));};
 return {root,path,port,write,read,args,options,reserve,reopen:()=>createOwnerWritePort(options),phase:v=>phase=v};
}
test('temporary tree reserves exact paths before mkdir and seals real directory identities',t=>{
 const f=fixture(t),parent=join(f.root,'public'),mkdir=fs.mkdirSync;let creations=0;
 const mock=t.mock.method(fs,'mkdirSync',(path,...args)=>{
  if(String(path).startsWith(parent+'/')){
   const grant=f.read().claims.find(c=>c.directoryTree);assert(grant);
   assert.equal(grant.directoryTree.newCount,3);assert.equal(grant.objects,15);creations++;
  }
  return mkdir(path,...args);
 });
 let root;try{root=f.port.temporaryTree(parent,'.bundle-',['objects','resources']);}finally{mock.mock.restore();}
 assert.equal(creations,3);assert.equal(f.read().used.provider,65536+3*16384);
 assert.equal(f.read().claims.at(-1).receipt.inode,fs.statSync(root).ino);
 for(const path of [root,join(root,'objects'),join(root,'resources')])assert.equal(fs.statSync(path).mode&0o777,0o700);
 f.reopen().healthy();
});
test('temporary tree rejects quota, invalid names, collisions and aliases without directory writes',t=>{
 for(const fault of ['quota','prefix','child','duplicate','collision','alias']){
  const f=fixture(t),parent=join(f.root,'public');let location=parent,prefix='.bundle-',children=['objects'];
  if(fault==='quota'){f.phase(0);f.reserve({id:'occupied',kind:'bytes',iteration:1,class:'provider',scope:'public',phase:0,bytes:2*1024**2,objects:0});}
  if(fault==='prefix')prefix='../';if(fault==='child')children=['../escape'];if(fault==='duplicate')children=['objects','objects'];
  if(fault==='alias'){location=join(f.root,'alias');fs.symlinkSync(parent,location);}
  let mock;
  if(fault==='collision'){fs.mkdirSync(join(parent,'.bundle-fixed'));mock=t.mock.method(crypto,'randomUUID',()=> 'fixed');syncBuiltinESMExports();}
  const before=f.read(),names=fs.readdirSync(parent);
  try{assert.throws(()=>f.port.temporaryTree(location,prefix,children));}finally{mock?.mock.restore();syncBuiltinESMExports();}
  assert.deepEqual(f.read(),before);assert.deepEqual(fs.readdirSync(parent),names);assert.throws(()=>f.port.healthy());
 }
});
test('temporary tree retains partial creation and its failed grant',t=>{
 const f=fixture(t),parent=join(f.root,'public'),mkdir=fs.mkdirSync;
 const mock=t.mock.method(fs,'mkdirSync',(path,...args)=>{const result=mkdir(path,...args);if(String(path).endsWith('/objects'))throw Error('temporary mkdir failure');return result;});
 try{assert.throws(()=>f.port.temporaryTree(parent,'.bundle-',['objects','resources']),/temporary mkdir failure/);}finally{mock.mock.restore();}
 const names=fs.readdirSync(parent);assert.equal(names.length,1);
 assert(fs.existsSync(join(parent,names[0],'objects')));assert(!fs.existsSync(join(parent,names[0],'resources')));
 assert.equal(f.read().claims.at(-1).state,'FAILED');assert.equal(f.read().used.provider,65536+3*16384);
 assert.throws(()=>f.reopen().healthy(),/incomplete or failed/);
});
test('temporary tree cannot reuse a tree appearing between selection and reservation',t=>{
 const f=fixture(t),parent=join(f.root,'public'),exists=fs.existsSync;let raced=false;
 const mock=t.mock.method(fs,'existsSync',path=>{
  if(!raced&&String(path).startsWith(parent+'/.bundle-')){raced=true;fs.mkdirSync(path);fs.mkdirSync(join(path,'objects'));return false;}
  return exists(path);
 });
 const before=f.read();
 try{assert.throws(()=>f.port.temporaryTree(parent,'.bundle-',['objects']),/collision during reservation/);}finally{mock.mock.restore();}
 assert(raced);assert.deepEqual(f.read(),before);assert.throws(()=>f.port.healthy());
});
test('write port charges before actual append, preserves phase2 allowance and refuses overflow without mutation',t=>{
 for(const version of [undefined,2]){
 const execution=version===2?7:8,startup=version===2?3:2;
 const f=fixture(t,version);f.write(Buffer.alloc(execution*1024**2-65536,65));
 assert.equal(f.read().used.provider,execution*1024**2);assert.equal(fs.statSync(f.path).size,execution*1024**2-65536);
 f.phase(2);f.write(Buffer.alloc(4*1024**2-65536,66));
 f.phase(3);f.write(Buffer.alloc(2*1024**2-65536,67));
 f.phase(0);f.write(Buffer.alloc(startup*1024**2-65536,68));
 const size=fs.statSync(f.path).size,state=f.read();assert.equal(state.used.provider,16*1024**2);
 assert.throws(()=>f.write('overflow'),/public occurrence quota exhausted/);
 assert.equal(fs.statSync(f.path).size,size);assert.deepEqual(f.read(),state);
 f.phase(2);assert.throws(()=>f.port.healthy(),/public occurrence quota exhausted/);
 }
});
test('partial and wrong writes preserve bytes and fence a restarted owner',t=>{
 for(const fault of ['partial','wrong']){
  const f=fixture(t),error=Object.assign(Error('injected ENOSPC'),{code:'ENOSPC'});
  assert.throws(()=>f.port.perform(f.path,'required bytes','replace',()=>{
   fs.writeFileSync(f.path,fault==='partial'?'part':'incorrect data');
   if(fault==='partial')throw error;
  }));
  assert.equal(f.read().claims.at(-1).state,'FAILED');
  const bytes=fs.readFileSync(f.path),state=f.read();
  assert.throws(()=>f.reopen().healthy(),/incomplete or failed/);
  assert.throws(()=>f.reopen().perform(f.path,'x','replace',()=>assert.fail('must not write')),/incomplete or failed/);
  assert.deepEqual(f.read(),state);assert.deepEqual(fs.readFileSync(f.path),bytes);
 }
});
test('real SIGKILL after file write keeps an unresolved reservation',t=>{
 const f=fixture(t),module=n=>new URL('../../scripts/native-controls/'+n,import.meta.url).href;
 const code=`import fs from 'node:fs';import {createOwnerWritePort} from ${JSON.stringify(module('owner-write.mjs'))};
 import {readAnchoredQuotaAt,reserveAnchoredQuotaAt} from ${JSON.stringify(module('quota-head.mjs'))};
 const args=${JSON.stringify(f.args)};const port=createOwnerWritePort({domains:${JSON.stringify(f.options.domains)},publicRoots:${JSON.stringify(f.options.publicRoots)},
 occurrence:()=>({iteration:1,phase:1}),read:()=>readAnchoredQuotaAt(...args),reserve:c=>reserveAnchoredQuotaAt(...args,c)});
 port.perform(${JSON.stringify(f.path)},'retained crash bytes','replace',()=>{fs.writeFileSync(${JSON.stringify(f.path)},'retained crash bytes');process.kill(process.pid,'SIGKILL');});`;
 const result=spawnSync(process.execPath,['--input-type=module','-e',code]);assert.equal(result.signal,'SIGKILL',result.stderr.toString());
 assert.equal(fs.readFileSync(f.path,'utf8'),'retained crash bytes');assert.equal(f.read().sequence,1);
 assert.throws(()=>f.reopen().healthy(),/incomplete or failed/);
});
test('async completion excludes an unrelated competing writer and preserves return values',async t=>{
 const f=fixture(t);let finish;
 const pending=f.port.perform(f.path,'one','replace',()=>new Promise(resolve=>finish=()=>{fs.writeFileSync(f.path,'one');resolve(42);}));
 assert.throws(()=>f.port.perform(f.path,'two','replace',()=>assert.fail('competing writer')),/incomplete or failed/);
 assert.equal(f.read().sequence,1);finish();assert.equal(await pending,42);f.port.healthy();
 assert.equal(f.port.perform(f.path,'two','replace',()=>{fs.writeFileSync(f.path,'two');return 43;}),43);
 assert.equal(f.read().sequence,4);f.reopen().healthy();
});
test('nested file creation and append each settle exactly once',t=>{
 const f=fixture(t);
 f.port.perform(f.path,'data','append',()=>{
  f.port.perform(f.path,'','replace',()=>fs.writeFileSync(f.path,''));fs.appendFileSync(f.path,'data');
 });
 assert.equal(f.read().sequence,4);f.port.healthy();
 const terminal=f.read().claims.at(-1),state=f.read();
 assert.throws(()=>f.reserve({...terminal,id:'duplicate-terminal'}),/already terminal/);
 assert.deepEqual(f.read(),state);
});
test('typed empty creation shares only its enclosing absent-file append reservation',t=>{
 const f=fixture(t);let created;
 f.port.perform(f.path,'data','append',()=>{
  assert.equal(f.read().sequence,1);
  assert.equal(f.port.create(f.path,'replace',()=>{fs.writeFileSync(f.path,'');created=fs.statSync(f.path);return 42;}),42);
  assert.equal(f.read().sequence,1);fs.appendFileSync(f.path,'data');
 });
 assert.equal(f.read().sequence,2);f.reopen().healthy();
 assert.equal(f.read().claims.at(-1).receipt.inode,created.ino);
 assert.equal(fs.readFileSync(f.path,'utf8'),'data');
});
test('covered creation retains partial failures and refuses nonempty, repeated or replaced files',t=>{
 for(const fault of ['partial','nonempty','repeat','replaced','caught']){
  const f=fixture(t);
  assert.throws(()=>f.port.perform(f.path,'data','append',()=>{
   const create=()=>f.port.create(f.path,'replace',()=>{
    fs.writeFileSync(f.path,fault==='nonempty'?'wrong':'');
    if(fault==='partial'||fault==='caught')throw Error('creation failed');
   });
   if(fault==='caught'){try{create();}catch{};fs.appendFileSync(f.path,'data');return;}
   create();
   if(fault==='repeat')create();
   if(fault==='replaced'){fs.renameSync(f.path,f.path+'.original');fs.writeFileSync(f.path,'');}
   fs.appendFileSync(f.path,'data');
  }));
  assert(fs.existsSync(f.path));assert.equal(f.read().claims.at(-1).state,'FAILED');
  assert.equal(f.read().claims.filter(c=>c.write).length,1);assert.throws(()=>f.reopen().healthy());
 }
});
test('standalone, other-path and existing-file creation cannot share an append grant',t=>{
 const f=fixture(t),other=join(f.root,'public','other');
 f.port.create(other,'replace',()=>fs.writeFileSync(other,''));
 assert.equal(f.read().sequence,2);
 f.port.perform(f.path,'data','append',()=>{
  f.port.create(other,'replace',()=>fs.writeFileSync(other,''));
  assert.equal(f.read().claims.filter(c=>c.write).length,3);fs.appendFileSync(f.path,'data');
 });
 assert.throws(()=>f.port.perform(f.path,'data','append',()=>{
  f.port.create(f.path,'replace',()=>{});fs.appendFileSync(f.path,'data');
 }),/owner write size differs/);
 assert.equal(f.read().claims.filter(c=>c.write).length,5);assert.throws(()=>f.port.healthy());
});
test('same bytes on a substituted append inode cannot settle',t=>{
 const f=fixture(t);f.write('old');
 assert.throws(()=>f.port.perform(f.path,'new','append',()=>{
  fs.renameSync(f.path,f.path+'.original');fs.writeFileSync(f.path,'oldnew');
 }),/inode replaced/);
 assert.equal(fs.readFileSync(f.path+'.original','utf8'),'old');
 assert.equal(f.read().claims.at(-1).state,'FAILED');
});
test('direct alias and unclassified path refuse before writer mutation',t=>{
 for(const fault of ['alias','outside']){
  const f=fixture(t);fs.writeFileSync(f.path,'old');
  let target=join(f.root,'unknown');if(fault==='alias'){target=join(f.root,'public','alias');fs.symlinkSync(f.path,target);}
  assert.throws(()=>f.port.before(target,'new'),/alias|unclassified/);assert.equal(fs.readFileSync(f.path,'utf8'),'old');assert.equal(f.read().sequence,0);
 }
});
test('failed publication spends its reservation and small appends include allocation framing',t=>{
 const f=fixture(t);f.port.before(f.path,'never written','append');assert(!fs.existsSync(f.path));
 assert.throws(()=>f.write('actual'),/incomplete or failed/);assert.equal(f.read().sequence,1);assert.equal(f.read().used.provider,69632);
 assert(!fs.existsSync(f.path));
});
test('recursive directory creation charges every new inode before the action and reads back allocation',t=>{
 const f=fixture(t),path=join(f.root,'public','a','b','c');
 f.port.perform(path,'','directory',()=>{
  const grant=f.read().claims.at(-1);assert.equal(grant.objects,15);assert.equal(grant.bytes,65536+3*16384);
  fs.mkdirSync(path,{recursive:true});
 });
 const receipt=f.read().claims.at(-1).receipt;
 assert.equal(receipt.allocatedBytes,['a','a/b','a/b/c'].reduce((n,p)=>n+fs.statSync(join(f.root,'public',p)).blocks*512,0));
 f.port.perform(path,'','directory',()=>fs.mkdirSync(path,{recursive:true}));
 assert.equal(f.read().claims.at(-2).objects,12);f.reopen().healthy();
});
test('atomic file helper parents consume directory reservations too',t=>{
 const f=fixture(t),path=join(f.root,'public','a','b','file');
 f.port.perform(path,'bytes','replace',()=>{
  assert.equal(f.read().claims.at(-1).objects,14);fs.mkdirSync(join(f.root,'public','a','b'),{recursive:true});fs.writeFileSync(path,'bytes');
 });
 f.reopen().healthy();assert.equal(f.read().claims.at(-2).bytes,65536+4096+2*16384);
});
test('deep directory quota refusal occurs before creating any parent',t=>{
 const f=fixture(t);f.phase(0);const path=join(f.root,'public',...Array(125).fill('d'));
 const before=f.read();assert.throws(()=>f.port.perform(path,'','directory',()=>assert.fail('must not create')),/public phase quota exhausted/);
 assert.deepEqual(f.read(),before);assert.deepEqual(fs.readdirSync(join(f.root,'public')),[]);
});
test('partial recursive creation and substituted ancestor remain failed and charged',t=>{
 for(const fault of ['partial','alias']){
  const f=fixture(t),path=join(f.root,'public','a','b');
  assert.throws(()=>f.port.perform(path,'','directory',()=>{
   fs.mkdirSync(join(f.root,'public','a'));
   if(fault==='partial')throw Error('injected directory ENOSPC');
   fs.renameSync(join(f.root,'public','a'),join(f.root,'public','kept'));
   fs.symlinkSync(join(f.root,'public','kept'),join(f.root,'public','a'));fs.mkdirSync(path);
  }));
  assert.equal(f.read().claims.at(-1).state,'FAILED');assert.equal(f.read().claims[0].objects,14);
  assert(fs.existsSync(join(f.root,'public','a')));assert.throws(()=>f.reopen().healthy(),/incomplete or failed/);
 }
});
test('one directory tree grant includes implicit parents and verifies existing identities',t=>{
 const f=fixture(t),root=join(f.root,'public','tree'),a=join(root,'a'),b=join(a,'b'),c=join(a,'c');
 fs.mkdirSync(root);
 assert.equal(f.port.performDirectories(root,[b,c],()=>{
  const grant=f.read().claims.at(-1);
  assert.equal(grant.objects,15);assert.equal(grant.bytes,65536+3*16384);
  assert.equal(grant.directoryTree.count,4);assert.equal(grant.directoryTree.newCount,3);
  fs.mkdirSync(b,{recursive:true});fs.mkdirSync(c);return 42;
 }),42);
 const receipt=f.read().claims.at(-1).receipt;
 assert.equal(receipt.allocatedBytes,[root,a,b,c].reduce((n,p)=>n+fs.statSync(p).blocks*512,0));
 const before=f.read();f.port.performDirectories(root,[b,c],()=>assert.fail('complete tree must not write'));
 assert.deepEqual(f.read(),before);f.reopen().healthy();
});
test('directory tree rejects aliases, escaped paths and nested domains before writes',t=>{
 for(const fault of ['alias','escape','domain']){
  const f=fixture(t),root=join(f.root,'public'),child=join(root,'child');
  let path=child,port=f.port;
  if(fault==='alias'){fs.symlinkSync(root,child);path=join(child,'leaf');}
  if(fault==='escape')path=join(f.root,'outside');
  if(fault==='domain')port=createOwnerWritePort({...f.options,domains:{...f.options.domains,source:{path:child,device:fs.statSync(root).dev}}});
  const before=f.read();assert.throws(()=>port.performDirectories(root,[path],()=>assert.fail('must not write')));
  assert.deepEqual(f.read(),before);assert.throws(()=>port.healthy());
 }
});
test('directory tree retains missing leaves, replaced existing directories and partial failures',async t=>{
 for(const fault of ['missing','replace','partial'])await t.test(fault,async t=>{
  const f=fixture(t),root=join(f.root,'public','tree'),old=join(root,'old'),leaf=join(old,'leaf');
  fs.mkdirSync(old,{recursive:true});
  await assert.rejects(async()=>f.port.performDirectories(root,[leaf],async()=>{
   if(fault==='replace'){fs.renameSync(old,old+'-retained');fs.mkdirSync(old);}
   if(fault!=='missing')fs.mkdirSync(leaf);
   if(fault==='partial')throw Error('injected tree ENOSPC');
  }));
  assert.equal(f.read().claims.at(-1).state,'FAILED');assert.equal(f.read().claims[0].objects,13);
  assert.equal(fs.existsSync(leaf),fault!=='missing');assert.throws(()=>f.reopen().healthy(),/incomplete or failed/);
 });
});
test('directory tree cannot avoid startup quota or lower its inode charge',t=>{
 const f=fixture(t),root=join(f.root,'public');f.phase(0);
 const paths=Array.from({length:125},(_,i)=>join(root,'d'+i)),before=f.read();
 assert.throws(()=>f.port.performDirectories(root,paths,()=>assert.fail('no mkdir before quota')),/public phase quota/);
 assert.deepEqual(f.read(),before);assert.deepEqual(fs.readdirSync(root),[]);
 const forged={id:'tree-forgery',kind:'bytes',iteration:1,class:'provider',objects:12,bytes:65536,operation:'directory',
  write:{expectedBytes:0,expectedSha256:'a'.repeat(64),priorAllocatedBytes:0},directoryTree:{count:2,newCount:1,pathsSha256:'b'.repeat(64)}};
 assert.throws(()=>f.reserve(forged),/directory tree framing/);assert.deepEqual(f.read(),before);
});
