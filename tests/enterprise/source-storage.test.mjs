import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {encodeSourceStorage,decodeSourceStorage,readSourceStorage,sourceStorageLimits} from '../../scripts/native-controls/source-storage.mjs';
import {productTransaction} from '../../scripts/enterprise/product-transaction.mjs';
import {bootstrapExecutables} from '../../scripts/enterprise/bootstrap-executables.mjs';
const raw=Buffer.from('{\n "schemaVersion": 1, "purpose": "FRESH_ENTRY_RELEASE_SOURCE", "files": []\n}\n');
test('source storage preserves exact whitespace and legacy bytes without granting authority',()=>{
 assert.deepEqual(decodeSourceStorage(raw),raw);
 assert.deepEqual(decodeSourceStorage(encodeSourceStorage(raw)),raw);
 const large=Buffer.from(JSON.stringify({purpose:'FRESH_ENTRY_RELEASE_SOURCE',files:'required original bytes '.repeat(1500000)}));
 const packed=encodeSourceStorage(large);assert(packed.length<large.length/100);
 assert.deepEqual(decodeSourceStorage(packed),large);
});
test('source storage rejects corrupt digests, bounds, noncanonical data and nested envelopes',()=>{
 const valid=JSON.parse(encodeSourceStorage(raw));
 for(const patch of [{rawSha256:'0'.repeat(64)},{packedSha256:'0'.repeat(64)},{rawBytes:raw.length-1},
  {rawBytes:sourceStorageLimits.raw+1},{packedBytes:sourceStorageLimits.packed+1},{data:valid.data+'\n'},
  {schemaVersion:2},{extra:true},{codec:'raw'}])assert.throws(()=>decodeSourceStorage(Buffer.from(JSON.stringify({...valid,...patch}))));
 assert.throws(()=>encodeSourceStorage(encodeSourceStorage(raw)),/nested/);
});
test('source storage reads a regular file but refuses aliases and hardlinks without writes',t=>{
 const root=fs.mkdtempSync(join(tmpdir(),'source-storage-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const path=join(root,'source.json'),stored=encodeSourceStorage(raw);fs.writeFileSync(path,stored);
 assert.deepEqual(readSourceStorage(path),raw);fs.symlinkSync(path,join(root,'alias'));
 assert.throws(()=>readSourceStorage(join(root,'alias')),/file/);
 fs.linkSync(path,join(root,'hardlink'));assert.throws(()=>readSourceStorage(path),/file/);
 assert.deepEqual(fs.readFileSync(path),stored);
});
test('the real product writer uses decoded executable bindings and corrupt storage refuses before writes',async t=>{
 const root=fs.mkdtempSync(join(tmpdir(),'source-writer-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const dir=join(root,'evidence/fresh-release');fs.mkdirSync(dir,{recursive:true});
 const path=join(dir,'source.json');
 const stored=encodeSourceStorage(Buffer.from(JSON.stringify({purpose:'FRESH_ENTRY_RELEASE_SOURCE',bootstrapExecutables:bootstrapExecutables()})));
 fs.writeFileSync(path,stored);
 await productTransaction(root,{purpose:'SOURCE_STORAGE_FIXTURE_NOT_APPROVAL'},lease=>lease.publish('result.json',Buffer.from('real writer')));
 assert.equal(fs.readFileSync(join(root,'result.json'),'utf8'),'real writer');
 const before=fs.readdirSync(root),bad=JSON.parse(stored);bad.rawSha256='0'.repeat(64);fs.writeFileSync(path,JSON.stringify(bad));
 await assert.rejects(()=>productTransaction(root,{purpose:'SOURCE_STORAGE_FIXTURE_NOT_APPROVAL'},()=>assert.fail('corrupt source admitted')),/source raw hash/);
 assert.deepEqual(fs.readdirSync(root),before);assert.equal(fs.readFileSync(join(root,'result.json'),'utf8'),'real writer');
});
