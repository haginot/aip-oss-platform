import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createPayloadArchive,payloadChunkBytes} from '../../scripts/native-controls/payload-archive.mjs';
import {createPayloadObserver,observePayload} from '../../scripts/native-controls/payload-observation.mjs';
import {createQuotaObjectStore,assertSealedQuotaObjects} from '../../scripts/native-controls/quota-object.mjs';
import {provisionQuotaHeadAt,readAnchoredQuotaAt,reserveAnchoredQuotaAt} from '../../scripts/native-controls/quota-head.mjs';
function fixture(t){
 const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'payload-archive-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const n of ['claims','head','output','events'])fs.mkdirSync(join(root,n),{mode:0o700});
 const binding={executionId:'archive-test',profileSha256:'a'.repeat(64)},genesis={profileSha256:binding.profileSha256},external=join(root,'external');
 provisionQuotaHeadAt(external,genesis);
 const args=[external,genesis,join(root,'claims'),join(root,'head'),binding];
 const read=()=>readAnchoredQuotaAt(...args),reserve=c=>reserveAnchoredQuotaAt(...args,c);
 let iteration=1;
 const context=()=>({class:'payload',iteration,parentId:'payload:'+iteration});
 const store=createQuotaObjectStore({read,reserve,authorize:context});
 const events=createQuotaObjectStore({read,reserve,authorize:()=>({class:'provider',scope:'public',phase:2,iteration})});
 const directory=join(root,'events'),path=join(root,'output'),s=fs.statSync(path);
 const domain={path,device:s.dev,inode:s.ino,bytes:128*1024**2};
 const archive=createPayloadArchive({domain,directory,has:p=>read().claims.some(c=>c.object?.path===p),read:(p,c)=>store.read(p,c),publish:(p,b)=>store.publish(p,b)});
 const observer=createPayloadObserver({domain,directory,executionId:binding.executionId,context:()=>({iteration}),read,reserve,publish:(p,b)=>events.publish(p,b),archive});
 return {root,args,domain,directory,read,reserve,archive,observer,store,context,iteration:n=>iteration=n,
  terminal:()=>JSON.parse(fs.readFileSync(join(directory,`payload-archive-test-${iteration}-after.json`)))};
}
test('lossless chunk packing spans small files, empty files, directories and incompressible data',t=>{
 const f=fixture(t);f.observer.begin('produce');
 fs.mkdirSync(join(f.domain.path,'empty-dir'));fs.writeFileSync(join(f.domain.path,'a-empty'),'');
 const random=randomBytes(payloadChunkBytes+123);fs.writeFileSync(join(f.domain.path,'b-random'),random);
 for(let i=0;i<100;i++)fs.writeFileSync(join(f.domain.path,'small-'+i),'proof-'+i);
 f.observer.finish({exitCode:0,timedOut:false});const terminal=f.terminal(),before=f.read();
 assert.equal(terminal.archive.chunks.length,2);assert.equal(terminal.archive.chunks[0].codec,'raw');
 assert.equal(before.used.payload,128*1024**2,'allocations consume the existing reservation');
 assert.equal(before.claims.filter(c=>c.kind==='object-allocation').length,2);
 assertSealedQuotaObjects(before);f.archive.verify(terminal.archive,terminal.observation);
 assert.deepEqual(Buffer.concat([...f.archive.readFile(terminal.archive,terminal.observation,'b-random')]),random);
 assert.equal(Buffer.concat([...f.archive.readFile(terminal.archive,terminal.observation,'a-empty')]).length,0);
 assert.deepEqual(fs.readFileSync(join(f.domain.path,'b-random')),random);
 f.observer.begin('produce');f.observer.finish({exitCode:0,timedOut:false});assert.deepEqual(f.read(),before);
 f.iteration(2);f.observer.begin('next');f.observer.finish({exitCode:1,timedOut:false});
 assert.equal(f.read().claims.filter(c=>c.kind==='object-allocation').length,2,'previous sealed chunks reused without allocation');
 assert.deepEqual(f.terminal().archive,terminal.archive);assert.equal(f.terminal().result.exitCode,1);
});
test('archive readback rejects changed data, missing objects and replacement inodes before next gate',t=>{
 for(const fault of ['data','missing','inode']){
  const f=fixture(t);f.observer.begin('produce');fs.writeFileSync(join(f.domain.path,'proof'),'x'.repeat(10000));
  f.observer.finish({exitCode:0,timedOut:false});const before=f.read();
  const path=before.claims.find(c=>c.kind==='object-allocation').object.path,raw=fs.readFileSync(path);
  if(fault==='data'){fs.chmodSync(path,0o600);fs.writeFileSync(path,Buffer.alloc(raw.length));}
  if(fault==='missing')fs.unlinkSync(path);
  if(fault==='inode'){fs.renameSync(path,path+'.old');fs.writeFileSync(path,raw);}
  f.iteration(2);assert.throws(()=>f.observer.begin('next'));assert.deepEqual(f.read(),before);
  assert.equal(fs.readFileSync(join(f.domain.path,'proof'),'utf8'),'x'.repeat(10000));
 }
});
test('parent grant is required, bounded, occurrence bound and cannot be spent twice',t=>{
 const f=fixture(t),path=join(f.directory,'object');
 assert.throws(()=>f.store.publish(path,Buffer.from('x')),/parent reservation missing/);assert.equal(f.read().sequence,0);
 f.reserve({id:'payload:1',kind:'bytes',class:'payload',iteration:1,bytes:65536+4096,objects:1});
 f.store.publish(path,Buffer.from('x'));const before=f.read();
 assert.throws(()=>f.store.publish(path+'2',Buffer.from('y')),/parent reservation exhausted/);
 const grant=before.claims.find(c=>c.kind==='object-allocation');
 assert.throws(()=>f.reserve({...grant,id:'wrong-occurrence',iteration:2}),/occurrence changed/);
 assert.deepEqual(f.read(),before);assert(!fs.existsSync(path+'2'));
});
test('actual SIGKILL during a payload copy retains its parent and unresolved object',t=>{
 const f=fixture(t);f.observer.begin('produce');fs.writeFileSync(join(f.domain.path,'proof'),'authentic failed output');
 const module=n=>new URL('../../scripts/native-controls/'+n,import.meta.url).href;
 const code=`import {createQuotaObjectStore} from ${JSON.stringify(module('quota-object.mjs'))};
 import {readAnchoredQuotaAt,reserveAnchoredQuotaAt} from ${JSON.stringify(module('quota-head.mjs'))};
 const args=${JSON.stringify(f.args)};
 createQuotaObjectStore({read:()=>readAnchoredQuotaAt(...args),authorize:()=>(${JSON.stringify(f.context())}),reserve:c=>{
 const r=reserveAnchoredQuotaAt(...args,c);if(c.state==='WRITING')process.kill(process.pid,'SIGKILL');return r;
 }}).publish(${JSON.stringify(join(f.directory,'interrupted'))},Buffer.from('authentic failed output'));`;
 const r=spawnSync(process.execPath,['--input-type=module','-e',code]);assert.equal(r.signal,'SIGKILL',r.stderr.toString());
 const before=f.read();assert.equal(before.used.payload,128*1024**2);
 assert.throws(()=>assertSealedQuotaObjects(before),/unresolved/);
 f.iteration(2);assert.throws(()=>f.observer.begin('next'));assert.deepEqual(f.read(),before);
 assert.equal(fs.readFileSync(join(f.domain.path,'proof'),'utf8'),'authentic failed output');
});
test('manifest edits and changed source during copying cannot produce a completed archive',t=>{
 const f=fixture(t);f.observer.begin('produce');fs.writeFileSync(join(f.domain.path,'proof'),'original');
 f.observer.finish({exitCode:0,timedOut:false});const terminal=f.terminal();
 for(const alter of [m=>m.files[0].offset++,m=>m.chunks[0].rawBytes++,m=>m.chunks[0].codec='unknown',m=>m.bytes++]){
  const m=structuredClone(terminal.archive);alter(m);assert.throws(()=>f.archive.verify(m,terminal.observation));
 }
 const g=fixture(t);g.observer.begin('change');fs.writeFileSync(join(g.domain.path,'proof'),'before');
 const observation=observePayload(g.domain),readSync=fs.readSync;let changed=false;
 fs.readSync=(...a)=>{const n=readSync(...a);if(!changed){changed=true;fs.writeFileSync(join(g.domain.path,'proof'),'after!');}return n;};
 try{assert.throws(()=>g.archive.capture(observation),/changed/);}finally{fs.readSync=readSync;}
 assert.equal(fs.readFileSync(join(g.domain.path,'proof'),'utf8'),'after!');
});
test('failed payload publication is retained, not reported complete, and fences the next occurrence',t=>{
 const f=fixture(t);f.observer.begin('produce');fs.writeFileSync(join(f.domain.path,'proof'),'keep this evidence');
 // A real conflicting object appears after the no-clobber check. Publication
 // must fail without replacing it or deleting the captured temporary bytes.
 const link=fs.linkSync;let injected=false;
 fs.linkSync=(from,to)=>{if(!injected){injected=true;fs.writeFileSync(to,'conflict');}return link(from,to);};
 try{assert.throws(()=>f.observer.finish({exitCode:0,timedOut:false}),/EEXIST/);}finally{fs.linkSync=link;}
 assert.equal(f.terminal().complete,false);assert.equal(f.terminal().retirementAllowed,false);
 assert(f.read().claims.some(c=>c.kind==='object-state'&&c.state==='FAILED'));
 const before=f.read();f.iteration(2);assert.throws(()=>f.observer.begin('next'),/unresolved/);
 assert.deepEqual(f.read(),before);assert.equal(before.used.payload,128*1024**2);
 assert.equal(fs.readFileSync(join(f.domain.path,'proof'),'utf8'),'keep this evidence');
 assert(fs.readdirSync(f.directory).some(n=>n.endsWith('.quota-writing')));
});
