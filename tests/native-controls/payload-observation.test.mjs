import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {createPayloadObserver} from '../../scripts/native-controls/payload-observation.mjs';
import {createQuotaObjectStore} from '../../scripts/native-controls/quota-object.mjs';
import {provisionQuotaHeadAt,readAnchoredQuotaAt,reserveAnchoredQuotaAt} from '../../scripts/native-controls/quota-head.mjs';

function fixture(t){
 const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'observer-terminal-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const name of ['claims','head','output','events'])fs.mkdirSync(join(root,name),{mode:0o700});
 const binding={executionId:'terminal-test',profileSha256:'a'.repeat(64)},genesis={profileSha256:binding.profileSha256};
 const external=join(root,'external');provisionQuotaHeadAt(external,genesis);
 const args=[external,genesis,join(root,'claims'),join(root,'head'),binding];
 const read=()=>readAnchoredQuotaAt(...args),reserve=c=>reserveAnchoredQuotaAt(...args,c);
 const path=join(root,'output'),s=fs.statSync(path),domain={path,device:s.dev,inode:s.ino,bytes:128*1024**2};
 let iteration=1,contextError;
 const store=createQuotaObjectStore({read,reserve,authorize:()=>({iteration,class:'provider',scope:'public',phase:2})});
 const observer=createPayloadObserver({domain,directory:join(root,'events'),executionId:binding.executionId,
  context:()=>{if(contextError)throw contextError;return {iteration};},read,reserve,publish:(p,b)=>store.publish(p,b)});
 const terminalPath=join(root,'events','payload-terminal-test-1-after.json');
 return {observer,read,terminalPath,contextError:e=>contextError=e,iteration:n=>iteration=n};
}

test('changed terminal occurrence records failure for the acquired observation and releases it',t=>{
 const f=fixture(t);f.observer.begin('command');f.iteration(2);
 assert.throws(()=>f.observer.finish({exitCode:0,timedOut:false}),/payload occurrence changed/);
 const terminal=JSON.parse(fs.readFileSync(f.terminalPath));
 assert.equal(terminal.iteration,1);assert.equal(terminal.complete,false);assert.equal(terminal.retirementAllowed,false);
 const before=f.read();
 assert.throws(()=>f.observer.finish({exitCode:0,timedOut:false}),/not running/);
 assert.throws(()=>f.observer.begin('next'),/prior payload observation unresolved/);assert.deepEqual(f.read(),before);
});

for(const publicationFailure of [false,true]){
 test(`capture error precedes terminal context/publication failures (${publicationFailure}) and releases observation`,t=>{
  const f=fixture(t),primary=Error('capture already failed'),contextError=Error('terminal context failed'),secondary=Error('failure record write refused');
  f.observer.begin('command');f.contextError(contextError);
  if(publicationFailure){
   const open=fs.openSync;
   t.mock.method(fs,'openSync',(path,...args)=>{
    if(String(path).endsWith('.quota-writing'))throw secondary;
    return open(path,...args);
   });
  }
  assert.throws(()=>f.observer.finish({exitCode:0,timedOut:false},primary),error=>error===primary);
  const before=f.read();assert.equal(before.used.payload,128*1024**2);
  if(publicationFailure){
   assert(!fs.existsSync(f.terminalPath));
   const grant=before.claims.find(c=>c.object?.path===f.terminalPath);assert(grant);
   assert(before.claims.some(c=>c.grantId===grant.id&&c.state==='FAILED'),'failed publication remains journaled');
  }else{
   const terminal=JSON.parse(fs.readFileSync(f.terminalPath));
   assert.equal(terminal.complete,false);assert.equal(terminal.retirementAllowed,false);
   assert.equal(terminal.errorSha256,createHash('sha256').update(String(primary)).digest('hex'));
  }
  assert.throws(()=>f.observer.finish({exitCode:0,timedOut:false}),/not running/);
  f.contextError(undefined);
  assert.throws(()=>f.observer.begin('next'),publicationFailure?/publication incomplete/:/unresolved/);
  assert.deepEqual(f.read(),before);
 });
}
