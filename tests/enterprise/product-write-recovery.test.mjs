import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import {productTransaction} from '../../scripts/enterprise/product-transaction.mjs';
import {hash} from '../../scripts/enterprise/evidence.mjs';
import {gunzipSync} from 'node:zlib';
const binding={purpose:'PRODUCT_WRITE_FAULT_TEST'};
const before=Buffer.from('before'),after=Buffer.from('after');
function fixture(t){const p=fs.mkdtempSync(join(tmpdir(),'product-write-'));t.after(()=>fs.rmSync(p,{recursive:true,force:true}));fs.writeFileSync(join(p,'state.json'),before);return p;}
const replace=p=>productTransaction(p,binding,lease=>lease.replace('state.json',before,after));
const run=(p,helper,codec)=>spawnSync(process.execPath,[join(import.meta.dirname,'product-write-fixture.mjs'),p,helper??'-',codec??'raw'],{detached:true,encoding:'utf8'});
test('live owner check is read-only and refuses a changed fence',async t=>{
 const p=fixture(t);
 await productTransaction(p,binding,async lease=>{
  const path=join(p,'evidence/enterprise/gate.lock'),raw=fs.readFileSync(path),st=fs.statSync(path);
  for(let n=0;n<25;n++)await lease.check();
  assert.deepEqual(fs.readFileSync(path),raw);assert.equal(fs.statSync(path).mtimeMs,st.mtimeMs);
  assert.deepEqual(fs.readdirSync(join(p,'evidence/enterprise')),['gate.lock']);
 });
 const q=fixture(t);
 await assert.rejects(()=>productTransaction(q,binding,async lease=>{
  fs.writeFileSync(join(q,'evidence/enterprise/gate.lock'),'changed owned test fence');
  await lease.check();
 }),/ownership lost|helper/);
 assert.equal(fs.readFileSync(join(q,'state.json'),'utf8'),'before');
 assert.equal(fs.readFileSync(join(q,'evidence/enterprise/gate.lock'),'utf8'),'changed owned test fence');
});
test('lost acknowledgement retries exactly once; equal bytes without the exact journal grant no replay',async t=>{
 const p=fixture(t);await replace(p);
 const journal=fs.readdirSync(join(p,'evidence/enterprise/product-writes'));await replace(p);
 assert.deepEqual(fs.readdirSync(join(p,'evidence/enterprise/product-writes')),journal);
 assert.equal(fs.readFileSync(join(p,'state.json'),'utf8'),'after');
 const q=fixture(t);fs.writeFileSync(join(q,'state.json'),after);
 await assert.rejects(()=>replace(q),/compare-and-swap/);
 assert(!fs.existsSync(join(q,'evidence/enterprise/product-writes')));
});
test('exact partial projection and object bytes recover; foreign bytes and hardlinks remain fenced',async t=>{
 for(const mode of ['partial','foreign','hardlink']){
  const p=fixture(t);await replace(p);fs.writeFileSync(join(p,'state.json'),before);
  const name=fs.readdirSync(join(p,'evidence/enterprise/product-writes'))[0];
  const temp=join(p,'state.json.write-'+name.slice(0,-5));
  fs.writeFileSync(temp,mode==='foreign'?'alien':after.subarray(0,2));
  if(mode==='hardlink')fs.linkSync(temp,join(p,'foreign-link'));
  fs.writeFileSync(join(p,'evidence/enterprise/product-objects',hash(after)),after.subarray(0,2));
  if(mode==='partial'){await replace(p);assert.equal(fs.readFileSync(join(p,'state.json'),'utf8'),'after');assert(!fs.existsSync(temp));}
  else{await assert.rejects(()=>replace(p),/recovery/);assert.deepEqual(fs.readFileSync(join(p,'state.json')),before);}
 }
});
test('compressed recovery preserves exact bytes and refuses foreign prefixes and hardlinks',async t=>{
 for(const mode of ['partial','foreign','hardlink']){
  const p=fixture(t),write=()=>productTransaction(p,binding,lease=>lease.replaceCompressed('state.json',before,after));
  await write();fs.writeFileSync(join(p,'state.json'),before);
  const path=join(p,'evidence/enterprise/product-objects',hash(after)+'.gz'),packed=fs.readFileSync(path);
  fs.writeFileSync(path,mode==='foreign'?Buffer.from('alien'):packed.subarray(0,8));
  if(mode==='hardlink')fs.linkSync(path,join(p,'foreign-link'));
  if(mode==='partial'){await write();assert.deepEqual(fs.readFileSync(path),packed);assert.deepEqual(gunzipSync(packed),after);}
  else{await assert.rejects(write,/recovery/);assert.deepEqual(fs.readFileSync(join(p,'state.json')),before);}
 }
});
test('real process death at raw and compressed object, journal, staging and rename boundaries retains exact recoverable history',async t=>{
 const original=fs.readFileSync(resolve(import.meta.dirname,'../../scripts/enterprise/product-lock.py'),'utf8');
 for(const codec of ['raw','gzip'])for(const needle of ['                sync_dir(objects)','                exact_file(journal,record)','                exact_file(temp,raw)','                os.replace(temp,path); sync_dir(path.parent)']){
  const p=fixture(t),helper=join(p,'fault-helper.py');
  assert.equal(original.split(needle).length,2,'unique fault boundary');
  fs.writeFileSync(helper,original.replace(needle,needle+'\n                os.kill(os.getpid(), 9)'));
  const first=run(p,helper,codec);assert.equal(first.signal,'SIGKILL',first.stderr);
  assert(fs.existsSync(join(p,'evidence/enterprise/gate.lock')),'interrupted fence retained');
  let resumed;
  for(let n=0;n<30;n++){
   await sleep(20);resumed=run(p,undefined,codec);if(resumed.status===0)break;
   assert.match(resumed.stderr,/lock refused|writer PID\/group|Resource temporarily unavailable/);
  }
  if(resumed.status!==0){
   const fence=JSON.parse(fs.readFileSync(join(p,'evidence/enterprise/gate.lock')));
   const ps=spawnSync('/bin/ps',['-axo','pid,ppid,pgid,stat'],{encoding:'utf8'}).stdout.split('\n').filter(row=>row.trim().split(/\s+/)[2]===String(fence.identity.group));
   t.diagnostic(JSON.stringify({boundary:needle,fence,groupMembers:ps}));
  }
  assert.equal(resumed.status,0,resumed.stderr);
  assert.equal(fs.readFileSync(join(p,'state.json'),'utf8'),'after');
  assert(fs.readdirSync(join(p,'evidence/enterprise')).some(n=>n.startsWith('recovered-lock-')));
  const stored=fs.readFileSync(join(p,'evidence/enterprise/product-objects',hash(before)+(codec==='gzip'?'.gz':'')));
  assert.deepEqual(codec==='gzip'?gunzipSync(stored):stored,before);
 }
});
