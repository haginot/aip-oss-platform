import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync,spawn} from 'node:child_process';
import {createQuotaObjectStore,assertSealedQuotaObjects} from '../../scripts/native-controls/quota-object.mjs';
import {provisionQuotaHeadAt,readAnchoredQuotaAt,reserveAnchoredQuotaAt} from '../../scripts/native-controls/quota-head.mjs';
const binding={executionId:'quota-object-test',profileSha256:'a'.repeat(64)},genesis={profileSha256:binding.profileSha256};
const context={iteration:1,class:'provider',scope:'public',phase:1};
function fixture(t){
 const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'quota-object-'))),external=join(root,'external');
 for(const name of ['claims','head','output'])fs.mkdirSync(join(root,name),{mode:0o700});
 provisionQuotaHeadAt(external,genesis);t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const args=[external,genesis,join(root,'claims'),join(root,'head'),binding];
 const read=()=>readAnchoredQuotaAt(...args),reserve=c=>reserveAnchoredQuotaAt(...args,c);
 return {root,args,read,reserve,path:join(root,'output/event.json'),store:createQuotaObjectStore({read,reserve,authorize:()=>context})};
}
test('immutable owner record reserves before publication and exact replay is readonly',t=>{
 const f=fixture(t),raw=Buffer.from('{"phase":2}\n'),result=f.store.publish(f.path,raw),before=f.read();
 assert(!result.replayed);assert.equal(before.sequence,3);assertSealedQuotaObjects(before);
 assert.equal(before.claims[1].state,'WRITING');assert.equal(before.claims[2].state,'SEALED');
 assert(before.used.provider>=raw.length+65536);assert.deepEqual(fs.readFileSync(f.path),raw);
 assert(f.store.publish(f.path,raw).replayed);assert.deepEqual(f.read(),before);
 assert.throws(()=>f.store.publish(f.path,Buffer.from('different')),/request changed/);assert.deepEqual(f.read(),before);
});
test('changed bytes, missing file, replacement inode, hardlink and unclaimed files refuse without grants',t=>{
 for(const fault of ['bytes','missing','inode','hardlink','unclaimed']){
  const f=fixture(t),raw=Buffer.from('original');
  if(fault==='unclaimed')fs.writeFileSync(f.path,raw);else f.store.publish(f.path,raw);
  const before=f.read();
  if(fault==='bytes'){fs.chmodSync(f.path,0o600);fs.writeFileSync(f.path,'modified');}
  if(fault==='missing')fs.unlinkSync(f.path);
  if(fault==='inode'){fs.renameSync(f.path,f.path+'.old');fs.writeFileSync(f.path,raw);}
  if(fault==='hardlink')fs.linkSync(f.path,f.path+'.link');
  assert.throws(()=>f.store.publish(f.path,raw));assert.deepEqual(f.read(),before);
  if(fault!=='unclaimed')assert.throws(()=>assertSealedQuotaObjects(f.read()));
 }
});
test('failure is terminal and does not refund the original reservation',t=>{
 const f=fixture(t),raw=Buffer.from('payload');let calls=0;
 const store=createQuotaObjectStore({read:f.read,authorize:()=>context,reserve:c=>{
  const r=f.reserve(c);if(++calls===2)fs.writeFileSync(f.path,'conflicting writer');return r;
 }});
 assert.throws(()=>store.publish(f.path,raw),/EEXIST/);
 assert.equal(f.read().claims.at(-1).state,'FAILED');assert.throws(()=>assertSealedQuotaObjects(f.read()),/unresolved/);
 const before=f.read();assert.throws(()=>f.store.publish(f.path,raw),/incomplete or failed/);assert.deepEqual(f.read(),before);
 assert.equal(fs.readFileSync(f.path,'utf8'),'conflicting writer');
 assert(fs.readdirSync(join(f.root,'output')).some(n=>n.endsWith('.quota-writing')),'failed original bytes retained');
});
function childCode(f,boundary){
 return `import fs from 'node:fs';
 import {createQuotaObjectStore} from ${JSON.stringify(new URL('../../scripts/native-controls/quota-object.mjs',import.meta.url).href)};
 import {readAnchoredQuotaAt,reserveAnchoredQuotaAt} from ${JSON.stringify(new URL('../../scripts/native-controls/quota-head.mjs',import.meta.url).href)};
 const args=${JSON.stringify(f.args)},target=${JSON.stringify(f.path)};
 const original=fs.linkSync;
 if(${JSON.stringify(boundary)}==='publication')fs.linkSync=(...a)=>{original(...a);process.kill(process.pid,'SIGKILL');};
 const store=createQuotaObjectStore({read:()=>readAnchoredQuotaAt(...args),authorize:()=>(${JSON.stringify(context)}),reserve:c=>{
 const r=reserveAnchoredQuotaAt(...args,c);
 if(c.state===${JSON.stringify(boundary)})process.kill(process.pid,'SIGKILL');return r;}});
 store.publish(target,Buffer.from('payload'));`;
}
test('real SIGKILL at writing and publication leaves a nonreusable charged record',t=>{
 for(const boundary of ['WRITING','publication']){
  const f=fixture(t),r=spawnSync(process.execPath,['--input-type=module','-e',childCode(f,boundary)]);
  assert.equal(r.signal,'SIGKILL',r.stderr.toString());const before=f.read();
  assert.equal(before.claims.at(-1).state,'WRITING');assert.throws(()=>assertSealedQuotaObjects(before),/unresolved/);
  assert.throws(()=>f.store.publish(f.path,Buffer.from('payload')),/incomplete or failed/);assert.deepEqual(f.read(),before);
 }
});
test('concurrent processes publish at most one record and cannot duplicate the grant',async t=>{
 const f=fixture(t);
 const run=()=>new Promise((resolve,reject)=>{const c=spawn(process.execPath,['--input-type=module','-e',childCode(f,'none')],{stdio:'ignore'});c.on('error',reject);c.on('exit',code=>resolve(code));});
 const results=await Promise.all([run(),run()]);assert(results.includes(0));
 assert.equal(f.read().sequence,3);assert.equal(f.read().claims.filter(c=>c.object).length,1);
 assertSealedQuotaObjects(f.read());assert.equal(fs.readFileSync(f.path,'utf8'),'payload');
});
test('settlement cannot repeat a terminal state or change occurrence',t=>{
 const f=fixture(t);f.store.publish(f.path,Buffer.from('payload'));
 const last=f.read().claims.at(-1),before=f.read();
 assert.throws(()=>f.reserve({...last,id:'second-seal'}),/invalid object transition/);
 assert.throws(()=>f.reserve({...last,id:'other-occurrence',iteration:2}),/occurrence changed/);
 assert.deepEqual(f.read(),before);
});
test('settlement cannot skip WRITING, change bytes or exceed its reserved allocation',t=>{
 const original=fixture(t);original.store.publish(original.path,Buffer.from('payload'));
 const [grant,writing,sealed]=original.read().claims;
 const f=fixture(t);f.reserve(grant);
 assert.throws(()=>f.reserve(sealed),/invalid object transition/);
 f.reserve(writing);const before=f.read();
 assert.throws(()=>f.reserve({...sealed,receipt:{...sealed.receipt,allocatedBytes:grant.bytes+1}}),/exceeds reservation/);
 assert.throws(()=>f.reserve({...sealed,receipt:{...sealed.receipt,object:{...grant.object,contentBytes:1}}}),/content differs/);
 assert.deepEqual(f.read(),before);
});
