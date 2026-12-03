// Lossless, bounded, content-addressed calibration storage. No extraction and
// no traversal of dependency links. Schema 1's strict reader remains separate.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {gzipSync,gunzipSync,brotliCompressSync,brotliDecompressSync,deflateRawSync,inflateRawSync,zstdCompressSync,zstdDecompressSync,constants} from 'node:zlib';
import {hash,confined} from './evidence.mjs';
import {encode,publishExclusive,present} from './product-transaction.mjs';
import {calibrationReceiptAllocation} from './calibration-storage.mjs';
import {calibrationFileLimit,pngSignature,packPng,restorePng} from './calibration-png.mjs';
import {readRetainedFile} from './retained-file.mjs';
export const calibrationChunkLimits=Object.freeze({chunk:1024**2,raw:512*1024**2,stored:128*1024**2,manifest:16*1024**2,entries:100000,reserve:128*1024**2});
const logical=p=>assert(typeof p==='string'&&p.startsWith('working/')&&!p.includes('\\')&&!p.includes('\0')&&p.split('/').every(v=>v&&v!=='.'&&v!=='..'),'calibration logical path');
const absent=pid=>{try{process.kill(pid,0);return false;}catch(e){if(e.code==='ESRCH')return true;throw e;}};
function quiescent(rows){assert(rows.length,'supervised attempt required');for(const r of rows){const s=r.supervision;assert(s?.cleanupConfirmed&&Number.isSafeInteger(s.pid)&&s.pid>1,'producer quiescence unproven');assert(absent(s.pid)&&absent(-s.pid),'producer alive or reused');}}
function observe(root,subtree,links){
 const result=[];
 function walk(path){
  // Parent traversal is controlled by this walker; lstat the final component
  // before using confined(), which deliberately rejects even known links.
  const s=fs.lstatSync(join(root,path));
  assert(s.isDirectory()||s.isFile()||s.isSymbolicLink(),'special calibration file');
  assert(s.isDirectory()||s.nlink===1,'hardlinked calibration file');
  const row={path,type:s.isDirectory()?'directory':s.isSymbolicLink()?'link':'file',dev:s.dev,ino:s.ino,mode:s.mode&0o7777,bytes:s.size,mtime:s.mtimeMs,ctime:s.ctimeMs};
  if(row.type==='link'){
   const expected=links.find(e=>e.path===path);assert(expected,'unknown calibration dependency link '+path);
   row.target=fs.readlinkSync(join(root,path));assert.equal(row.target,expected.target,'dependency link retargeted');
   assert.equal(fs.realpathSync(join(root,path)),expected.canonicalTarget,'dependency canonical target changed');
   assert.match(expected.dependencySha256,/^[a-f0-9]{64}$/);row.dependencySha256=expected.dependencySha256;
   row.canonicalTarget=expected.canonicalTarget;
  }
  result.push(row);assert(result.length<=calibrationChunkLimits.entries,'calibration entry limit');
  if(row.type==='directory')for(const n of fs.readdirSync(join(root,path)).sort())walk(path+'/'+n);
 }
 walk(subtree);return result;
}
const codecs=['raw','gzip','br'];
function decode(b,codec,bytes){
 assert(codecs.includes(codec),'unknown calibration codec');
 if(codec==='raw')return b;
 return codec==='gzip'?gunzipSync(b,{maxOutputLength:bytes}):brotliDecompressSync(b,{maxOutputLength:bytes});
}
function compress(b,codec){
 assert(codecs.includes(codec),'unknown calibration codec');
 return codec==='raw'?b:codec==='gzip'?gzipSync(b,{level:6}):brotliCompressSync(b,{params:{[constants.BROTLI_PARAM_QUALITY]:4}});
}
const physical=c=>c.path.endsWith('.bundle')?{path:c.path,storedBytes:c.storedBytes,storedSha256:c.storedSha256}:c;
const sliceDescription=c=>({offset:c.sliceOffset,storedBytes:c.sliceBytes,storedSha256:c.sliceSha256,codec:c.codec,bytes:c.bytes,sha256:c.sha256});
const solidLimit=8*1024**2;
function bundleSlices(b,path,keepPayload=false){
 assert(b.length>4&&b.length<=calibrationChunkLimits.chunk+1024,'calibration bundle bound');
 assert.equal(path,'chunks/'+hash(b)+'.bundle','corrupt calibration bundle');
 let payload;
 const format=b.toString('latin1',0,4),solid=format==='CB02'||format==='CB03';
 if(solid){
  assert(b.length>8,'truncated solid calibration bundle');
  const limit=format==='CB02'?solidLimit+8+77*calibrationChunkLimits.entries:solidLimit;
  const length=b.readUInt32BE(4);assert(length>8&&length<=limit,'solid calibration expansion bound');
  const decompress=format==='CB02'?brotliDecompressSync:zstdDecompressSync;
  const result=decompress(b.subarray(8),{maxOutputLength:length,info:true,...(format==='CB03'?{params:{[constants.ZSTD_d_windowLogMax]:23}}:{})});
  assert.equal(result.engine.bytesWritten,b.length-8,'trailing solid calibration content');
  assert.equal(result.buffer.length,length,'solid calibration length');b=result.buffer;
  if(keepPayload)payload=b;
 }
 assert.equal(b.subarray(0,4).toString('latin1'),'CB01','unknown calibration bundle schema');
 assert(b.length>=8,'calibration bundle header');
 const count=b.readUInt32BE(4),start=8+count*77;
 assert(count>0&&count<=calibrationChunkLimits.entries&&start<b.length,'calibration bundle slice count');
 const slices=[];
 for(let i=0;i<count;i++){
  const p=8+i*77;
  slices.push({offset:b.readUInt32BE(p),storedBytes:b.readUInt32BE(p+4),bytes:b.readUInt32BE(p+8),codec:codecs[b[p+12]],sha256:b.subarray(p+13,p+45).toString('hex'),storedSha256:b.subarray(p+45,p+77).toString('hex')});
 }
 let offset=0,rawBytes=0;const seen=new Set();
 for(const c of slices){
  assert.equal(c.offset,offset,'calibration bundle slice boundary');
  assert(Number.isSafeInteger(c.storedBytes)&&c.storedBytes>0&&c.storedBytes<=calibrationChunkLimits.chunk+1024);
  assert(Number.isSafeInteger(c.bytes)&&c.bytes>0&&c.bytes<=calibrationChunkLimits.chunk);
  assert.match(c.sha256,/^[a-f0-9]{64}$/);assert.match(c.storedSha256,/^[a-f0-9]{64}$/);
  assert(!seen.has(c.sha256),'duplicate calibration bundle slice');seen.add(c.sha256);
  if(solid)assert(c.codec==='raw'&&c.storedBytes===c.bytes,'solid slices require exact raw extents');
  offset+=c.storedBytes;rawBytes+=c.bytes;assert(rawBytes<=(solid?solidLimit:calibrationChunkLimits.raw),'bundle decoded bound');
  assert(start+offset<=b.length,'truncated calibration bundle');
  const stored=b.subarray(start+c.offset,start+offset);assert.equal(hash(stored),c.storedSha256,'corrupt calibration slice');
  const raw=decode(stored,c.codec,c.bytes);assert.equal(raw.length,c.bytes);assert.equal(hash(raw),c.sha256,'corrupt decoded calibration slice');
 }
 assert.equal(start+offset,b.length,'extra calibration bundle bytes');
 return {slices,start,payload};
}
function readObject(b,c,parsed){
 assert.equal(b.length,c.storedBytes,'calibration chunk length');assert.equal(hash(b),c.storedSha256,'corrupt calibration chunk');
 let stored=b;
 if(c.path.endsWith('.bundle')){
  const bundle=parsed??bundleSlices(b,c.path,true),slice=bundle.slices.find(s=>s.offset===c.sliceOffset);
  assert.deepEqual(slice,sliceDescription(c),'conflicting calibration bundle slice');
  stored=(bundle.payload??b).subarray(bundle.start+c.sliceOffset,bundle.start+c.sliceOffset+c.sliceBytes);
 }
 const raw=decode(stored,c.codec,c.bytes);assert.equal(raw.length,c.bytes);assert.equal(hash(raw),c.sha256);return raw;
}
function objectBytes(root,c){return readObject(readRetainedFile(confined(root,c.path),{maxBytes:c.storedBytes,label:'calibration chunk'}),c);}
export function calibrationInventory(root,subtree,links=[]){
 const observed=observe(root,subtree,links),entries=[];
 for(const e of observed.filter(e=>e.type==='file')){
  const h=createHash('sha256'),fd=fs.openSync(confined(root,e.path),'r'),b=Buffer.alloc(calibrationChunkLimits.chunk);
  try{let n;while((n=fs.readSync(fd,b,0,b.length,null))>0)h.update(b.subarray(0,n));}finally{fs.closeSync(fd);}
  entries.push({path:e.path,sha256:h.digest('hex'),bytes:e.bytes});
 }
 entries.sort((a,b)=>a.path.localeCompare(b.path,'en'));
 return {files:{entries,digest:hash(JSON.stringify(entries))},links:observed.filter(e=>e.type==='link').map(({path,target,canonicalTarget,dependencySha256})=>({path,target,canonicalTarget,dependencySha256}))};
}
// Preserve schema-3 references and portable proof byte/hash contracts. The
// outer hash authenticates storage; the inner hash authenticates exact JSON.
// Historical schema-2/3 manifests remain readable without being rewritten.
function manifestValue(stored){
 const value=JSON.parse(stored);
 if(!Object.hasOwn(value,'storageVersion')&&!Object.hasOwn(value,'encoding'))return value;
 assert.deepEqual(Object.keys(value).sort(),['data','decodedBytes','decodedSha256','encoding','schemaVersion','storageVersion']);
 assert.equal(value.schemaVersion,3);assert.equal(value.storageVersion,1);
 assert.equal(value.encoding,'deflate-raw-base64');
 assert(Number.isSafeInteger(value.decodedBytes)&&value.decodedBytes>0&&value.decodedBytes<=calibrationChunkLimits.manifest,'decoded manifest limit');
 assert.match(value.decodedSha256,/^[a-f0-9]{64}$/);
 assert(typeof value.data==='string','compressed manifest data');
 const packed=Buffer.from(value.data,'base64');assert.equal(packed.toString('base64'),value.data,'noncanonical manifest encoding');
 const result=inflateRawSync(packed,{maxOutputLength:value.decodedBytes,info:true});
 assert.equal(result.engine.bytesWritten,packed.length,'trailing compressed manifest content');
 const raw=result.buffer;assert.equal(raw.length,value.decodedBytes,'decoded manifest length');
 assert.equal(hash(raw),value.decodedSha256,'decoded manifest hash');
 const decoded=JSON.parse(raw);assert.equal(decoded.schemaVersion,3,'decoded manifest schema');
 assert(!Object.hasOwn(decoded,'storageVersion')&&!Object.hasOwn(decoded,'encoding'),'nested compressed manifest');
 return decoded;
}
function storeManifest(raw){
 const compact=Buffer.from(JSON.stringify({schemaVersion:3,storageVersion:1,encoding:'deflate-raw-base64',
  decodedBytes:raw.length,decodedSha256:hash(raw),data:deflateRawSync(raw,{level:6}).toString('base64')})+'\n');
 return compact.length<raw.length?compact:raw;
}
export function openCalibrationChunks(root,ref,read=p=>readRetainedFile(confined(root,p),{maxBytes:p===ref.path?ref.bytes:calibrationChunkLimits.chunk+1024,exact:false,label:'bounded calibration object'})){
 assert([2,3].includes(ref.schemaVersion));assert(Number.isSafeInteger(ref.bytes)&&ref.bytes>0&&ref.bytes<=calibrationChunkLimits.manifest,'chunk manifest limit');
 const raw=read(ref.path);assert.equal(raw.length,ref.bytes);assert.equal(hash(raw),ref.sha256);
 const m=manifestValue(raw);assert.equal(m.schemaVersion,ref.schemaVersion);assert.equal(m.purpose,'CALIBRATION_CHUNKS_NOT_AUTHORITY');
 assert(Array.isArray(m.entries)&&m.entries.length<=calibrationChunkLimits.entries);
 // Schema 3 keeps physical identities once; slice metadata lives in the
 // authenticated binary bundle header, avoiding another per-file expansion.
 const bundles=[],usedBundles=new Set();
 if(m.schemaVersion===3){
  assert(Array.isArray(m.bundles)&&m.bundles.length<=calibrationChunkLimits.entries);
  const paths=new Set();let total=raw.length;
  for(const c of m.bundles){
   assert.deepEqual(Object.keys(c).sort(),['path','storedBytes','storedSha256']);
   assert.match(c.storedSha256,/^[a-f0-9]{64}$/);assert.equal(c.path,'chunks/'+c.storedSha256+'.bundle');
   assert(!paths.has(c.path),'duplicate bundle reference');paths.add(c.path);
   assert(Number.isSafeInteger(c.storedBytes)&&c.storedBytes>0&&c.storedBytes<=calibrationChunkLimits.chunk+1024);
   total+=c.storedBytes;assert(total<=calibrationChunkLimits.stored,'stored calibration bound');
   const b=read(c.path);assert.equal(b.length,c.storedBytes,'calibration bundle length');bundles.push(bundleSlices(b,c.path));
  }
 }
 const entries=new Map(),objects=new Map(),slices=new Map();let rawBytes=0,storedBytes=raw.length,chunkCount=0;
 for(const e of m.entries){
  if(e.path!=='working')logical(e.path);assert(!entries.has(e.path),'duplicate calibration path');entries.set(e.path,e);
  assert(['file','directory','link'].includes(e.type));assert(Number.isSafeInteger(e.mode)&&e.mode>=0&&e.mode<=(m.schemaVersion===3?0o7777:0o777));
  if(e.type==='link'){assert(typeof e.target==='string'&&typeof e.canonicalTarget==='string');assert.match(e.dependencySha256,/^[a-f0-9]{64}$/);}
  if(Object.hasOwn(e,'png'))assert(m.schemaVersion===3 && e.type==='file' && e.png && typeof e.png==='object','invalid PNG entry');
  if(e.type!=='file')continue;
  assert(Number.isSafeInteger(e.bytes)&&e.bytes>=0&&e.bytes<=calibrationFileLimit,'calibration file bound');rawBytes+=e.bytes;assert(rawBytes<=calibrationChunkLimits.raw,'raw calibration bound');
  assert.match(e.sha256,/^[a-f0-9]{64}$/);let offset=0;
  assert(Array.isArray(e.chunks));
  for(let i=0;i<e.chunks.length;i++){
   let c=e.chunks[i];
   assert(++chunkCount<=calibrationChunkLimits.entries,'calibration chunk count');
   if(m.schemaVersion===3&&Object.hasOwn(c,'bundle')){
    assert.deepEqual(Object.keys(c).sort(),['bundle','offset','slice']);
    assert(Number.isSafeInteger(c.bundle)&&c.bundle>=0&&c.bundle<bundles.length);
    const slice=bundles[c.bundle].slices[c.slice];assert(Number.isSafeInteger(c.slice)&&slice,'unknown bundle slice');
    usedBundles.add(c.bundle);
    c={...m.bundles[c.bundle],offset:c.offset,codec:slice.codec,sha256:slice.sha256,bytes:slice.bytes,sliceOffset:slice.offset,sliceBytes:slice.storedBytes,sliceSha256:slice.storedSha256};e.chunks[i]=c;
   }
   assert.equal(c.offset,offset,'calibration chunk offset');assert(Number.isSafeInteger(c.bytes)&&c.bytes>0&&c.bytes<=calibrationChunkLimits.chunk);
   assert(codecs.includes(c.codec));
   if(m.schemaVersion===3&&typeof c.path==='string'&&c.path.endsWith('.bundle')){
    assert.equal(c.path,'chunks/'+c.storedSha256+'.bundle');
    assert(Number.isSafeInteger(c.sliceOffset)&&c.sliceOffset>=0);
    assert(Number.isSafeInteger(c.sliceBytes)&&c.sliceBytes>0&&c.sliceBytes<=calibrationChunkLimits.chunk+1024);
    assert.match(c.sliceSha256,/^[a-f0-9]{64}$/);
    const key=c.path+':'+c.sliceOffset,description=sliceDescription(c);
    if(slices.has(key))assert.deepEqual(slices.get(key),description,'conflicting bundle slice');else slices.set(key,description);
   }else{assert.equal(c.path,'chunks/'+c.sha256+'.'+c.codec);assert(!Object.keys(c).some(k=>k.startsWith('slice')),'legacy chunk slice fields');}
   assert.match(c.sha256,/^[a-f0-9]{64}$/);assert.match(c.storedSha256,/^[a-f0-9]{64}$/);
   assert(Number.isSafeInteger(c.storedBytes)&&c.storedBytes>0&&c.storedBytes<=calibrationChunkLimits.chunk+1024);
   const description={...physical(c)};delete description.offset;
   if(objects.has(c.path))assert.deepEqual(objects.get(c.path),description,'conflicting chunk');
   else{objects.set(c.path,description);storedBytes+=c.storedBytes;assert(storedBytes<=calibrationChunkLimits.stored,'stored calibration bound');}
   offset+=c.bytes;
  }
  if(!e.png)assert.equal(offset,e.bytes,'incomplete calibration file');
 }
 assert.equal(usedBundles.size,bundles.length,'extra bundle references');
 for(const e of entries.values())for(let parent=e.path.slice(0,e.path.lastIndexOf('/'));parent;parent=parent.includes('/')?parent.slice(0,parent.lastIndexOf('/')):''){
  if(entries.has(parent))assert.equal(entries.get(parent).type,'directory','entry beneath calibration link or file');
 }
 // At most one bounded physical object is cached per reader.
 let cached;
 const readChunk=c=>{
  if(cached?.path!==c.path){const b=read(c.path);cached={path:c.path,b,parsed:c.path.endsWith('.bundle')?bundleSlices(b,c.path,true):undefined};}
  return readObject(cached.b,c,cached.parsed);
 };
 const files=[...entries.values()].filter(e=>e.type==='file');
 const port={manifest:m,rawBytes,storedBytes,objects:[...objects.values()],files,
  *chunks(path,tileIndex){
   const e=entries.get(path);assert(e?.type==='file');
   if(e.png){
    const collect=tileIndex && !tileIndex.indexedFiles.has(e.sha256);
    const b=restorePng(e.png,e.chunks,readChunk,collect?tileIndex.dictionary:undefined);
    assert.equal(b.length,e.bytes,'PNG readback length');assert.equal(hash(b),e.sha256,'PNG file readback digest');
    if(collect)tileIndex.indexedFiles.add(e.sha256);
    for(let i=0;i<b.length;i+=calibrationChunkLimits.chunk)yield b.subarray(i,i+calibrationChunkLimits.chunk);
   }else{
    const h=createHash('sha256');for(const c of e.chunks){const b=readChunk(c);h.update(b);yield b;}
    assert.equal(h.digest('hex'),e.sha256,'file readback digest');
   }
  },
  get(path){const e=entries.get(path);if(e?.type!=='file')return undefined;return Buffer.concat([...this.chunks(path)],e.bytes);},
  *[Symbol.iterator](){for(const e of files)yield [e.path,this.get(e.path)];},
  verify(tileIndex){cached=undefined;try{for(const e of files)for(const b of this.chunks(e.path,tileIndex)){}return this;}finally{cached=undefined;}}};
 return port;
}
// Authenticate all physical objects, including interrupted attempts which are
// absent from the terminal manifest. Consumers never need a new extraction tree.
export function verifyCalibrationObject(root,path,tileIndex){
 if(/^manifests\/[a-f0-9]{64}\.json$/.test(path)){
  const raw=readRetainedFile(confined(root,path),{maxBytes:calibrationChunkLimits.manifest,exact:false});
  const sha256=hash(raw);assert.equal(path,`manifests/${sha256}.json`,'corrupt existing calibration manifest');
  openCalibrationChunks(root,{schemaVersion:JSON.parse(raw).schemaVersion,path,sha256,bytes:raw.length}).verify(tileIndex);return [];
 }
 const match=/^chunks\/([a-f0-9]{64})\.(raw|gzip|br|bundle)$/.exec(path);assert(match,'unresolved calibration storage file');
 const raw=readRetainedFile(confined(root,path),{maxBytes:calibrationChunkLimits.chunk+1024,exact:false});
 const physical={path,storedBytes:raw.length,storedSha256:hash(raw)};
 if(match[2]==='bundle')return bundleSlices(raw,path).slices.map(slice=>({...physical,codec:slice.codec,sha256:slice.sha256,bytes:slice.bytes,
  sliceOffset:slice.offset,sliceBytes:slice.storedBytes,sliceSha256:slice.storedSha256}));
 const decoded=decode(raw,match[2],calibrationChunkLimits.chunk);
 assert(decoded.length>0 && decoded.length<=calibrationChunkLimits.chunk && hash(decoded)===match[1],'corrupt orphan calibration chunk');
 return [{...physical,codec:match[2],sha256:match[1],bytes:decoded.length}];
}
export function packCalibrationChunks(root,subtree,owner,rows,{links=[],verifyDependencies=()=>{},previous=[],exportOverheadBytes=0,futureSourceReceiptBytes=0,onCapacity,retainSource=false}={}){
 assert(Number.isSafeInteger(futureSourceReceiptBytes)&&futureSourceReceiptBytes>=0,'source receipt reservation');
 assert.equal(typeof retainSource,'boolean','source custody mode');
 assert(Number.isSafeInteger(exportOverheadBytes)&&exportOverheadBytes>=0&&exportOverheadBytes<=calibrationChunkLimits.stored,'export overhead reservation');
 assert(subtree==='working'||subtree.startsWith('working/'));if(subtree!=='working')logical(subtree);
 const path=confined(root,subtree),s=fs.lstatSync(path);assert(s.isDirectory()&&!s.isSymbolicLink());
 assert.deepEqual({dev:s.dev,ino:s.ino},owner,'calibration owner differs');quiescent(rows);verifyDependencies();
 const before=observe(root,subtree,links),entries=[],objects=new Map(),pending=new Map(),byDigest=new Map();let rawBytes=0,storedBytes=0,allocatedBytes=0;
 const allocationUnit=Math.max(4096,fs.statfsSync(root).bsize),allocation=n=>Math.ceil(n/allocationUnit)*allocationUnit;
 const tiles={dictionary:new Map(),indexedFiles:new Set()};
 const storedPaths=new Set(),storedIdentities=new Map(),authenticated=new Map();let existingCount=0;
 // Count prior manifests, unreferenced chunks from interrupted attempts and
 // allocation overhead too. A new suite must not reset the store allowance.
 for(const directory of ['chunks','manifests'])if(present(join(root,directory))){
  assert(fs.lstatSync(join(root,directory)).isDirectory()&&!fs.lstatSync(join(root,directory)).isSymbolicLink());
  for(const name of fs.readdirSync(join(root,directory)).sort()){
   assert(++existingCount<=calibrationChunkLimits.entries,'calibration storage object count');
   assert((directory==='chunks'?/^[a-f0-9]{64}\.(raw|gzip|br|bundle)$/:/^[a-f0-9]{64}\.json$/).test(name),'unresolved calibration storage file');
   const path=directory+'/'+name,st=fs.lstatSync(confined(root,path));assert(st.isFile()&&st.nlink===1,'calibration storage inode');
   storedPaths.add(path);storedBytes+=st.size;allocatedBytes+=Math.max(allocation(st.size),st.blocks*512);
   assert(Math.max(storedBytes,allocatedBytes)<=calibrationChunkLimits.stored,'aggregate calibration storage reservation');
   storedIdentities.set(path,{dev:st.dev,ino:st.ino,size:st.size,mtimeMs:st.mtimeMs,ctimeMs:st.ctimeMs});
   for(const c of verifyCalibrationObject(root,path,tiles)){
    assert(authenticated.size<calibrationChunkLimits.entries,'calibration authenticated slice count');
    authenticated.set(c.sliceOffset===undefined?path:path+':'+c.sliceOffset,c);
   }
  }
 }
 assert(Math.max(storedBytes,allocatedBytes)<=calibrationChunkLimits.stored,'aggregate calibration storage reservation');
 // Deterministic reuse includes authenticated orphan slices, without repacking.
 for(const c of [...authenticated.values()].sort((a,b)=>(a.path+':'+(a.sliceOffset??0)).localeCompare(b.path+':'+(b.sliceOffset??0),'en')))if(!byDigest.has(c.sha256))byDigest.set(c.sha256,c);
 for(const ref of previous){const port=openCalibrationChunks(root,ref).verify();entries.push(...port.manifest.entries);rawBytes+=port.rawBytes;for(const c of port.objects){if(objects.has(c.path))assert.deepEqual(objects.get(c.path),c,'conflicting chunk');objects.set(c.path,c);}}
 let group=[],payloadBytes=0,groupRawBytes=0;
 const flush=()=>{
  if(!group.length)return;
  const header=Buffer.alloc(8+77*group.length);header.write('CB01');header.writeUInt32BE(group.length,4);
  for(const [i,{slice:c}] of group.entries()){
   const p=8+77*i;header.writeUInt32BE(c.offset,p);header.writeUInt32BE(c.storedBytes,p+4);header.writeUInt32BE(c.bytes,p+8);header[p+12]=codecs.indexOf(c.codec);
   Buffer.from(c.sha256,'hex').copy(header,p+13);Buffer.from(c.storedSha256,'hex').copy(header,p+45);
  }
  let packed=Buffer.concat([header,...group.map(x=>x.packed)]);
  // One bounded zstd frame can share repeated bytes across members. Keep the
  // smaller representation and the same content-addressed object contract.
  if(retainSource && groupRawBytes+header.length<=solidLimit){
   const table=Buffer.from(header);let offset=0;
   for(const [i,x] of group.entries()){
    const at=8+i*77;table.writeUInt32BE(offset,at);table.writeUInt32BE(x.raw.length,at+4);table[at+12]=0;
    table.copy(table,at+45,at+13,at+45);offset+=x.raw.length;
   }
   const plain=Buffer.concat([table,...group.map(x=>x.raw)]);
   const frame=zstdCompressSync(plain,{params:{[constants.ZSTD_c_compressionLevel]:12}});
   if(frame.length+8<packed.length){
    const prefix=Buffer.alloc(8);prefix.write('CB03');prefix.writeUInt32BE(plain.length,4);packed=Buffer.concat([prefix,frame]);
    let sliceOffset=0;
    for(const x of group){Object.assign(x.c,{codec:'raw',sliceOffset,sliceBytes:x.c.bytes,sliceSha256:x.c.sha256});sliceOffset+=x.c.bytes;}
   }
  }
  assert(packed.length<=calibrationChunkLimits.chunk+1024,'calibration bundle bound');
  const path='chunks/'+hash(packed)+'.bundle',description={path,storedBytes:packed.length,storedSha256:hash(packed)};
  assert(!storedPaths.has(path),'unreused existing bundle');
  for(const x of group)Object.assign(x.c,description);
  pending.set(path,{packed,sources:group.map(({source,offset,c})=>({source,offset,c}))});objects.set(path,description);
  storedBytes+=packed.length;allocatedBytes+=allocation(packed.length);
  assert(Math.max(storedBytes,allocatedBytes)<=calibrationChunkLimits.stored,'stored calibration reservation');
  group=[];payloadBytes=0;groupRawBytes=0;
 };
 const storeSlice=(b,source,offset)=>{
    const sha256=hash(b);
    let c=byDigest.get(sha256);
    if(c){if(c.path&&!pending.has(c.path))assert.deepEqual(objectBytes(root,c),b,'chunk readback');}
    else{
     const candidates=codecs.map(codec=>({codec,packed:compress(b,codec)}));candidates.sort((a,b)=>a.packed.length-b.packed.length);
     const {codec,packed}=candidates[0];
     const makeSlice=()=>({offset:payloadBytes,storedBytes:packed.length,storedSha256:hash(packed),codec,bytes:b.length,sha256});
     if(group.length&&(payloadBytes+packed.length+8+77*(group.length+1)>calibrationChunkLimits.chunk || (retainSource&&groupRawBytes+b.length+8+77*(group.length+1)>solidLimit))){flush();}
     const slice=makeSlice();
     c={codec,sha256,bytes:b.length,sliceOffset:slice.offset,sliceBytes:packed.length,sliceSha256:slice.storedSha256};
     group.push({source,offset,c,packed,slice,raw:retainSource?b:undefined});payloadBytes+=packed.length;groupRawBytes+=b.length;byDigest.set(sha256,c);
    }
    if(c.path&&!objects.has(c.path))objects.set(c.path,physical(c));
    return c;
 };
 const pngSources=new Set();
 for(const e of before){
  const entry={path:e.path,type:e.type,mode:e.mode};
  if(e.type==='link')Object.assign(entry,{target:e.target,canonicalTarget:e.canonicalTarget,dependencySha256:e.dependencySha256});
  if(e.type==='file'){
   assert(e.bytes<=calibrationFileLimit,'calibration file bound');
   rawBytes+=e.bytes;assert(rawBytes<=calibrationChunkLimits.raw,'raw calibration bound');
   entry.bytes=e.bytes;entry.chunks=[];
   const name=confined(root,e.path),fd=fs.openSync(name,'r');
   try{
    const magic=Buffer.alloc(8),n=fs.readSync(fd,magic,0,8,0);
    if(pngSignature(magic.subarray(0,n)) || e.path.toLowerCase().endsWith('.png')){
     const raw=readRetainedFile(name,{maxBytes:e.bytes});
     const recipe=packPng(raw,tiles,frame=>storeSlice(frame));
     if(recipe){
      entry.png=recipe.png;entry.sha256=hash(raw);pngSources.add(e.path);
      let offset=0;
      for(const description of recipe.frames){entry.chunks.push({description,offset});offset+=description.bytes;}
     }
    }
    if(!entry.png){
     const h=createHash('sha256');let offset=0;
     while(offset<e.bytes){
      const b=Buffer.alloc(Math.min(calibrationChunkLimits.chunk,e.bytes-offset));
      assert.equal(fs.readSync(fd,b,0,b.length,offset),b.length,'calibration file shortened');h.update(b);
      entry.chunks.push({description:storeSlice(b,e.path,offset),offset});offset+=b.length;
     }
     entry.sha256=h.digest('hex');
    }
   }finally{fs.closeSync(fd);}
  }
  entries.push(entry);
 }
 flush();
 for(const e of entries)if(e.type==='file')e.chunks=e.chunks.map(c=>c.description?{...c.description,offset:c.offset}:c);
 entries.sort((a,b)=>a.path.localeCompare(b.path,'en'));
 assert(entries.length<=calibrationChunkLimits.entries,'calibration entry limit');
 assert(rawBytes<=calibrationChunkLimits.raw,'raw calibration bound');
 const bundles=[],bundleIndexes=new Map(),bundleHeaders=new Map();
 for(const e of entries)if(e.type==='file')e.chunks=e.chunks.map(c=>{
  if(!c.path.endsWith('.bundle'))return c;
  if(!bundleIndexes.has(c.path)){
   bundleIndexes.set(c.path,bundles.length);bundles.push(physical(c));
   const b=pending.get(c.path)?.packed??readRetainedFile(confined(root,c.path),{maxBytes:c.storedBytes});bundleHeaders.set(c.path,bundleSlices(b,c.path));
  }
  const slice=bundleHeaders.get(c.path).slices.findIndex(s=>s.offset===c.sliceOffset);assert(slice>=0);
  return {bundle:bundleIndexes.get(c.path),slice,offset:c.offset};
 });
 const decoded=Buffer.from(JSON.stringify({schemaVersion:3,purpose:'CALIBRATION_CHUNKS_NOT_AUTHORITY',bundles,entries})+'\n');assert(decoded.length<=calibrationChunkLimits.manifest);
 const raw=storeManifest(decoded);assert(raw.length<=calibrationChunkLimits.manifest);
 const ref={schemaVersion:3,path:'manifests/'+hash(raw)+'.json',sha256:hash(raw),bytes:raw.length};
 // Validate the complete prospective schema, paths and chunk descriptions too.
 const prospective=openCalibrationChunks(root,ref,p=>p===ref.path?raw:pending.get(p)?.packed??readRetainedFile(confined(root,p),{maxBytes:calibrationChunkLimits.chunk+1024,exact:false}));
 for(const e of prospective.files){
  if(pngSources.has(e.path)){
   const restored=prospective.get(e.path),original=readRetainedFile(confined(root,e.path),{maxBytes:e.bytes});
   assert(restored.equals(original),'PNG inverse differs from closed original');
  }else for(const part of prospective.chunks(e.path)){}
 }
 // Complete metadata preflight before publishing even the first new chunk.
 const newManifest=!storedPaths.has(ref.path),manifestBytes=newManifest?raw.length:0;
 const forecast=allocatedBytes+(newManifest?allocation(raw.length):0);
 const directoryAllocation=['chunks','manifests'].reduce((n,d)=>n+(present(join(root,d))?Math.max(allocationUnit,allocation(fs.lstatSync(join(root,d)).size),fs.lstatSync(join(root,d)).blocks*512):allocationUnit),0)+
  (pending.size+(newManifest?1:0)+(pending.size||newManifest?1:0)+['chunks','manifests'].filter(d=>!present(join(root,d))).length)*allocationUnit;
 const receiptCharge=()=>futureSourceReceiptBytes+(retainSource?calibrationReceiptAllocation(root):0);
 const sourceReceiptBytes=receiptCharge();
 const proofBound=Math.max(storedBytes+manifestBytes,forecast)+directoryAllocation+sourceReceiptBytes;
 onCapacity?.({objectBytes:forecast,directoryBytes:directoryAllocation,sourceReceiptBytes,exportOverheadBytes,
  sourceProofBound:proofBound,simultaneousBound:proofBound+exportOverheadBytes,limit:calibrationChunkLimits.stored});
 assert(proofBound+exportOverheadBytes<=calibrationChunkLimits.stored,
  `manifest storage reservation including export overhead: objects=${forecast} directories=${directoryAllocation} sourceReceipts=${sourceReceiptBytes} export=${exportOverheadBytes} limit=${calibrationChunkLimits.stored}`);
 const space=fs.statfsSync(root),newAllocation=[...pending.values()].reduce((n,p)=>n+allocation(p.packed.length),0)+(newManifest?allocation(raw.length):0);
 assert(space.bavail*space.bsize>=calibrationChunkLimits.reserve+newAllocation+directoryAllocation,'calibration preservation reserve');
 quiescent(rows);assert.deepEqual(observe(root,subtree,links),before,'calibration tree changed during preflight');
 const recheckStored=()=>{for(const [p,expected] of storedIdentities){const st=fs.lstatSync(confined(root,p));assert(st.isFile()&&st.nlink===1,'calibration storage inode');assert.deepEqual({dev:st.dev,ino:st.ino,size:st.size,mtimeMs:st.mtimeMs,ctimeMs:st.ctimeMs},expected,'existing calibration evidence changed');}};
 recheckStored();
 for(const [path,{packed,sources}] of pending){
  const bundle=bundleSlices(packed,path,true);
  for(const {source,offset,c} of sources){
   // Synthesized frames were compared through the full file inverse above.
   if(source===undefined)continue;
   const fd=fs.openSync(confined(root,source),'r'),b=Buffer.alloc(c.bytes);
   try{assert.equal(fs.readSync(fd,b,0,b.length,offset),b.length);}finally{fs.closeSync(fd);}
   assert.equal(hash(b),c.sha256,'calibration source changed after preflight');
   assert.deepEqual(readObject(packed,c,bundle),b,'bundle prepublication readback');
  }
  publishExclusive(root,path,packed);
  const back=readRetainedFile(confined(root,path),{maxBytes:packed.length,label:'bundle readback'});
  assert.deepEqual(back,packed,'bundle readback');bundleSlices(back,path);
 }
 if(!present(join(root,ref.path)))publishExclusive(root,ref.path,raw);
 openCalibrationChunks(root,ref).verify();verifyDependencies();quiescent(rows);
 recheckStored();
 let actualLogical=0,actualAllocated=0;
 for(const directory of ['chunks','manifests'])if(present(join(root,directory)))for(const name of fs.readdirSync(join(root,directory))){
  const p=directory+'/'+name;assert(storedPaths.has(p)||pending.has(p)||p===ref.path,'unexpected calibration publication');
  const st=fs.lstatSync(confined(root,p));assert(st.isFile()&&st.nlink===1,'calibration storage inode');actualLogical+=st.size;actualAllocated+=Math.max(allocation(st.size),st.blocks*512);
 }
 const actualDirectories=['chunks','manifests'].reduce((n,d)=>n+(present(join(root,d))?Math.max(allocationUnit,allocation(fs.lstatSync(join(root,d)).size),fs.lstatSync(join(root,d)).blocks*512):0),0);
 assert(Math.max(actualLogical,actualAllocated)+actualDirectories+receiptCharge()+exportOverheadBytes<=calibrationChunkLimits.stored,'actual aggregate calibration storage reservation');
 const remaining=fs.statfsSync(root);assert(remaining.bavail*remaining.bsize>=calibrationChunkLimits.reserve,'calibration preservation reserve');
 const current=fs.lstatSync(path);assert.deepEqual({dev:current.dev,ino:current.ino},owner,'calibration owner changed before cleanup');
 assert.deepEqual(observe(root,subtree,links),before,'calibration tree changed before cleanup');
 if(!retainSource)fs.rmSync(path,{recursive:true});return ref;
}
