import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {selectQuotaDomainReservations} from '../../scripts/native-controls/quota-head.mjs';
// Selection protocol only; actual mounts and external authority are verified by
// verifyQuotaCapacity and inspectHardDomain in the production binding path.
function fixture(){
 const domains=Object.fromEntries(['source','metadata','provider','scratch','output','diagnostic'].map((role,n)=>
  [role,{path:'/hot/'+role,device:100+n,inode:200+n,bytes:2*1024**2}]));
 const ledger={schemaVersion:2,stage:'REGULAR',reservations:[
  {id:'hot',status:'LIVE',role:'hot',bytes:32*1024**2,domain:{path:'/hot',device:1,inode:2}},
  ...Object.entries(domains).map(([role,d])=>({id:role,status:'LIVE',role:'scratch',parent:'hot',bytes:d.bytes,domain:{path:d.path,device:d.device,inode:d.inode}}))]};
 return {domains,ledger};
}
test('all six exact live suballocations are selected without mutation',()=>{
 const f=fixture(),before=structuredClone(f);
 assert.deepEqual(selectQuotaDomainReservations(f.ledger,f.domains),Object.fromEntries(Object.keys(f.domains).map(k=>[k,k])));
 assert.deepEqual(f,before);
});
test('missing, stale, aliased, wrongly charged and oversubscribed mounts refuse',()=>{
 for(const mutate of [
  f=>f.ledger.reservations.pop(),
  f=>f.ledger.reservations.at(-1).status='RETIRED',
  f=>f.ledger.reservations.at(-1).parent='export',
  f=>f.ledger.reservations.at(-1).role='export',
  f=>f.ledger.reservations.at(-1).bytes++,
  f=>f.ledger.reservations.at(-1).domain.inode++,
  f=>f.ledger.reservations.at(-1).domain.device++,
  f=>f.ledger.reservations.at(-1).domain.path='/hot/other',
  f=>f.ledger.reservations.push({...f.ledger.reservations.at(-1),id:'duplicate-device'}),
  f=>f.ledger.reservations.push({...f.ledger.reservations[0]}),
  f=>f.domains.output.device=f.domains.source.device,
  f=>f.domains.output.path='/hot-other/output',
  f=>f.ledger.reservations.push({id:'old',parent:'hot',status:'RETIRED',bytes:32*1024**2}),
  f=>f.ledger.reservations[0].status='RETIRED',
  f=>f.ledger.stage='ENGINEERING',
  f=>delete f.domains.scratch,
 ]){
  const f=fixture();mutate(f);const before=structuredClone(f);
  assert.throws(()=>selectQuotaDomainReservations(f.ledger,f.domains));assert.deepEqual(f,before);
 }
});
test('actual external-head verifier binds class reservations before returning without mutation',async t=>{
 const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'quota-domains-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const ledgerRoot=join(root,'ledger'),namespace=join(root,'heads');
 fs.mkdirSync(ledgerRoot,{mode:0o700});fs.mkdirSync(namespace,{mode:0o700});
 const hash=b=>createHash('sha256').update(b).digest('hex'),encode=v=>Buffer.from(JSON.stringify(v)+'\n');
 const f=fixture();Object.assign(f.ledger,{generation:1});
 // Use real directories/inodes and the production hard-domain inspector.
 // Only mount device/capacity observations are simulated; this is not a
 // native APFS qualification.
 const hot=join(root,'hot');fs.mkdirSync(hot);
 f.ledger.reservations[0].domain.path=hot;
 for(const [role,d] of Object.entries(f.domains)){
  d.path=join(hot,role);fs.mkdirSync(d.path);d.inode=fs.lstatSync(d.path).ino;
  Object.assign(f.ledger.reservations.find(r=>r.id===role).domain,{path:d.path,inode:d.inode});
 }
 const devices=new Map(Object.values(f.domains).map(d=>[d.path,d.device]));
 const capacities=new Map(Object.values(f.domains).map(d=>[d.path,d.bytes]));
 const lstat=fs.lstatSync,statfs=fs.statfsSync;
 t.mock.method(fs,'lstatSync',(path,...args)=>{const st=lstat(path,...args);if(devices.has(path))st.dev=devices.get(path);return st;});
 t.mock.method(fs,'statfsSync',(path,...args)=>capacities.has(path)?{blocks:capacities.get(path)/4096,bsize:4096,bavail:256}:statfs(path,...args));
 f.ledger.reservations.push({id:'exports',status:'LIVE',role:'export',bytes:128*1024**2},
  {id:'quota-head',status:'LIVE',role:'export',parent:'exports',bytes:64*1024**2});
 const raw=encode(f.ledger),base=join(namespace,hash(ledgerRoot));fs.mkdirSync(base,{mode:0o700});
 const intent={purpose:'EXTERNAL_CAPACITY_HEAD',ledgerRoot,sequence:1,previousHeadSha256:null,beforeSha256:null,afterSha256:hash(raw)};
 const intentRaw=encode(intent),resultRaw=encode({purpose:'EXTERNAL_CAPACITY_HEAD',ledgerRoot,sequence:1,intentSha256:hash(intentRaw)});
 const paths=[join(ledgerRoot,'ledger.json'),join(base,'00000001-intent.json'),join(base,'00000001-result.json')];
 for(const [n,bytes] of [raw,intentRaw,resultRaw].entries())fs.writeFileSync(paths[n],bytes,{mode:0o600});
 const capacity={ledgerRoot,generation:1,ledgerSha256:hash(raw),headSha256:hash(resultRaw),reservationId:'quota-head'};
 // Relocate only the fixed external namespace into this owned fixture. All
 // production hash/head/permission and domain-selection logic remains intact.
 const sourceURL=new URL('../../scripts/native-controls/quota-head.mjs',import.meta.url);
 const source=fs.readFileSync(sourceURL,'utf8').replace("'/Users/haginota/.local/state/aip-takt-recovery/fresh-capacity-heads-v2'",JSON.stringify(namespace))
  .replace(/(from\s+['"])(\.[^'"]+)(['"])/g,(_,a,p,b)=>a+new URL(p,sourceURL).href+b);
 const modulePath=join(root,'verifier.mjs');fs.writeFileSync(modulePath,source);
 const {verifyQuotaCapacity}=await import(pathToFileURL(modulePath));
 const snapshot=()=>paths.map(p=>({bytes:fs.readFileSync(p),inode:fs.statSync(p).ino,mtime:fs.statSync(p).mtimeMs}));
 const before=snapshot();verifyQuotaCapacity(capacity,f.domains);assert.deepEqual(snapshot(),before);
 for(const field of ['bytes','inode','device']){
  const domains=structuredClone(f.domains);domains.provider[field]++;
  assert.throws(()=>verifyQuotaCapacity(capacity,domains));assert.deepEqual(snapshot(),before);
 }
 // Unchanged ledger/profile bytes must not authorize use of a changed mount.
 for(const d of Object.values(f.domains)){
  devices.set(d.path,d.device+1000);
  assert.throws(()=>verifyQuotaCapacity(capacity,f.domains),/device changed/);assert.deepEqual(snapshot(),before);
  devices.set(d.path,d.device);
  capacities.set(d.path,d.bytes+4096);
  assert.throws(()=>verifyQuotaCapacity(capacity,f.domains),/exceeds reservation/);assert.deepEqual(snapshot(),before);
  capacities.set(d.path,d.bytes);
  const held=d.path+'-held';fs.renameSync(d.path,held);fs.mkdirSync(d.path);
  assert.throws(()=>verifyQuotaCapacity(capacity,f.domains),/inode changed/);assert.deepEqual(snapshot(),before);
  fs.rmdirSync(d.path);fs.symlinkSync(held,d.path);
  assert.throws(()=>verifyQuotaCapacity(capacity,f.domains),/canonical/);assert.deepEqual(snapshot(),before);
  fs.unlinkSync(d.path);fs.renameSync(held,d.path);
  verifyQuotaCapacity(capacity,f.domains);
 }
 fs.writeFileSync(paths[0],encode({...f.ledger,reservations:f.ledger.reservations.filter(r=>r.id!=='provider')}));
 assert.throws(()=>verifyQuotaCapacity(capacity,f.domains),/ledger changed/);
 const changed=snapshot();assert.throws(()=>verifyQuotaCapacity({...capacity,ledgerSha256:hash(changed[0].bytes)},f.domains));assert.deepEqual(snapshot(),changed);
});
