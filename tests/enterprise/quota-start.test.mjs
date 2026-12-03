import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startQuotaStorage,publishQuotaFailure} from '../../scripts/native-controls/quota-start.mjs';
import {provisionQuotaHeadAt,readAnchoredQuotaAt,reserveAnchoredQuotaAt} from '../../scripts/native-controls/quota-head.mjs';
function fixture(t){
 const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'quota-start-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const name of ['diagnostic','claims','head'])fs.mkdirSync(join(root,name),{mode:0o700});
 const binding={executionId:'startup-test',profileSha256:'a'.repeat(64)},genesis={profileSha256:binding.profileSha256};
 const external=join(root,'external');provisionQuotaHeadAt(external,genesis);
 const args=[external,genesis,join(root,'claims'),join(root,'head'),binding];
 const domains=Object.fromEntries(['source','provider','metadata','diagnostic'].map(role=>[role,{bytes:2*1024**2,path:join(root,'diagnostic')}]));
 return {root,binding,domains,reserve:c=>reserveAnchoredQuotaAt(...args,c),read:()=>readAnchoredQuotaAt(...args)};
}
test('quota startup grants all persistent classes and reuses physical diagnostic reserve for failure',t=>{
 const f=fixture(t),reservation=startQuotaStorage(f);
 assert.equal(f.read().sequence,4);assert.equal(fs.statSync(reservation.path).ino,reservation.ino);
 assert(fs.statSync(reservation.path).blocks*512>=1024**2);
 const target=publishQuotaFailure(reservation,f.binding,new Error('actual failed attempt'));
 assert.equal(fs.statSync(target).ino,reservation.ino);assert(!fs.existsSync(reservation.path));
 assert.equal(JSON.parse(fs.readFileSync(target)).message,'actual failed attempt');
 assert.equal(f.read().sequence,4,'failure must not require another allocation grant');
});
test('refused startup has no diagnostic writes; incomplete or repeated start never refunds claims',t=>{
 const f=fixture(t);
 assert.throws(()=>startQuotaStorage({...f,reserve:()=>{throw Error('capacity refused');}}),/capacity refused/);
 assert.deepEqual(fs.readdirSync(f.domains.diagnostic.path),[]);assert.equal(f.read().sequence,0);
 const r=startQuotaStorage(f),before=f.read();
 assert.throws(()=>startQuotaStorage(f),/EEXIST/);assert.deepEqual(f.read(),before);
 assert.equal(fs.statSync(r.path).ino,r.ino);
});
test('failure publication refuses replaced reserve, hardlinks and existing evidence without changing them',t=>{
 for(const fault of ['replacement','hardlink','existing']){
  const f=fixture(t),r=startQuotaStorage(f),target=join(f.domains.diagnostic.path,'failure-'+f.binding.executionId+'.json');
  if(fault==='replacement'){fs.renameSync(r.path,r.path+'.original');fs.writeFileSync(r.path,'other');}
  if(fault==='hardlink')fs.linkSync(r.path,r.path+'.other');
  if(fault==='existing')fs.writeFileSync(target,'previous');
  const before=fs.readFileSync(r.path);
  assert.throws(()=>publishQuotaFailure(r,f.binding,'new'),/reserve changed|already exists/);
  assert.deepEqual(fs.readFileSync(r.path),before);
  if(fault==='existing')assert.equal(fs.readFileSync(target,'utf8'),'previous');
 }
});
