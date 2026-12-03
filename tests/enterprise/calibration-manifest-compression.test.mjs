import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomBytes} from 'node:crypto';
import {deflateRawSync,inflateRawSync} from 'node:zlib';
import {hash} from '../../scripts/enterprise/evidence.mjs';
import {packCalibrationChunks,openCalibrationChunks,calibrationChunkLimits as limits} from '../../scripts/enterprise/calibration-chunks.mjs';
import {calibrationReferences} from '../../scripts/enterprise/calibration-proof.mjs';
import {runSuiteProcess} from '../../scripts/enterprise/suite-process.mjs';

const identity=p=>{const s=fs.lstatSync(p);return {dev:s.dev,ino:s.ino};};
function inventory(root){
 return ['chunks','manifests'].flatMap(dir=>fs.existsSync(join(root,dir))?fs.readdirSync(join(root,dir)).sort().map(name=>{
  const path=dir+'/'+name,s=fs.lstatSync(join(root,path));
  return {path,...identity(join(root,path)),bytes:s.size,allocated:s.blocks*512,mtime:s.mtimeMs,ctime:s.ctimeMs,sha256:hash(fs.readFileSync(join(root,path)))};
 }):[]);
}
function save(root,raw,schemaVersion=3){
 const ref={schemaVersion,path:'manifests/'+hash(raw)+'.json',sha256:hash(raw),bytes:raw.length};
 fs.mkdirSync(join(root,'manifests'),{recursive:true});fs.writeFileSync(join(root,ref.path),raw,{flag:'wx'});return ref;
}
function envelope(raw){return {schemaVersion:3,storageVersion:1,encoding:'deflate-raw-base64',decodedBytes:raw.length,decodedSha256:hash(raw),data:deflateRawSync(raw).toString('base64')};}
async function fixture(body){
 const root=fs.mkdtempSync(join(tmpdir(),'calibration-manifest-')),owned=identity(root);
 try{
  const row=await runSuiteProcess({argv:[process.execPath,'-e','process.exit(17)'],cwd:root,env:process.env,stdout:'pipe',stderr:'pipe',captureLimit:1024,timeoutMs:5000,recheck:async()=>{}});
  assert.equal(row.status,17);assert(row.supervision.cleanupConfirmed);
  await body(root,[row]);
 }finally{assert.deepEqual(identity(root),owned,'fixture root identity before cleanup');fs.rmSync(root,{recursive:true});}
}
const purpose='CALIBRATION_CHUNKS_NOT_AUTHORITY';

test('real near-cap store preserves long paths, historical manifests, portable references and refuses exhausted metadata preflight',async()=>{
 await fixture(async(root,rows)=>{
  fs.mkdirSync(join(root,'chunks'));let data;
  // Actual independent, authenticated orphan objects, not a simulated budget.
  for(let n=0;n<126;n++){const b=randomBytes(limits.chunk);data??=b;fs.writeFileSync(join(root,'chunks',hash(b)+'.raw'),b,{flag:'wx'});}
  const c={path:'chunks/'+hash(data)+'.raw',codec:'raw',sha256:hash(data),bytes:data.length,storedSha256:hash(data),storedBytes:data.length,offset:0};
  const old2=save(root,Buffer.from(JSON.stringify({schemaVersion:2,purpose,entries:[{path:'working/legacy',type:'file',mode:0o600,bytes:data.length,sha256:hash(data),chunks:[c]}]})+' '.repeat(256*1024)),2);
  const old3=save(root,Buffer.from(JSON.stringify({schemaVersion:3,purpose,bundles:[],entries:[]})+' '.repeat(256*1024)));
  assert.deepEqual(openCalibrationChunks(root,old2).verify().get('working/legacy'),data);openCalibrationChunks(root,old3).verify();
  const prior=inventory(root);
  fs.mkdirSync(join(root,'working'));
  const parent='working/'+'p'.repeat(180)+'/'+'q'.repeat(180);fs.mkdirSync(join(root,parent),{recursive:true});
  const paths=Array.from({length:4500},(_,n)=>parent+'/'+String(n).padStart(5,'0')+'x'.repeat(175));
  const bytes=Buffer.from([0,255,13,10,128,1]);
  for(const path of paths)fs.writeFileSync(join(root,path),bytes);
  const source=identity(join(root,paths[0]));let checked=0;
  const ref=packCalibrationChunks(root,'working',identity(join(root,'working')),rows,{previous:[old2,old3],verifyDependencies:()=>{
   checked++;assert.deepEqual(identity(join(root,paths[0])),source);assert.deepEqual(fs.readFileSync(join(root,paths[0])),bytes);
  }});
  assert.equal(checked,2);assert(!fs.existsSync(join(root,'working')));
  const stored=fs.readFileSync(join(root,ref.path)),outer=JSON.parse(stored);
  assert.equal(outer.storageVersion,1);assert.equal(outer.encoding,'deflate-raw-base64');
  const decoded=inflateRawSync(Buffer.from(outer.data,'base64'),{maxOutputLength:limits.manifest});
  assert.equal(decoded.length,outer.decodedBytes);assert.equal(hash(decoded),outer.decodedSha256);
  const port=openCalibrationChunks(root,ref).verify();assert.equal(port.files.length,paths.length+1);
  for(const path of paths)assert.deepEqual(port.get(path),bytes);
  assert.deepEqual(port.get('working/legacy'),data);
  const after=inventory(root);assert.deepEqual(after.filter(e=>prior.some(p=>p.path===e.path)),prior);
  const logical=after.reduce((n,e)=>n+e.bytes,0),allocated=after.reduce((n,e)=>n+e.allocated,0);
  assert(logical<=limits.stored&&allocated<=limits.stored);
  assert(logical-stored.length+decoded.length>limits.stored,'same actual objects with raw metadata exceed the unchanged logical cap');
  assert.equal(port.storedBytes,ref.bytes+port.objects.reduce((n,c)=>n+c.storedBytes,0));
  // Exercise the real portable reference contract and detached reader.
  const proof={record:{path:'record.json',bytes:1,sha256:hash('x')},working:{path:ref.path,bytes:ref.bytes,sha256:ref.sha256},
   chunks:port.objects.map(c=>({path:c.path,bytes:c.storedBytes,sha256:c.storedSha256}))};
  const refs=calibrationReferences(proof),portable=new Map(refs.slice(1).map(r=>[r.path,fs.readFileSync(join(root,r.path))]));
  const detached=openCalibrationChunks(null,ref,p=>portable.get(p)).verify();assert.deepEqual(detached.get(paths[0]),bytes);
  // Fill the remaining physical budget with valid raw orphans, sequentially.
  let remaining=limits.stored-allocated;
  while(remaining){const b=randomBytes(Math.min(limits.chunk,remaining));fs.writeFileSync(join(root,'chunks',hash(b)+'.raw'),b,{flag:'wx'});remaining-=b.length;}
  const full=inventory(root);assert.equal(full.reduce((n,e)=>n+e.allocated,0),limits.stored);
  fs.mkdirSync(join(root,'working'));fs.writeFileSync(join(root,'working/reused'),data);
  const owner=identity(join(root,'working')),sourceBefore=identity(join(root,'working/reused'));
  assert.throws(()=>packCalibrationChunks(root,'working',owner,rows),/manifest storage reservation/);
  assert.deepEqual(inventory(root),full,'exhaustion publishes no objects');assert.deepEqual(identity(join(root,'working')),owner);
  assert.deepEqual(identity(join(root,'working/reused')),sourceBefore);assert.deepEqual(fs.readFileSync(join(root,'working/reused')),data);
 });
});

test('compressed metadata rejects authenticated malformed streams and expansions before publication without modifying evidence',async()=>{
 await fixture(async(root,rows)=>{
  fs.mkdirSync(join(root,'working'));fs.writeFileSync(join(root,'working/source'),'retained source');
  const owner=identity(join(root,'working')),source=identity(join(root,'working/source'));
  const good=Buffer.from(JSON.stringify({schemaVersion:3,purpose,bundles:[],entries:[]}));
  for(const kind of ['corrupt','truncated','trailing','concatenated','expansion','over-limit','wrong-length','wrong-hash','wrong-schema','wrong-purpose','unknown-version','unknown-encoding','base64','incomplete-file']){
   let raw=good,e=envelope(raw),packed=Buffer.from(e.data,'base64');
   if(kind==='corrupt')packed=Buffer.from([255,255,255]);
   if(kind==='truncated')packed=packed.subarray(0,packed.length-1);
   if(kind==='trailing')packed=Buffer.concat([packed,Buffer.from('extra')]);
   if(kind==='concatenated')packed=Buffer.concat([packed,packed]);
   if(kind==='expansion'){packed=deflateRawSync(Buffer.alloc(limits.manifest+1));e.decodedBytes=64;}
   if(kind==='over-limit')e.decodedBytes=limits.manifest+1;
   if(kind==='wrong-length')e.decodedBytes++;
   if(kind==='wrong-hash')e.decodedSha256='0'.repeat(64);
   if(kind==='wrong-schema'){raw=Buffer.from(JSON.stringify({schemaVersion:2,purpose,entries:[]}));e=envelope(raw);packed=Buffer.from(e.data,'base64');}
   if(kind==='wrong-purpose'){raw=Buffer.from(JSON.stringify({schemaVersion:3,purpose:'AUTHORITY',bundles:[],entries:[]}));e=envelope(raw);packed=Buffer.from(e.data,'base64');}
   if(kind==='incomplete-file'){raw=Buffer.from(JSON.stringify({schemaVersion:3,purpose,bundles:[],entries:[{path:'working/lost',type:'file',mode:0o600,bytes:1,sha256:hash('x'),chunks:[]}]}));e=envelope(raw);packed=Buffer.from(e.data,'base64');}
   if(kind==='unknown-version')e.storageVersion=2;
   if(kind==='unknown-encoding')e.encoding='unknown';
   e.data=packed.toString('base64')+(kind==='base64'?'!':'');
   const ref=save(root,Buffer.from(JSON.stringify(e))),before=inventory(root);
   assert.throws(()=>openCalibrationChunks(root,ref).verify(),undefined,kind);
   assert.throws(()=>packCalibrationChunks(root,'working',owner,rows),undefined,kind);
   assert.deepEqual(inventory(root),before);assert.deepEqual(identity(join(root,'working')),owner);
   assert.deepEqual(identity(join(root,'working/source')),source);assert.equal(fs.readFileSync(join(root,'working/source'),'utf8'),'retained source');
   // Remove only this identity-owned deliberately malformed test object.
   const saved=before.find(v=>v.path===ref.path);assert.deepEqual(identity(join(root,ref.path)),{dev:saved.dev,ino:saved.ino});fs.unlinkSync(join(root,ref.path));
  }
 });
});

test('stored authentication and full compressed archive readback still reject changed bytes and corrupt file digests',async()=>{
 await fixture(async(root,rows)=>{
  fs.mkdirSync(join(root,'working'));const b=Buffer.from('lossless evidence');fs.writeFileSync(join(root,'working/file'),b);
  for(let n=0;n<20;n++)fs.writeFileSync(join(root,'working/repeated-'+n),b);
  const ref=packCalibrationChunks(root,'working',identity(join(root,'working')),rows),stored=fs.readFileSync(join(root,ref.path));
  assert.throws(()=>openCalibrationChunks(null,{...ref,sha256:'0'.repeat(64)},()=>stored));
  assert.throws(()=>openCalibrationChunks(null,ref,()=>Buffer.concat([stored,Buffer.from(' ')])));
  const e=JSON.parse(stored);assert.equal(e.storageVersion,1);
  const m=JSON.parse(inflateRawSync(Buffer.from(e.data,'base64')));m.entries.find(v=>v.type==='file').sha256=hash('wrong');
  const bad=save(root,Buffer.from(JSON.stringify(envelope(Buffer.from(JSON.stringify(m))))));
  assert.throws(()=>openCalibrationChunks(root,bad).verify(),/file readback digest/);
  assert.deepEqual(fs.readFileSync(join(root,ref.path)),stored);assert.deepEqual(openCalibrationChunks(root,ref).verify().get('working/file'),b);
 });
});
