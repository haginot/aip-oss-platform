// Lossless source transport only. The expected source manifest digest MUST
// come from independently authenticated engineering review. This format does
// not confer approval, authenticate a central session, or initialize progress.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gzipSync,gunzipSync} from 'node:zlib';
import {hash,confined} from './evidence.mjs';
import {encode} from './product-transaction.mjs';
import {verifyReleaseSource,preparedFiles,sourceManifestPath,projectionInventory} from './release-source.mjs';
import {encodeSourceStorage} from '../native-controls/source-storage.mjs';

export const portableSourceLimits=Object.freeze({raw:128*1024**2,packed:80*1024**2,file:32*1024**2});
const exact=(value,keys)=>assert.deepEqual(Object.keys(value).sort(),[...keys].sort(),'portable source fields');
function logical(path){
 assert(typeof path==='string'&&path.length&&!path.includes('\\')&&!path.includes('\0'),'portable source path');
 assert(path.split('/').every(p=>p&&p!=='.'&&p!=='..'),'portable source path escape');
}
function inventory(entries){
 assert(Array.isArray(entries)&&entries.length>0,'empty portable inventory');
 const names=new Set();
 for(const e of entries){
  exact(e,['path','sha256','bytes']);logical(e.path);assert(!names.has(e.path),'duplicate portable path');names.add(e.path);
  assert.match(e.sha256,/^[a-f0-9]{64}$/);assert(Number.isSafeInteger(e.bytes)&&e.bytes>=0&&e.bytes<=portableSourceLimits.file,'portable source file bound');
 }
}
export function packPortableSource(manifest,source,projection){
 inventory(manifest.files);inventory(manifest.preparedProjection);
 assert.deepEqual(projectionInventory(source),manifest.files,'source bytes differ from manifest');
 assert.deepEqual(projectionInventory(projection),manifest.preparedProjection,'projected bytes differ from manifest');
 const objects=new Map();let bytes=0;
 for(const raw of [...source.values(),...projection.values()]){
  const digest=hash(raw);if(objects.has(digest))continue;
  bytes+=raw.length;assert(bytes<=portableSourceLimits.raw,'portable raw reservation');objects.set(digest,Buffer.from(raw).toString('base64'));
 }
 const value={schemaVersion:1,purpose:'FRESH_PORTABLE_SOURCE_NOT_AUTHORITY',manifestBase64:encode(manifest).toString('base64'),
  objects:Object.fromEntries([...objects].sort(([a],[b])=>a.localeCompare(b,'en')))};
 const raw=encode(value);assert(raw.length<=portableSourceLimits.raw,'portable encoded reservation');
 const packed=gzipSync(raw,{level:9});assert(packed.length<=portableSourceLimits.packed,'portable compressed reservation');
 readPortableSource(packed,hash(encode(manifest)));return packed;
}
export function portableSourceFromRoot(root,runtime,manifest){
 verifyReleaseSource(root,runtime,manifest);
 const source=new Map(manifest.files.map(e=>[e.path,fs.readFileSync(confined(root,e.path))]));
 const projection=preparedFiles(root,manifest);projection.delete(sourceManifestPath);
 const packed=packPortableSource(manifest,source,projection);
 verifyReleaseSource(root,runtime,manifest);return packed;
}
export function readPortableSource(packed,expectedManifestSha256){
 assert.match(expectedManifestSha256,/^[a-f0-9]{64}$/,'reviewed source manifest hash required');
 assert(Buffer.isBuffer(packed)&&packed.length>0&&packed.length<=portableSourceLimits.packed,'portable compressed bound');
 const value=JSON.parse(gunzipSync(packed,{maxOutputLength:portableSourceLimits.raw}));
 exact(value,['schemaVersion','purpose','manifestBase64','objects']);
 assert.equal(value.schemaVersion,1);assert.equal(value.purpose,'FRESH_PORTABLE_SOURCE_NOT_AUTHORITY');
 const manifestRaw=Buffer.from(value.manifestBase64,'base64');assert.equal(manifestRaw.toString('base64'),value.manifestBase64,'noncanonical source encoding');
 assert.equal(hash(manifestRaw),expectedManifestSha256,'portable source is not the reviewed manifest');
 const manifest=JSON.parse(manifestRaw);assert.equal(manifest.schemaVersion,1);assert.equal(manifest.purpose,'FRESH_ENTRY_RELEASE_SOURCE');
 inventory(manifest.files);inventory(manifest.preparedProjection);
 assert(value.objects&&typeof value.objects==='object'&&!Array.isArray(value.objects),'portable content table');
 const decoded=new Map(),used=new Set();
 const read=e=>{
  const text=value.objects[e.sha256];assert(typeof text==='string','portable object missing');
  let raw=decoded.get(e.sha256);
  if(!raw){raw=Buffer.from(text,'base64');assert.equal(raw.toString('base64'),text,'noncanonical content encoding');assert.equal(hash(raw),e.sha256,'portable content changed');decoded.set(e.sha256,raw);}
  assert.equal(raw.length,e.bytes,'portable length changed');used.add(e.sha256);return Buffer.from(raw);
 };
 const source=new Map(manifest.files.map(e=>[e.path,read(e)])),projection=new Map(manifest.preparedProjection.map(e=>[e.path,read(e)]));
 assert.deepEqual([...used].sort(),Object.keys(value.objects).sort(),'unreferenced portable content');
 assert(!projection.has(sourceManifestPath),'self-referential source manifest');
 assert(!projection.has('work/enterprise/progress.json'),'portable projection imports progress');
 assert.equal(projection.get('.takt/tasks.yaml')?.toString(),'tasks: []\n','portable projection imports queue');
 for(const e of manifest.protectedFiles??[])assert.equal(hash(projection.get(e.path)),e.sha256,'portable protected bytes differ');
 if(manifest.preparationRecipe?.schemaVersion===2){
  assert.equal(manifest.preparationRecipe.sourceStorage,'gzip-base64-v1','unknown source storage recipe');
  projection.set(sourceManifestPath,encodeSourceStorage(manifestRaw));
 }else projection.set(sourceManifestPath,manifestRaw); // original historical bytes
 return {manifest,manifestRaw,source,preparedFiles:projection};
}
