import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash,randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createPayloadArchive} from '../../scripts/native-controls/payload-archive.mjs';
import {observePayload} from '../../scripts/native-controls/payload-observation.mjs';
import {captureQuotaArchive,readQuotaArchive} from '../../scripts/enterprise/quota-archive.mjs';
import {createQuotaObjectStore} from '../../scripts/native-controls/quota-object.mjs';
import {createOwnerWritePort} from '../../scripts/native-controls/owner-write.mjs';
import {createOwnerHistory} from '../../scripts/native-controls/owner-history.mjs';
import {provisionQuotaHeadAt,readAnchoredQuotaAt,reserveAnchoredQuotaAt} from '../../scripts/native-controls/quota-head.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const binding={executionId:'archive-test',profileSha256:'a'.repeat(64)};
function fixture(t){
 const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'quota-archive-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 function side(name){
  const base=join(root,name);fs.mkdirSync(base,{mode:0o700});
  for(const n of ['objects','claims','head'])fs.mkdirSync(join(base,n),{mode:0o700});
  const external=join(base,'external'),genesis={profileSha256:binding.profileSha256};provisionQuotaHeadAt(external,genesis);
  const args=[external,genesis,join(base,'claims'),join(base,'head'),binding];
  const read=()=>readAnchoredQuotaAt(...args),reserve=c=>reserveAnchoredQuotaAt(...args,c);
  const store=createQuotaObjectStore({read,reserve,authorize:path=>{
   const grant=read().claims.find(c=>c.object?.path===path);
   return {class:grant?.class??(name==='source'?'provider':'diagnostic'),iteration:1,
    ...(grant?.parentId?{parentId:grant.parentId}:name==='source'?{scope:'public',phase:1}:{})};
  }});
  return {base,args,directory:join(base,'objects'),read,reserve,store};
 }
 const source=side('source'),target=side('target');
 const capture=(overrides={})=>captureQuotaArchive({binding,sourceDirectory:source.directory,destinationDirectory:target.directory,
  sourceRead:source.read,sourceStore:source.store,destinationStore:target.store,...overrides});
 const open=(ref,expected=binding)=>readQuotaArchive(target.store.read(join(target.directory,ref.path),ref),ref.sha256,expected,
  (p,e)=>target.store.read(join(target.directory,p),e));
 return {root,source,target,capture,open};
}
test('reserved archive is independently readable, deduplicated and never retires original objects',t=>{
 const f=fixture(t),raw=randomBytes(128*1024),paths=[join(f.source.directory,'phase-'+'a'.repeat(64)+'.json'),join(f.source.directory,'phase-'+'b'.repeat(64)+'.json')];
 for(const p of paths)f.source.store.publish(p,raw);
 const before=f.source.read(),ref=f.capture(),state=f.target.read(),reader=f.open(ref);
 assert.equal(state.claims.filter(c=>c.object).length,2,'one shared payload plus manifest');
 assert.deepEqual(f.source.read(),before);assert.deepEqual(f.capture(),ref);assert.deepEqual(f.target.read(),state);
 for(const p of paths){assert.deepEqual(fs.readFileSync(p),raw);assert.deepEqual(reader.read(p,{bytes:raw.length,sha256:hash(raw)}),raw);}
 fs.renameSync(f.source.directory,f.source.directory+'.unavailable');
 assert.deepEqual(reader.read(paths[0],{bytes:raw.length,sha256:hash(raw)}),raw);
 assert.throws(()=>f.source.store.read(paths[0],{bytes:raw.length,sha256:hash(raw)}),'live reader must not fall back');
 assert.throws(()=>f.open(ref,{...binding,executionId:'foreign'}),/binding/);
});
test('copied payload reconstructs small, empty and incompressible files with original lookup',t=>{
 const f=fixture(t),path=join(f.root,'payload');fs.mkdirSync(path);const s=fs.statSync(path);
 const domain={path,device:s.dev,inode:s.ino,bytes:128*1024**2};
 fs.mkdirSync(join(path,'empty-directory'));fs.writeFileSync(join(path,'empty'),'');
 const random=randomBytes(128*1024);fs.writeFileSync(join(path,'random'),random);
 for(let n=0;n<30;n++)fs.writeFileSync(join(path,'small-'+n),'value-'+n);
 f.source.reserve({id:'payload:1',kind:'bytes',class:'payload',iteration:1,bytes:128*1024**2,objects:1});
 const store=createQuotaObjectStore({read:f.source.read,reserve:f.source.reserve,authorize:()=>({class:'payload',iteration:1,parentId:'payload:1'})});
 const archive=createPayloadArchive({domain,directory:f.source.directory,has:p=>f.source.read().claims.some(c=>c.object?.path===p),read:(p,e)=>store.read(p,e),publish:(p,b)=>store.publish(p,b)});
 const observation=observePayload(domain),manifest=archive.capture(observation);
 const record=join(f.source.directory,'payload-terminal.json');f.source.store.publish(record,Buffer.from(JSON.stringify({manifest,observation})));
 const expected={bytes:fs.statSync(record).size,sha256:hash(fs.readFileSync(record))},reader=f.open(f.capture());
 fs.renameSync(f.source.directory,f.source.directory+'.unavailable');
 const copy=JSON.parse(reader.read(record,expected));
 const offline=createPayloadArchive({directory:f.source.directory,read:(p,e)=>reader.read(p,e)});
 offline.verify(copy.manifest,copy.observation);
 assert.deepEqual(Buffer.concat([...offline.readFile(copy.manifest,copy.observation,'random')]),random);
 assert.equal(Buffer.concat([...offline.readFile(copy.manifest,copy.observation,'empty')]).length,0);
 assert.equal(Buffer.concat([...offline.readFile(copy.manifest,copy.observation,'small-29')]).toString(),'value-29');
});
test('corrupt or missing copies and altered mappings refuse without changing either journal',t=>{
 const f=fixture(t),p=join(f.source.directory,'phase-'+'1'.repeat(64)+'.json'),b=Buffer.from('original');f.source.store.publish(p,b);
 const ref=f.capture(),raw=f.target.store.read(join(f.target.directory,ref.path),ref),m=JSON.parse(raw),before=[f.source.read(),f.target.read()];
 const read=(p,e)=>f.target.store.read(join(f.target.directory,p),e);
 assert.throws(()=>readQuotaArchive(Buffer.from('changed'),ref.sha256,binding,read),/manifest changed/);
 for(const mutate of [m=>m.entries.pop(),m=>m.entries[0].original+='/alias',m=>m.entries[0].path='../escape',m=>m.entries[0].grantId='missing',m=>m.entries[0].bytes++]){
  const copy=structuredClone(m);mutate(copy);const bytes=Buffer.from(JSON.stringify(copy));
  assert.throws(()=>readQuotaArchive(bytes,hash(bytes),binding,read));
 }
 for(const badRead of [()=>Buffer.from('modified'),()=>{throw Error('missing');}]){
  const r=readQuotaArchive(raw,ref.sha256,binding,badRead);
  assert.throws(()=>r.read(p,{bytes:b.length,sha256:hash(b)}));
 }
 assert.deepEqual([f.source.read(),f.target.read()],before);
});
test('SIGKILL before manifest publication preserves copied bytes and refuses incomplete replay',t=>{
 const f=fixture(t),p=join(f.source.directory,'phase-'+'2'.repeat(64)+'.json');f.source.store.publish(p,Buffer.from('preserved'));
 const url=p=>new URL('../../scripts/'+p,import.meta.url).href;
 const code=`import {captureQuotaArchive} from ${JSON.stringify(url('enterprise/quota-archive.mjs'))};
 import {createQuotaObjectStore} from ${JSON.stringify(url('native-controls/quota-object.mjs'))};
 import {readAnchoredQuotaAt,reserveAnchoredQuotaAt} from ${JSON.stringify(url('native-controls/quota-head.mjs'))};
 const sourceArgs=${JSON.stringify(f.source.args)},targetArgs=${JSON.stringify(f.target.args)};
 const sourceRead=()=>readAnchoredQuotaAt(...sourceArgs),targetRead=()=>readAnchoredQuotaAt(...targetArgs);
 const sourceStore=createQuotaObjectStore({read:sourceRead,authorize:()=>({class:'provider',scope:'public',phase:1,iteration:1})});
 let writes=0;
 const destinationStore=createQuotaObjectStore({read:targetRead,authorize:()=>({class:'diagnostic',iteration:1}),reserve:c=>{
 const r=reserveAnchoredQuotaAt(...targetArgs,c);if(c.state==='WRITING'&&++writes===2)process.kill(process.pid,'SIGKILL');return r;
 }});
 captureQuotaArchive({binding:${JSON.stringify(binding)},sourceDirectory:${JSON.stringify(f.source.directory)},destinationDirectory:${JSON.stringify(f.target.directory)},sourceRead,sourceStore,destinationStore});`;
 const r=spawnSync(process.execPath,['--input-type=module','-e',code]);assert.equal(r.signal,'SIGKILL',r.stderr.toString());
 const before=f.target.read();assert.equal(before.claims.at(-1).state,'WRITING');
 assert.equal(before.claims.filter(c=>c.state==='SEALED').length,1);
 assert.throws(()=>f.capture(),/incomplete or failed/);assert.deepEqual(f.target.read(),before);
 assert.equal(fs.readFileSync(p,'utf8'),'preserved');
});
test('archived public history reconstructs complete versions and preserves a failed append',t=>{
 const f=fixture(t),pub=join(f.root,'public'),privateFile=join(f.root,'session-private');fs.mkdirSync(pub);
 const history=createOwnerHistory({directory:f.source.directory,read:f.source.read,reserve:f.source.reserve});
 const port=createOwnerWritePort({domains:{metadata:{path:f.root,device:fs.statSync(f.root).dev}},publicRoots:[pub],read:f.source.read,reserve:f.source.reserve,history,occurrence:()=>({iteration:1,phase:1})});
 const path=join(pub,'log');port.perform(path,'first','replace',()=>fs.writeFileSync(path,'first'));
 port.perform(privateFile,'private-secret','replace',()=>fs.writeFileSync(privateFile,'private-secret'));
 port.perform(path,' second','append',()=>fs.appendFileSync(path,' second'));
 assert.throws(()=>port.perform(path,' failed','append',()=>{throw Error('injected append failure');}),/injected/);
 const grants=f.source.read().claims.filter(c=>c.history),ref=f.capture(),reader=f.open(ref);
 fs.renameSync(f.source.directory,f.source.directory+'.unavailable');
 assert.equal(Buffer.concat([...reader.history.readVersion(grants[0].id)]).toString(),'first');
 assert.equal(Buffer.concat([...reader.history.readVersion(grants[1].id)]).toString(),'first second');
 assert.equal(Buffer.concat([...reader.history.readBefore(grants[2].id)]).toString(),'first second');
 assert.throws(()=>[...reader.history.readVersion(grants[2].id)],/incomplete or failed/);
 assert(!JSON.stringify(reader.manifest).includes(hash(privateFile)),'private write claims excluded');
 for(const p of fs.readdirSync(f.target.directory))assert(!fs.readFileSync(join(f.target.directory,p)).includes(Buffer.from('private-secret')));
});
test('archive completion verifies history dependencies and planned version hashes before publishing',t=>{
 const f=fixture(t),pub=join(f.root,'public');fs.mkdirSync(pub);
 const history=createOwnerHistory({directory:f.source.directory,read:f.source.read,reserve:f.source.reserve});
 const port=createOwnerWritePort({domains:{metadata:{path:f.root,device:fs.statSync(f.root).dev}},publicRoots:[pub],read:f.source.read,reserve:f.source.reserve,history,occurrence:()=>({iteration:1,phase:1})});
 const path=join(pub,'log');fs.writeFileSync(path,'baseline');
 port.perform(path,'first','append',()=>fs.appendFileSync(path,'first'));
 port.perform(path,'replacement','replace',()=>fs.writeFileSync(path,'replacement'));
 const before=f.target.read();
 const faults=[
  cs=>{cs.find(c=>c.history).write.expectedSha256='0'.repeat(64);},
  cs=>{cs.find(c=>c.history).history.beforeSha256='0'.repeat(64);},
  cs=>{cs.findLast(c=>c.history).history.previous='missing';},
  cs=>{cs.findLast(c=>c.history).history.chunks[0].sha256='0'.repeat(64);},
 ];
 for(const mutate of faults){
  const state=structuredClone(f.source.read());mutate(state.claims);
  assert.throws(()=>f.capture({sourceRead:()=>state}));assert.deepEqual(f.target.read(),before,'invalid history must not publish any copy');
 }
 const ref=f.capture(),raw=f.target.store.read(join(f.target.directory,ref.path),ref),manifest=JSON.parse(raw);
 const preserved=f.target.read();
 for(const mutate of faults){
  const m=structuredClone(manifest);mutate(m.claims);const bytes=Buffer.from(JSON.stringify(m));
  assert.throws(()=>readQuotaArchive(bytes,hash(bytes),binding,(p,e)=>f.target.store.read(join(f.target.directory,p),e)));
  assert.deepEqual(f.target.read(),preserved,'offline verification is read-only');
 }
 assert.deepEqual(f.open(ref).history.verifyAll(),{sealed:2,failed:0,unresolved:0});
});
test('source mutation and incomplete source prevent a complete archive',t=>{
 for(const fault of ['bytes','journal','unresolved','private-name','private-claim']){
  const f=fixture(t),p=join(f.source.directory,fault==='private-name'?'session.json':'phase-'+'c'.repeat(64)+'.json');f.source.store.publish(p,Buffer.from('initial'));
  if(fault==='private-claim'){
   const privateStore=createQuotaObjectStore({read:f.source.read,reserve:f.source.reserve,authorize:()=>({class:'provider',iteration:1})});
   privateStore.publish(join(f.source.directory,'phase-'+'f'.repeat(64)+'.json'),Buffer.from('private session'));
  }
  const before=f.target.read();
  if(fault==='bytes'){fs.chmodSync(p,0o600);fs.writeFileSync(p,'changed');}
  if(fault==='unresolved'){
   const store=createQuotaObjectStore({read:f.source.read,authorize:()=>({class:'provider',scope:'public',phase:1,iteration:1}),reserve:c=>{const r=f.source.reserve(c);if(c.state==='WRITING')throw Error('interrupted');return r;}});
   assert.throws(()=>store.publish(join(f.source.directory,'phase-'+'d'.repeat(64)+'.json'),Buffer.from('incomplete')));
  }
  let reads=0;
  assert.throws(()=>f.capture(fault==='journal'?{sourceRead:()=>{const s=f.source.read();return ++reads>1?{...s,sequence:s.sequence+1}:s;}}:{}));
  if(fault!=='journal')assert.deepEqual(f.target.read(),before);
  assert(!f.target.read().claims.some(c=>c.object&&fs.readFileSync(c.object.path).includes(Buffer.from('PUBLIC_QUOTA_COPY_NOT_RETIREMENT'))));
 }
});
test('destination refusal and partial writes retain charged failure without a final manifest',t=>{
 for(const partial of [false,true]){
  const f=fixture(t),p=join(f.source.directory,'phase-'+'e'.repeat(64)+'.json');f.source.store.publish(p,Buffer.from('payload'));
  const store=createQuotaObjectStore({read:f.target.read,authorize:()=>({class:'diagnostic',iteration:1}),reserve:c=>{
   if(!partial)throw Error('reservation exhausted');const r=f.target.reserve(c);
   if(c.state==='WRITING')fs.writeFileSync(f.target.read().claims.find(x=>x.id===c.grantId).object.path,'conflict');return r;
  }});
  assert.throws(()=>f.capture({destinationStore:store}));
  assert.equal(f.target.read().sequence,partial?3:0);
  if(partial){assert.equal(f.target.read().claims.at(-1).state,'FAILED');assert(fs.readdirSync(f.target.directory).some(n=>n.endsWith('.quota-writing')));}
  assert.equal(fs.readFileSync(p,'utf8'),'payload');
 }
});
