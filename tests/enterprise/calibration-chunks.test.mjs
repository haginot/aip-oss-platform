import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {packCalibrationChunks,openCalibrationChunks,verifyCalibrationObject} from '../../scripts/enterprise/calibration-chunks.mjs';
import {runSuiteProcess} from '../../scripts/enterprise/suite-process.mjs';
async function fixture(t){
 const root=fs.mkdtempSync(join(tmpdir(),'calibration-chunks-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(join(root,'working'));const s=fs.statSync(join(root,'working'));
 const row=await runSuiteProcess({argv:[process.execPath,'-e','process.exit(17)'],cwd:root,env:process.env,stdout:'pipe',stderr:'pipe',captureLimit:1024,timeoutMs:5000,recheck:async()=>{}});
 assert.equal(row.status,17);return {root,owner:{dev:s.dev,ino:s.ino},rows:[row]};
}
test('chunk storage preserves incompressible bytes, repeated content and nested declared links without extraction',async t=>{
 const {root,owner,rows}=await fixture(t),data=randomBytes(2*1024**2+19);
 fs.writeFileSync(join(root,'working/a'),data);fs.writeFileSync(join(root,'working/b'),data);
 fs.mkdirSync(join(root,'dependency'));fs.mkdirSync(join(root,'working/nested'));
 fs.symlinkSync(join(root,'dependency'),join(root,'working/nested/node_modules'));
 const links=[{path:'working/nested/node_modules',target:join(root,'dependency'),canonicalTarget:join(root,'dependency'),dependencySha256:'a'.repeat(64)}];
 let checked=0;
 const ref=packCalibrationChunks(root,'working',owner,rows,{links,verifyDependencies:()=>{checked++;}});
 assert.equal(checked,2);assert(!fs.existsSync(join(root,'working')));
 const p=openCalibrationChunks(root,ref).verify();assert.deepEqual(p.get('working/a'),data);assert.deepEqual(p.get('working/b'),data);
 assert.equal(p.rawBytes,data.length*2);assert(p.storedBytes<data.length+20000);
 const object=p.objects[0];fs.appendFileSync(join(root,object.path),'bad');
 assert.throws(()=>openCalibrationChunks(root,ref).verify(),/length|corrupt/);
});
test('unknown or changed link and changed dependency reject before deleting original failed output',async t=>{
 const {root,owner,rows}=await fixture(t);fs.mkdirSync(join(root,'dependency'));
 fs.symlinkSync(join(root,'dependency'),join(root,'working/node_modules'));
 assert.throws(()=>packCalibrationChunks(root,'working',owner,rows),/unknown.*link/);
 const links=[{path:'working/node_modules',target:join(root,'wrong'),canonicalTarget:join(root,'dependency'),dependencySha256:'a'.repeat(64)}];
 assert.throws(()=>packCalibrationChunks(root,'working',owner,rows,{links}),/retargeted/);
 assert(fs.existsSync(join(root,'working')));assert(!fs.existsSync(join(root,'chunks')));
});
test('serial settlement merges prior suite manifests and counts repeated payload once',async t=>{
 const {root,rows}=await fixture(t);const refs=[];
 for(let n=0;n<2;n++){
  const dir='working/suite-'+n;fs.mkdirSync(join(root,dir));fs.writeFileSync(join(root,dir,'result'),'same failed evidence');const s=fs.statSync(join(root,dir));
  refs.push(packCalibrationChunks(root,dir,{dev:s.dev,ino:s.ino},rows));
 }
 const s=fs.statSync(join(root,'working'));
 const final=packCalibrationChunks(root,'working',{dev:s.dev,ino:s.ino},rows,{previous:refs});
 const port=openCalibrationChunks(root,final).verify();assert.equal(port.objects.length,1);assert.equal(port.files.length,2);
});
test('streamed archive exceeds the failed r10 raw size without a giant JSON or duplicate working tree',async t=>{
 const {root,owner,rows}=await fixture(t),bytes=280145921;
 let remaining=bytes,index=0;
 while(remaining){const n=Math.min(remaining,32*1024**2),file=join(root,'working/large-'+index++);fs.writeFileSync(file,'');fs.truncateSync(file,n);remaining-=n;}
 const ref=packCalibrationChunks(root,'working',owner,rows),port=openCalibrationChunks(root,ref);
 let reconstructed=0;for(const e of port.files)for(const chunk of port.chunks(e.path)){assert(chunk.length<=1024**2);reconstructed+=chunk.length;}
 assert.equal(reconstructed,bytes);assert(port.storedBytes<1024**2);assert.equal(fs.existsSync(join(root,'working')),false);
});

import {gzipSync,brotliCompressSync,constants} from 'node:zlib';
import {hash} from '../../scripts/enterprise/evidence.mjs';
const structured=()=>Buffer.from(Array.from({length:1800},(_,i)=>JSON.stringify({event:'calibration-result',suite:i%8,index:i,status:'failed',detail:'retained diagnostic output',duration:i*13})+'\n').join(''));
function legacy(root,data,codec,path){
 const packed=codec==='gzip'?gzipSync(data,{level:9}):data;
 const c={path:'chunks/'+hash(data)+'.'+codec,codec,sha256:hash(data),bytes:data.length,storedSha256:hash(packed),storedBytes:packed.length};
 fs.mkdirSync(join(root,'chunks'),{recursive:true});fs.mkdirSync(join(root,'manifests'),{recursive:true});
 fs.writeFileSync(join(root,c.path),packed);
 const raw=Buffer.from(JSON.stringify({schemaVersion:2,purpose:'CALIBRATION_CHUNKS_NOT_AUTHORITY',entries:[{path,type:'file',mode:0o600,bytes:data.length,sha256:hash(data),chunks:[{...c,offset:0}]}]}));
 const ref={schemaVersion:2,path:'manifests/'+hash(raw)+'.json',sha256:hash(raw),bytes:raw.length};fs.writeFileSync(join(root,ref.path),raw);return {c,ref};
}
test('structured text selects Brotli4 and streams exact evidence',async t=>{
 const {root,owner,rows}=await fixture(t),data=structured();
 const br=brotliCompressSync(data,{params:{[constants.BROTLI_PARAM_QUALITY]:4}});
 assert(br.length<gzipSync(data,{level:6}).length);
 fs.writeFileSync(join(root,'working/report'),data);
 const ref=packCalibrationChunks(root,'working',owner,rows),port=openCalibrationChunks(root,ref).verify();
 assert.equal(port.files[0].chunks[0].codec,'br');assert.equal(port.files[0].chunks[0].sliceBytes,br.length);
 assert.deepEqual(Buffer.concat([...port.chunks('working/report')]),data);assert.deepEqual(port.get('working/report'),data);
});
test('legacy raw and gzip9 manifests retain bytes and inodes across mixed serial settlement',async t=>{
 const {root,rows}=await fixture(t),data=structured(),random=randomBytes(4096);
 const old=[legacy(root,data,'gzip','working/old-gzip'),legacy(root,random,'raw','working/old-raw')];
 const snapshots=old.flatMap(({c,ref})=>[c.path,ref.path]).map(path=>({path,bytes:fs.readFileSync(join(root,path)),ino:fs.statSync(join(root,path)).ino}));
 for(const {ref} of old)openCalibrationChunks(root,ref).verify();
 fs.mkdirSync(join(root,'working/new'));fs.writeFileSync(join(root,'working/new/gzip'),data);fs.writeFileSync(join(root,'working/new/raw'),random);
 fs.writeFileSync(join(root,'working/new/br'),Buffer.concat([data,Buffer.from('new content')]));
 const s=fs.statSync(join(root,'working/new')),next=packCalibrationChunks(root,'working/new',{dev:s.dev,ino:s.ino},rows);
 const top=fs.statSync(join(root,'working')),ref=packCalibrationChunks(root,'working',{dev:top.dev,ino:top.ino},rows,{previous:[...old.map(x=>x.ref),next]});
 const port=openCalibrationChunks(root,ref).verify();assert.equal(port.objects.length,3);assert.equal(port.files.length,5);
 assert.deepEqual(new Set(port.files.flatMap(e=>e.chunks.map(c=>c.codec))),new Set(['raw','gzip','br']));
 assert.deepEqual(port.get('working/new/gzip'),data);
 for(const x of snapshots){assert.deepEqual(fs.readFileSync(join(root,x.path)),x.bytes);assert.equal(fs.statSync(join(root,x.path)).ino,x.ino);}
});
for(const kind of ['corrupt','unknown','truncated','oversized','wrong-length','wrong-stored-hash']){
 test('rejects '+kind+' Brotli without changing source or existing evidence',async t=>{
  const {root,owner,rows}=await fixture(t),data=structured();
  fs.writeFileSync(join(root,'working/source'),data);
  const packed=brotliCompressSync(data,{params:{[constants.BROTLI_PARAM_QUALITY]:4}});
  const c={path:'chunks/'+hash(data)+'.br',codec:'br',sha256:hash(data),bytes:data.length,storedBytes:packed.length,storedSha256:hash(packed),offset:0};
  let bytes=packed;
  if(kind==='corrupt'){bytes=Buffer.from(packed);bytes[0]^=255;}
  if(kind==='truncated')bytes=packed.subarray(0,packed.length-3);
  if(kind==='oversized')c.bytes=1;
  if(kind==='wrong-length')c.bytes=data.length+1;
  if(kind==='unknown'){c.codec='other';c.path='chunks/'+hash(data)+'.other';}
  if(kind!=='wrong-stored-hash'){c.storedBytes=bytes.length;c.storedSha256=hash(bytes);}else c.storedSha256='0'.repeat(64);
  fs.mkdirSync(join(root,'chunks'));fs.writeFileSync(join(root,c.path),bytes);
  const raw=Buffer.from(JSON.stringify({schemaVersion:2,purpose:'CALIBRATION_CHUNKS_NOT_AUTHORITY',entries:[{path:'working/old',type:'file',mode:0o600,bytes:c.bytes,sha256:hash(data),chunks:[c]}]}));
  const ref={schemaVersion:2,path:'manifests/'+hash(raw)+'.json',sha256:hash(raw),bytes:raw.length};
  fs.mkdirSync(join(root,'manifests'));fs.writeFileSync(join(root,ref.path),raw);
  const paths=[c.path,ref.path,'working/source'],snapshots=paths.map(p=>({p,b:fs.readFileSync(join(root,p)),s:fs.statSync(join(root,p))}));
  assert.throws(()=>openCalibrationChunks(root,ref).verify());
  assert.throws(()=>packCalibrationChunks(root,'working',owner,rows,{previous:[ref]}));
  for(const {p,b,s} of snapshots){assert.deepEqual(fs.readFileSync(join(root,p)),b);assert.equal(fs.statSync(join(root,p)).ino,s.ino);}
  assert.deepEqual(fs.readdirSync(join(root,'chunks')),[c.path.split('/')[1]]);
  assert.deepEqual(fs.readdirSync(join(root,'manifests')),[ref.path.split('/')[1]]);
 });
}
function bundleFixture(data){
 const header=Buffer.alloc(85);header.write('CB01');header.writeUInt32BE(1,4);
 header.writeUInt32BE(data.length,12);header.writeUInt32BE(data.length,16);
 Buffer.from(hash(data),'hex').copy(header,21);Buffer.from(hash(data),'hex').copy(header,53);
 return Buffer.concat([header,data]);
}
for(const kind of ['tampered','truncated','unknown-schema','unknown-codec','oversized','boundary','decoded-hash','extra-bytes','symlink','hardlink']){
 test('orphan bundle '+kind+' rejects before publication or source deletion',async t=>{
  const {root,owner,rows}=await fixture(t),data=randomBytes(512);fs.writeFileSync(join(root,'working/source'),data);
  let b=bundleFixture(data);
  if(kind==='tampered')b[b.length-1]^=1;
  if(kind==='truncated')b=b.subarray(0,b.length-1);
  if(kind==='unknown-schema')b.write('CB99');
  if(kind==='unknown-codec')b[20]=255;
  if(kind==='oversized')b.writeUInt32BE(1024**2+1,16);
  if(kind==='boundary')b.writeUInt32BE(1,8);
  if(kind==='decoded-hash')b[21]^=1;
  if(kind==='extra-bytes')b=Buffer.concat([b,Buffer.from('extra')]);
  fs.mkdirSync(join(root,'chunks'));const path='chunks/'+hash(b)+'.bundle';
  if(kind==='symlink'){fs.writeFileSync(join(root,'target'),b);fs.symlinkSync(join(root,'target'),join(root,path));}
  else{fs.writeFileSync(join(root,path),b);if(kind==='hardlink')fs.linkSync(join(root,path),join(root,'alias'));}
  const inode=fs.lstatSync(join(root,path)).ino;
  assert.throws(()=>packCalibrationChunks(root,'working',owner,rows));
  assert.equal(fs.lstatSync(join(root,path)).ino,inode);assert.deepEqual(fs.readFileSync(join(root,'working/source')),data);
  assert.deepEqual(fs.readdirSync(join(root,'chunks')),[path.split('/')[1]]);assert(!fs.existsSync(join(root,'manifests')));
 });
}
test('valid orphan bundle is reused without rewriting its bytes or inode',async t=>{
 const {root,owner,rows}=await fixture(t),data=randomBytes(512),b=bundleFixture(data),path='chunks/'+hash(b)+'.bundle';
 fs.mkdirSync(join(root,'chunks'));fs.writeFileSync(join(root,path),b);const inode=fs.statSync(join(root,path)).ino;
 fs.writeFileSync(join(root,'working/source'),data);const ref=packCalibrationChunks(root,'working',owner,rows);
 assert.deepEqual(openCalibrationChunks(root,ref).get('working/source'),data);assert.deepEqual(fs.readFileSync(join(root,path)),b);
 assert.equal(fs.statSync(join(root,path)).ino,inode);assert.deepEqual(fs.readdirSync(join(root,'chunks')),[path.split('/')[1]]);
});
test('independent bundle readback failure retains source and crash evidence',async t=>{
 const {root,owner,rows}=await fixture(t),data=randomBytes(512);fs.writeFileSync(join(root,'working/source'),data);
 const sync=fs.fsyncSync;let changed=false;
 const mock=t.mock.method(fs,'fsyncSync',function(fd){
  const out=sync.call(this,fd),dir=join(root,'chunks');
  if(!changed&&fs.existsSync(dir)){
   const name=fs.readdirSync(dir).find(n=>n.endsWith('.bundle'));
   if(name){changed=true;fs.appendFileSync(join(dir,name),'corrupt');}
  }
  return out;
 });
 try{assert.throws(()=>packCalibrationChunks(root,'working',owner,rows),/reservation|length|readback|bundle/);}finally{mock.mock.restore();}
 assert(changed);assert.deepEqual(fs.readFileSync(join(root,'working/source')),data);
 assert.equal(fs.readdirSync(join(root,'chunks')).length,1,'retain interrupted publication');
 assert(!fs.existsSync(join(root,'manifests')));
});


test('solid bundle readback authenticates similar files, bounded expansion and every frame byte',async t=>{
 const {root,owner,rows}=await fixture(t),seed=randomBytes(65536);
 const originals=[];
 for(let i=0;i<8;i++){
  const raw=Buffer.from(seed);raw.writeUInt32LE(i);const path='working/member-'+i;
  fs.writeFileSync(join(root,path),raw);originals.push({path,raw,ino:fs.statSync(join(root,path)).ino});
 }
 const ref=packCalibrationChunks(root,'working',owner,rows,{retainSource:true});
 const port=openCalibrationChunks(root,ref).verify();assert.equal(port.objects.length,1);
 const original=fs.readFileSync(join(root,port.objects[0].path));assert.equal(original.toString('ascii',0,4),'CB03');
 for(const bad of [original.subarray(0,-1),Buffer.concat([original,Buffer.from('trailing')]),Buffer.from(original)]){
  if(bad.length===original.length)bad.writeUInt32BE(0xffffffff,4);
  const path='chunks/'+hash(bad)+'.bundle';fs.writeFileSync(join(root,path),bad);
  assert.throws(()=>verifyCalibrationObject(root,path));assert.throws(()=>packCalibrationChunks(root,'working',owner,rows,{retainSource:true}));
  fs.unlinkSync(join(root,path));
 }
 for(const e of originals){assert.equal(fs.statSync(join(root,e.path)).ino,e.ino);assert.deepEqual(port.get(e.path),e.raw);assert.deepEqual(fs.readFileSync(join(root,e.path)),e.raw);}
 assert.deepEqual(fs.readFileSync(join(root,port.objects[0].path)),original);
});

test('retained CB02 Brotli objects stay addressable alongside new solid bundles',async t=>{
 const {root,owner,rows}=await fixture(t),raw=Buffer.from('retained Brotli payload\n'.repeat(128));
 const inner=bundleFixture(raw),prefix=Buffer.alloc(8);prefix.write('CB02');prefix.writeUInt32BE(inner.length,4);
 const original=Buffer.concat([prefix,brotliCompressSync(inner)]),path='chunks/'+hash(original)+'.bundle';
 fs.mkdirSync(join(root,'chunks'));fs.writeFileSync(join(root,path),original);const inode=fs.statSync(join(root,path)).ino;
 fs.writeFileSync(join(root,'working/legacy'),raw);
 const ref=packCalibrationChunks(root,'working',owner,rows,{retainSource:true}),port=openCalibrationChunks(root,ref).verify();
 assert.deepEqual(port.objects.map(e=>e.path),[path]);assert.deepEqual(port.get('working/legacy'),raw);
 assert.equal(fs.statSync(join(root,path)).ino,inode);assert.deepEqual(fs.readFileSync(join(root,path)),original);
});

import {crc32,deflateSync,inflateRawSync} from 'node:zlib';
import {canonicalCapture} from '../../scripts/enterprise/calibration-png.mjs';
import {calibrationExportAllocation} from '../../scripts/enterprise/calibration-storage.mjs';
import {calibrationChunkLimits as limits} from '../../scripts/enterprise/calibration-chunks.mjs';

function wireChunk(name,payload){
 const tag=Buffer.from(name),size=Buffer.alloc(4),crc=Buffer.alloc(4);size.writeUInt32BE(payload.length);
 crc.writeUInt32BE(crc32(Buffer.concat([tag,payload])));return Buffer.concat([size,tag,payload,crc]);
}
function gridScreenshot(width,height,variation,edgeOnly=false){
 const header=Buffer.from([0,0,0,0,0,0,0,0,8,2,0,0,0]);header.writeUInt32BE(width);header.writeUInt32BE(height,4);
 const stride=width*3,rows=Buffer.alloc((stride+1)*height);let x=0xa8e91;
 for(let y=0;y<height;y++)for(let i=1;i<=stride;i++){x^=x<<13;x^=x>>>17;x^=x<<5;rows[y*(stride+1)+i]=x;}
 if(variation!==undefined){
  // Quantized native samples compress within each IDAT. Sparse changes at each
  // 64-pixel boundary move the bit alignment of otherwise similar screenshots.
  for(let y=0;y<height;y++)for(let i=1;i<=stride;i++)rows[y*(stride+1)+i]&=0xf0;
  if(edgeOnly)rows[rows.length-1]^=variation;
  else for(let y=0;y<height;y+=64)for(let x=0;x<width;x+=64)rows[y*(stride+1)+x*3+1]^=variation;
 }
 const compressed=deflateSync(rows,{level:1}),prefix=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),wireChunk('IHDR',header)]),end=wireChunk('IEND',Buffer.alloc(0));
 const closed=Buffer.concat([prefix,wireChunk('IDAT',compressed.subarray(0,1)),wireChunk('IDAT',compressed.subarray(1)),end]);
 const issued=canonicalCapture(closed),parts=[];
 for(let pos=8;pos<issued.length;){const n=issued.readUInt32BE(pos);if(issued.toString('latin1',pos+4,pos+8)==='IDAT')parts.push(issued.subarray(pos+8,pos+8+n));pos+=n+12;}
 assert(Buffer.concat(parts).equals(compressed),'control uses identical IDAT payloads');return {closed,issued};
}
function digestFile(path){const s=fs.lstatSync(path);return {ino:s.ino,dev:s.dev,mode:s.mode,mtime:s.mtimeMs,ctime:s.ctimeMs,bytes:s.size,sha256:hash(fs.readFileSync(path))};}

test('PNG tile frames cross the object boundary, reject forged recipes and preserve closed IDAT segmentation',async t=>{
 const {root,owner,rows}=await fixture(t),{closed,issued}=gridScreenshot(641,561);
 assert(issued.length>limits.chunk && !issued.equals(closed));
 fs.writeFileSync(join(root,'working/closed.png'),closed);fs.writeFileSync(join(root,'working/image'),issued);
 const before=digestFile(join(root,'working/closed.png'));
 const ref=packCalibrationChunks(root,'working',owner,rows,{retainSource:true}),port=openCalibrationChunks(root,ref).verify();
 assert.deepEqual(port.get('working/closed.png'),closed);assert(!port.files.find(e=>e.path.endsWith('closed.png')).png);
 const e=port.files.find(e=>e.path==='working/image');assert(e.png && e.chunks.length>1);
 assert(port.objects.every(c=>c.storedBytes<=limits.chunk+1024));assert(e.chunks.every(c=>c.bytes<=limits.chunk));
 const streamed=[...port.chunks(e.path)];assert.deepEqual(streamed.map(b=>b.length),[limits.chunk,issued.length-limits.chunk]);assert(Buffer.concat(streamed).equals(issued));
 const stored=JSON.parse(fs.readFileSync(join(root,ref.path))),manifest=stored.encoding?JSON.parse(inflateRawSync(Buffer.from(stored.data,'base64'))):stored;
 const mutateGrid=(e,change)=>{const grid=Buffer.from(e.png.grid,'base64');change(grid);e.png.grid=grid.toString('base64');};
 for(const [name,damage] of Object.entries({
  codec:e=>{e.png.codec+='x';},metadataCRC:e=>{const b=Buffer.from(e.png.prefix,'base64');b[b.length-1]^=1;e.png.prefix=b.toString('base64');},
  gridTruncation:e=>{e.png.grid=e.png.grid.slice(0,-4);},frameIndex:e=>mutateGrid(e,g=>g.writeUInt16BE(65535)),
  recordBoundary:e=>mutateGrid(e,g=>g.writeUInt32BE(1,2)),edgeShape:e=>mutateGrid(e,g=>g.copy(g,g.length-6,0,6)),
  length:e=>{e.bytes--;},fileLimit:e=>{e.bytes=64*1024**2+1;},outputSHA:e=>{e.sha256='0'.repeat(64);}
 })){
  const m=structuredClone(manifest);damage(m.entries.find(e=>e.path==='working/image'));const raw=Buffer.from(JSON.stringify(m));
  const bad={...ref,bytes:raw.length,sha256:hash(raw),path:'manifests/'+hash(raw)+'.json'};
  assert.throws(()=>openCalibrationChunks(null,bad,p=>p===bad.path?raw:fs.readFileSync(join(root,p))).get('working/image'),undefined,name);
 }
 for(const trim of [false,true]){
  const object=port.objects.at(-1),data=fs.readFileSync(join(root,object.path));data[data.length-1]^=1;
  assert.throws(()=>openCalibrationChunks(null,ref,p=>p===object.path?(trim?data.subarray(0,-1):data):fs.readFileSync(join(root,p))).verify());
 }
 assert.deepEqual(digestFile(join(root,'working/closed.png')),before);assert(openCalibrationChunks(root,ref).get(e.path).equals(issued));
});

test('PNG reservations fit exactly, refuse the next allocation unit and reuse authenticated frames after interruption',async t=>{
 const {root,owner,rows}=await fixture(t),{issued}=gridScreenshot(81,75),name=join(root,'working/new.png');
 fs.writeFileSync(name,issued,{mode:0o640});const original=digestFile(name),unit=Math.max(4096,fs.statfsSync(root).bsize);
 const options={futureSourceReceiptBytes:4*unit,retainSource:true};let baseline;
 assert.throws(()=>packCalibrationChunks(root,'working',owner,rows,{...options,onCapacity:r=>{baseline=r;throw Error('sized');}}),/sized/);
 const exact=limits.stored-baseline.sourceProofBound;let refused;
 assert.throws(()=>packCalibrationChunks(root,'working',owner,rows,{...options,exportOverheadBytes:exact+unit,onCapacity:r=>{refused=r;}}),/manifest storage reservation/);
 assert.equal(refused.simultaneousBound,limits.stored+unit);assert.deepEqual(fs.readdirSync(root),['working']);assert.deepEqual(digestFile(name),original);
 let admitted;const open=fs.openSync;
 const fault=t.mock.method(fs,'openSync',function(p,...a){if(typeof p==='string' && p.includes('/manifests/') && a[0]==='wx')throw Error('interrupted manifest');return open.call(this,p,...a);});
 try{assert.throws(()=>packCalibrationChunks(root,'working',owner,rows,{...options,exportOverheadBytes:exact,onCapacity:r=>{admitted=r;}}),/interrupted manifest/);}
 finally{fault.mock.restore();}
 assert.equal(admitted.simultaneousBound,limits.stored);assert.deepEqual(digestFile(name),original);
 const chunks=fs.readdirSync(join(root,'chunks')).map(path=>[path,digestFile(join(root,'chunks',path))]);assert(chunks.length>0);
 assert.deepEqual(fs.readdirSync(join(root,'manifests')),[]);
 const ref=packCalibrationChunks(root,'working',owner,rows,options);assert.deepEqual(openCalibrationChunks(root,ref).verify().get('working/new.png'),issued);
 for(const [p,id] of chunks)assert.deepEqual(digestFile(join(root,'chunks',p)),id);assert.deepEqual(digestFile(name),original);
 // Corrupt new input must never be admitted as an opaque fallback or alter a closed archive.
 const corrupt=Buffer.from(issued);corrupt[corrupt.length-1]^=1;fs.writeFileSync(join(root,'working/corrupt.png'),corrupt);
 assert.throws(()=>packCalibrationChunks(root,'working',owner,rows,options),/CRC/);assert.deepEqual(fs.readFileSync(join(root,'working/corrupt.png')),corrupt);
 assert.deepEqual(digestFile(name),original);assert(openCalibrationChunks(root,ref).get('working/new.png').equals(issued));
 t.diagnostic(JSON.stringify({archiveCase:'png-reservation-retry',unit,baseline,admitted,refused,reused:chunks,original,ref}));
});

test('serial finalization merges a settled PNG recipe and schema-2 file after the producer subtree is gone',async t=>{
 const {root,owner,rows}=await fixture(t),{issued}=gridScreenshot(69,71),old=legacy(root,Buffer.from('historical'),'gzip','working/prior.txt');
 const path='working/suite',absolute=join(root,path);fs.mkdirSync(absolute);fs.writeFileSync(join(absolute,'image.png'),issued);
 const s=fs.statSync(absolute),ref=packCalibrationChunks(root,path,{dev:s.dev,ino:s.ino},rows);assert(!fs.existsSync(absolute));
 const merged=packCalibrationChunks(root,'working',owner,rows,{previous:[old.ref,ref]});assert(!fs.existsSync(join(root,'working')));
 const port=openCalibrationChunks(root,merged).verify();assert(port.get(path+'/image.png').equals(issued));assert.equal(port.get('working/prior.txt').toString(),'historical');
});

test('positional XOR and tile reuse reduce physical archive allocation against exact handling of the same IDAT payloads',async t=>{
 const {root,rows}=await fixture(t),measurements=[];
 for(const side of ['closed','issued']){
  const archive=join(root,side),working=join(archive,'working');fs.mkdirSync(working,{recursive:true});
  const images=[];
  for(let i=0;i<9;i++){
   const pair=gridScreenshot(257,193,i);images.push(pair[side]);fs.writeFileSync(join(working,i+'.png'),pair[side]);
  }
  const {dev,ino}=fs.statSync(working);let reservation;
  const ref=packCalibrationChunks(archive,'working',{dev,ino},rows,{retainSource:true,onCapacity:r=>{reservation=r;}});
  const port=openCalibrationChunks(archive,ref).verify();let deltas=0;
  for(const [i,b] of images.entries()){
   const path='working/'+i+'.png',e=port.files.find(e=>e.path===path);assert(port.get(path).equals(b));
   if(side==='closed')assert(!e.png);else {assert(e.png);deltas+=Buffer.from(e.png.bases,'base64').length/8;}
  }
  if(side==='issued')assert(deltas>=8,'expected positional delta references');
  const closure=calibrationExportAllocation([join(archive,'chunks'),join(archive,'manifests')]);
  measurements.push({side,closure,reservation,deltas,raw:port.rawBytes,stored:port.storedBytes,hashes:images.map(hash)});
 }
 assert(measurements[1].closure.chargedBytes<measurements[0].closure.chargedBytes,'expected measured archive allocation reduction');
 t.diagnostic(JSON.stringify({archiveCase:'set-packing-comparison',measurements,allPhysical:calibrationExportAllocation([root])}));
});


test('serial packs reuse earlier tile frames across suite boundaries and retain exact independent file recipes',async t=>{
 const {root,owner,rows}=await fixture(t),refs=[],bytes=[];
 for(let i=0;i<2;i++){
  const path='working/unit-'+i,absolute=join(root,path);fs.mkdirSync(absolute);
  const {dev,ino}=fs.statSync(absolute),image=gridScreenshot(257,193,i,true).issued;bytes.push(image);
  fs.writeFileSync(join(absolute,'edge.png'),image);
  refs.push(packCalibrationChunks(root,path,{dev,ino},rows));assert(!fs.existsSync(absolute));
 }
 const first=openCalibrationChunks(root,refs[0]).verify(),second=openCalibrationChunks(root,refs[1]).verify();
 const original=first.files[0].chunks.map(c=>c.sha256),parts=second.files[0].chunks;
 assert(parts.some(c=>original.includes(c.sha256)),'unchanged tiles reference already settled frames');
 const extra=parts.filter(c=>!original.includes(c.sha256));assert.equal(extra.length,1);assert.equal(extra[0].bytes,6,'one clipped 1x1 RGB tile');
 const merged=packCalibrationChunks(root,'working',owner,rows,{previous:refs});const port=openCalibrationChunks(root,merged).verify();
 for(const [i,image] of bytes.entries())assert(port.get('working/unit-'+i+'/edge.png').equals(image));
 t.diagnostic(JSON.stringify({archiveCase:'serial-tile-reuse',original,extraRawBytes:extra[0].bytes,images:bytes.map(hash),closure:calibrationExportAllocation([join(root,'chunks'),join(root,'manifests')])}));
});
