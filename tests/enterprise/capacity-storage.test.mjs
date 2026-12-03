import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {gunzipSync,gzipSync} from 'node:zlib';
import {commitReservation,readCapacityLedger,emptyLedger,nextReservation} from '../../scripts/enterprise/capacity-ledger.mjs';
import {productTransaction,encode} from '../../scripts/enterprise/product-transaction.mjs';
import {hash,snapshot} from '../../scripts/enterprise/evidence.mjs';
const operation=i=>({kind:'reserve',nonce:'storage-nonce-'+String(i).padStart(6,'0'),reservation:{id:'export-'+i,role:'export',bytes:1,status:'LIVE'}});
function fixture(t){const root=fs.mkdtempSync(join(tmpdir(),'capacity-storage-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;}
const objectDir=root=>join(root,'evidence/enterprise/product-objects');
test('persisted capacity generations use lossless bounded objects and exact replay adds no bytes',async t=>{
 const root=fixture(t);let logical=0;
 for(let i=0;i<32;i++){
  await commitReservation(root,i,operation(i));
  const raw=fs.readFileSync(join(root,'ledger.json'));logical+=raw.length;
  assert.equal(readCapacityLedger(root).sha256,hash(raw));
 }
 const files=fs.readdirSync(objectDir(root));assert.equal(files.length,32);
 assert(files.every(n=>/^[a-f0-9]{64}\.gz$/.test(n)),'capacity snapshots must be compressed');
 let stored=0;
 for(const n of files){const b=fs.readFileSync(join(objectDir(root),n));stored+=b.length;assert.equal(hash(gunzipSync(b)),n.slice(0,-3));}
 assert(stored<logical/3,'actual retained snapshots must be smaller than one third of raw history');
 const before=snapshot(root,fs.readdirSync(root));
 assert.equal((await commitReservation(root,0,operation(0))).replayed,true);
 assert.deepEqual(snapshot(root,fs.readdirSync(root)),before);
 t.diagnostic(JSON.stringify({generations:32,logicalObjectBytes:logical,storedObjectBytes:stored}));
});
test('legacy raw capacity history remains byte-identical beside new compressed generations',async t=>{
 const root=fixture(t),first=encode(nextReservation(emptyLedger(),0,operation(0)));
 await productTransaction(root,{purpose:'EXTERNAL_CAPACITY_LEDGER',root},lease=>lease.replace('ledger.json',null,first));
 const legacy=snapshot(root,['evidence/enterprise/product-writes','evidence/enterprise/product-objects']);
 await commitReservation(root,1,operation(1));
 for(const e of legacy.entries)assert.equal(hash(fs.readFileSync(join(root,e.path))),e.sha256);
 assert(fs.readdirSync(objectDir(root)).some(n=>n.endsWith('.gz')),'new capacity snapshot must be compressed');
 assert.equal(readCapacityLedger(root).value.generation,2);
});
test('compressed capacity corruption refuses before writer admission without altering evidence',async t=>{
 for(const fault of ['payload','hardlink','raw-bound','stored-hash','expansion','orphan'])await t.test(fault,async t=>{
  const root=fixture(t);await commitReservation(root,0,operation(0));
  const dir=objectDir(root),name=fs.readdirSync(dir).find(n=>n.endsWith('.gz'));assert(name,'compressed snapshot required');
  const path=join(dir,name);
  if(fault==='payload')fs.appendFileSync(path,'junk');
  if(fault==='hardlink')fs.linkSync(path,join(root,'alias'));
  if(fault==='orphan')fs.writeFileSync(join(dir,'f'.repeat(64)+'.gz'),gzipSync('orphan'));
  if(fault==='raw-bound'||fault==='stored-hash'||fault==='expansion'){
   const jd=join(root,'evidence/enterprise/product-writes'),jn=fs.readdirSync(jd)[0],record=JSON.parse(fs.readFileSync(join(jd,jn)));
   if(fault==='raw-bound')record.objects.at(-1).rawBytes=16*1024**2+1;
   else if(fault==='stored-hash')record.objects.at(-1).sha256='0'.repeat(64);
   else {
    const packed=gzipSync(Buffer.alloc(record.objects.at(-1).rawBytes+1));fs.writeFileSync(path,packed);
    record.objects.at(-1).bytes=packed.length;record.objects.at(-1).sha256=hash(packed);
   }
   const raw=Buffer.from(JSON.stringify(record));fs.unlinkSync(join(jd,jn));fs.writeFileSync(join(jd,hash(raw)+'.json'),raw);
  }
  const before=snapshot(root,fs.readdirSync(root));
  assert.throws(()=>readCapacityLedger(root));
  await assert.rejects(()=>commitReservation(root,1,operation(1)));
  assert.deepEqual(snapshot(root,fs.readdirSync(root)),before);
  assert(!fs.existsSync(join(root,'evidence/enterprise/gate.lock')));
 });
});
