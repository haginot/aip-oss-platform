import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {packFrozenSource,readFrozenSource} from '../../scripts/native-controls/frozen-source.mjs';
test('frozen source preserves exact bytes and rejects packed/raw changes, aliases and expansion bounds',t=>{
 const root=fs.mkdtempSync(join(tmpdir(),'frozen-source-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const raw=Buffer.from(JSON.stringify({files:[{path:'unknown authored file',sha256:'a'.repeat(64)}],runtime:'bound '.repeat(1000)})+'\n');
 const {packed,identity}=packFrozenSource(raw),path=join(root,'source.json.gz');fs.writeFileSync(path,packed);
 assert.deepEqual(readFrozenSource(path,identity),raw);assert(packed.length<raw.length);
 assert.throws(()=>readFrozenSource(path,{...identity,sha256:'0'.repeat(64)}),/raw hash/);
 assert.throws(()=>readFrozenSource(path,{...identity,rawBytes:1}));
 assert.throws(()=>readFrozenSource(path,{...identity,rawBytes:65*1024**2}),/bound/);
 const alias=join(root,'alias');fs.symlinkSync(path,alias);assert.throws(()=>readFrozenSource(alias,identity),/file/);
 fs.writeFileSync(path,Buffer.alloc(packed.length));assert.throws(()=>readFrozenSource(path,identity),/packed hash/);
});
