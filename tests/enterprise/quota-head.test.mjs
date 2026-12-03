import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {provisionQuotaHeadAt,readAnchoredQuotaAt,reserveAnchoredQuotaAt} from '../../scripts/native-controls/quota-head.mjs';
const genesis={purpose:'EXTERNAL_QUOTA_GENESIS',project:'/fixture',profileSha256:'a'.repeat(64)},binding={executionId:'real-store-test',profileSha256:genesis.profileSha256};
const claim={id:'source',kind:'bytes',class:'source',bytes:4096,iteration:1,objects:1};
function fixture(t){
 const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'quota-head-'))),external=join(root,'external'),journal=join(root,'claims'),head=join(root,'local');
 for(const p of [journal,head])fs.mkdirSync(p,{mode:0o700});provisionQuotaHeadAt(external,genesis);
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const args=[external,genesis,journal,head,binding];
 return {root,external,journal,head,args,read:()=>readAnchoredQuotaAt(...args),reserve:(c=claim)=>reserveAnchoredQuotaAt(...args,c)};
}
test('external head prevents rollback of both local stores; exact replay makes no writes',t=>{
 const f=fixture(t);f.reserve();const log=fs.readFileSync(join(f.external,'events.jsonl'));
 assert(f.reserve().replayed);assert.deepEqual(fs.readFileSync(join(f.external,'events.jsonl')),log);
 assert.throws(()=>f.reserve({...claim,bytes:1}),/payload differs/);assert.deepEqual(fs.readFileSync(join(f.external,'events.jsonl')),log);
 for(const p of [f.journal,f.head])for(const n of fs.readdirSync(p))fs.unlinkSync(join(p,n));
 assert.throws(f.read,/entire quota ledger rolled back/);assert.throws(()=>f.reserve(),/rolled back/);
 assert.deepEqual(fs.readFileSync(join(f.external,'events.jsonl')),log);
});
test('external loss, changed binding, stale lock and partial append refuse without local mutation',t=>{
 for(const fault of ['missing','binding','lock','partial']){
  const f=fixture(t);f.reserve();const before=fs.readdirSync(f.journal);
  if(fault==='missing')fs.unlinkSync(join(f.external,'genesis.json'));
  if(fault==='binding')fs.writeFileSync(join(f.external,'genesis.json'),JSON.stringify({...genesis,project:'/other'}));
  if(fault==='lock')fs.writeFileSync(join(f.external,'writer.lock'),'dead or reused PID is not release');
  if(fault==='partial')fs.appendFileSync(join(f.external,'events.jsonl'),'{');
  assert.throws(f.read);assert.throws(()=>f.reserve({...claim,id:'next'}));assert.deepEqual(fs.readdirSync(f.journal),before);
 }
});
test('real SIGKILL after external fsync cannot resurrect a granted quota after local rollback',t=>{
 for(const boundary of ['intent','result']){
  const f=fixture(t),mod=new URL('../../scripts/native-controls/quota-head.mjs',import.meta.url).href,log=join(f.external,'events.jsonl');
  const code=`import fs from 'node:fs';import {reserveAnchoredQuotaAt} from ${JSON.stringify(mod)};
   const original=fs.fsyncSync;fs.fsyncSync=function(fd){original(fd);const s=fs.readFileSync(${JSON.stringify(log)},'utf8');if(s.includes('"kind":"${boundary}"'))process.kill(process.pid,'SIGKILL');};
   reserveAnchoredQuotaAt(...${JSON.stringify(f.args)},${JSON.stringify(claim)});`;
  const result=spawnSync(process.execPath,['--input-type=module','-e',code],{stdio:'pipe'});assert.equal(result.signal,'SIGKILL',result.stderr.toString());
  assert.throws(f.read,/unresolved writer/);assert.throws(()=>f.reserve(),/unresolved writer/);
  assert(fs.readFileSync(log,'utf8').includes('"kind":"'+boundary+'"'));
 }
});
