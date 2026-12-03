import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {gzipSync} from 'node:zlib';
import {storeBlob,baselineStore,EvidenceReadPort} from '../../scripts/enterprise/retention.mjs';
import {captureBaselineBundle} from '../../scripts/enterprise/baseline-bundle.mjs';
import {hash,snapshot} from '../../scripts/enterprise/evidence.mjs';
const fixture=t=>{const p=fs.mkdtempSync(join(tmpdir(),'retained-blob-'));t.after(()=>fs.rmSync(p,{recursive:true,force:true}));return p;};
function seed(root,raw){fs.mkdirSync(join(root,'objects'),{recursive:true});const path=join(root,'objects',hash(raw)+'.gz');fs.writeFileSync(path,gzipSync(raw,{level:0}));return path;}
test('valid alternative encoding is reused byte-for-byte and remains readable through the exact map',t=>{
 const root=fixture(t),raw=Buffer.alloc(64,65),path=seed(root,raw),packed=fs.readFileSync(path),before=fs.statSync(path);
 const ref=storeBlob(root,raw,packed.length);assert.equal(ref.compressedBytes,packed.length);assert.equal(ref.compressedSha256,hash(packed));
 assert.deepEqual(storeBlob(root,raw,packed.length),ref);assert.equal(fs.statSync(path).ino,before.ino);assert.deepEqual(fs.readFileSync(path),packed);
 const map=JSON.stringify({schemaVersion:1,purpose:'EXACT_EVIDENCE_RELOCATION',entries:[{original:'old/result',...ref}]});fs.writeFileSync(join(root,'map.json'),map);
 assert.deepEqual(new EvidenceReadPort(root,'map.json',hash(map)).read('old/result',hash(raw)),raw);
});
test('existing encoding must fit the requested compressed reservation without rewriting history',t=>{
 const root=fixture(t),raw=Buffer.alloc(8192,65),path=seed(root,raw),before=fs.readFileSync(path);
 assert(gzipSync(raw,{level:9}).length<256&&before.length>256);
 assert.throws(()=>storeBlob(root,raw,256),/reservation/);
 assert.deepEqual(fs.readFileSync(path),before);assert.equal(fs.readdirSync(join(root,'objects')).length,1);
});
test('existing hardlinked object cannot be reused as an independent retained blob',t=>{
 const root=fixture(t),raw=Buffer.from('retained bytes'),path=seed(root,raw),before=fs.readFileSync(path);
 fs.linkSync(path,join(root,'foreign-alias'));
 assert.throws(()=>storeBlob(root,raw,4096),/independent regular/);
 assert.deepEqual(fs.readFileSync(path),before);assert.deepEqual(fs.readFileSync(join(root,'foreign-alias')),before);
});
test('baseline preflight counts actual existing encodings against the aggregate bound',t=>{
 const root=fixture(t),store=join(root,baselineStore);fs.mkdirSync(join(root,'evidence'));
 for(const name of ['a','b']){const raw=Buffer.alloc(50,name.charCodeAt(0));fs.writeFileSync(join(root,'evidence',name),raw);seed(store,raw);}
 const before=snapshot(root,['evidence']);
 assert.throws(()=>captureBaselineBundle(root,root,{rawBytes:200,fileBytes:100,compressedBytes:100}),/compressed reservation/);
 assert.deepEqual(snapshot(root,['evidence']),before);
});
