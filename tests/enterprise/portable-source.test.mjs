import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {gzipSync,gunzipSync} from 'node:zlib';
import {hash} from '../../scripts/enterprise/evidence.mjs';
import {encode} from '../../scripts/enterprise/product-transaction.mjs';
import {projectionInventory,releaseSource} from '../../scripts/enterprise/release-source.mjs';
import {packPortableSource,readPortableSource,portableSourceFromRoot} from '../../scripts/enterprise/portable-source.mjs';
import {freshInputs} from '../../scripts/enterprise/fresh-inputs.mjs';
import {prepareFreshRuntime} from '../../scripts/native-controls/fresh-runtime.mjs';
import {runtime as candidateRuntime,reserveRuntime,identifyCopies} from '../native-controls/helpers.mjs';
import {decodeSourceStorage} from '../../scripts/native-controls/source-storage.mjs';

function fixture(){
 const source=new Map([['source.txt',Buffer.from('original bytes')]]);
 const projection=new Map([...source,['.takt/tasks.yaml',Buffer.from('tasks: []\n')]]);
 const manifest={schemaVersion:1,purpose:'FRESH_ENTRY_RELEASE_SOURCE',files:projectionInventory(source),preparedProjection:projectionInventory(projection),protectedFiles:[]};
 return {source,projection,manifest};
}
test('portable source remains readable after the exact original fixture path disappears',()=>{
 const {manifest,source,projection}=fixture();
 const original=fs.mkdtempSync(join(tmpdir(),'portable-original-'));
 try{
  fs.writeFileSync(join(original,'source.txt'),source.get('source.txt'));
  const packed=packPortableSource(manifest,source,projection),expected=hash(encode(manifest));
  fs.rmSync(original,{recursive:true});assert(!fs.existsSync(original));
  const value=readPortableSource(packed,expected);assert.deepEqual(value.source,source);
  assert.deepEqual(value.preparedFiles.get('evidence/fresh-release/source.json'),encode(manifest),'historical raw projection stays exact');
  assert.equal(value.preparedFiles.get('.takt/tasks.yaml').toString(),'tasks: []\n');
  assert.equal(value.preparedFiles.get('source.txt').toString(),'original bytes');
  const objects=JSON.parse(gunzipSync(packed)).objects;assert.equal(Object.keys(objects).length,2,'source/projection must share identical content objects');
 }finally{fs.rmSync(original,{recursive:true,force:true});}
});
test('portable read refuses untrusted manifests, missing/corrupt/extra payload and changed source',()=>{
 const {manifest,source,projection}=fixture(),packed=packPortableSource(manifest,source,projection),expected=hash(encode(manifest));
 assert.throws(()=>readPortableSource(packed,'0'.repeat(64)),/reviewed manifest/);
 for(const mutate of [v=>delete v.objects[hash(source.get('source.txt'))],v=>v.objects[hash(source.get('source.txt'))]=Buffer.from('tampered').toString('base64'),v=>v.objects['f'.repeat(64)]='AA==']){
  const value=JSON.parse(gunzipSync(packed));mutate(value);assert.throws(()=>readPortableSource(gzipSync(encode(value)),expected));
 }
 const added=new Map(source);added.set('unknown-code.mjs',Buffer.from('extra'));assert.throws(()=>packPortableSource(manifest,added,projection),/source bytes differ/);
 const forged=structuredClone(manifest);forged.preparedProjection[0].path='../escape';assert.throws(()=>packPortableSource(forged,source,projection),/path escape/);
});
test('current 231-issue preparation and protected bytes roundtrip through a bounded portable source object',t=>{
 const root=resolve(import.meta.dirname,'../..');
 try{prepareFreshRuntime(reserveRuntime(candidateRuntime));}finally{identifyCopies();}
 const runtime=fs.realpathSync(candidateRuntime);
 const manifest=releaseSource(root,runtime),packed=portableSourceFromRoot(root,runtime,manifest);
 const result=readPortableSource(packed,hash(encode(manifest)));
 assert.deepEqual(decodeSourceStorage(result.preparedFiles.get('evidence/fresh-release/source.json')),encode(manifest));
 assert(result.preparedFiles.get('evidence/fresh-release/source.json').length<encode(manifest).length);
 assert.equal(JSON.parse(result.preparedFiles.get('work/enterprise/backlog.json')).items.length,231);
 assert.equal(hash(result.preparedFiles.get('work/enterprise/coverage.json')),manifest.coverageSha256);
 assert(!result.preparedFiles.has('work/enterprise/progress.json'));
 for(const e of manifest.protectedFiles)assert.equal(hash(result.preparedFiles.get(e.path)),e.sha256);
 assert(packed.length<80*1024**2);
 const copyBytes=[...result.preparedFiles.values()].reduce((n,b)=>n+b.length,0),space=fs.statfsSync(tmpdir());
 assert(space.bavail*space.bsize>128*1024**2+copyBytes,'projection fixture reserve');
 const destination=fs.mkdtempSync(join(tmpdir(),'calibration-projection-'));
 t.after(()=>fs.rmSync(destination,{recursive:true,force:true}));
 for(const [name,raw] of result.preparedFiles){const path=join(destination,name);fs.mkdirSync(dirname(path),{recursive:true});fs.writeFileSync(path,raw);}
 const actual=freshInputs(destination,{verified:true,digest:manifest.runtimeManifestSha256});
 assert.deepEqual(actual.entries,manifest.preparedProjection,'calibration digest must bind the exact materialized input inventory');
 assert.equal(actual.digest,hash(JSON.stringify({entries:manifest.preparedProjection,runtimeDigest:manifest.runtimeManifestSha256})));
});
