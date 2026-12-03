import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {packCalibrationChunks,openCalibrationChunks,calibrationChunkLimits as limits} from '../../scripts/enterprise/calibration-chunks.mjs';
import {runSuiteProcess} from '../../scripts/enterprise/suite-process.mjs';
const digest=b=>createHash('sha256').update(b).digest('hex');
function inventory(root){
 return ['chunks','manifests'].flatMap(dir=>fs.existsSync(join(root,dir))?fs.readdirSync(join(root,dir)).sort().map(name=>{
  const path=join(root,dir,name),s=fs.statSync(path);return {path:dir+'/'+name,dev:s.dev,ino:s.ino,bytes:s.size,allocated:s.blocks*512,sha256:digest(fs.readFileSync(path))};
 }):[]);
}
function working(root){fs.mkdirSync(join(root,'working'));const st=fs.statSync(join(root,'working'));return {dev:st.dev,ino:st.ino};}
async function fixture(t){
 const root=fs.mkdtempSync(join(tmpdir(),'calibration-reservation-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const row=await runSuiteProcess({argv:[process.execPath,'-e','process.exit(17)'],cwd:root,env:process.env,stdout:'pipe',stderr:'pipe',captureLimit:1024,timeoutMs:5000,recheck:async()=>{}});
 assert.equal(row.status,17);assert(row.supervision.cleanupConfirmed);return {root,rows:[row]};
}
test('actual 128 MiB reservation losslessly exceeds old 112 MiB allowance, deduplicates, and rejects over-cap without publication',async t=>{
 const {root,rows}=await fixture(t),owner=working(root),files=Array.from({length:4},(_,n)=>`working/large-${n}`),h=createHash('sha256');let first;
 // Preserve all 116 random MiB while keeping each owned file below the real per-file ceiling.
 for(const file of files){const fd=fs.openSync(join(root,file),'wx');
  try{for(let n=0;n<29;n++){const b=randomBytes(limits.chunk);first??=b;fs.writeSync(fd,b);h.update(b);}}finally{fs.closeSync(fd);}
 }
 const expected=h.digest('hex');fs.writeFileSync(join(root,'working/repeated'),first);
 const ref=packCalibrationChunks(root,'working',owner,rows),port=openCalibrationChunks(root,ref).verify();
 const readback=createHash('sha256');let bytes=0;for(const file of files)for(const b of port.chunks(file)){readback.update(b);bytes+=b.length;}
 assert.equal(bytes,116*limits.chunk);assert.equal(readback.digest('hex'),expected);assert.deepEqual(port.get('working/repeated'),first);
 const saved=inventory(root),logical=saved.reduce((n,e)=>n+e.bytes,0),allocated=saved.reduce((n,e)=>n+e.allocated,0);
 assert(logical>limits.stored-limits.manifest);assert(allocated>limits.stored-limits.manifest);assert(logical<=limits.stored&&allocated<=limits.stored);assert.equal(port.objects.length,116);
 const nextOwner=working(root);fs.writeFileSync(join(root,'working/dedup'),first);
 packCalibrationChunks(root,'working',nextOwner,rows);
 assert.deepEqual(inventory(root).filter(e=>e.path.startsWith('chunks/')),saved.filter(e=>e.path.startsWith('chunks/')));
 // An authenticated orphan also consumes the same aggregate allowance.
 const orphan=randomBytes(limits.chunk);fs.writeFileSync(join(root,'chunks',digest(orphan)+'.raw'),orphan);
 const lastOwner=working(root),over=join(root,'working/over'),out=fs.openSync(over,'wx'),overHash=createHash('sha256');
 try{for(let n=0;n<16;n++){const b=randomBytes(limits.chunk);fs.writeSync(out,b);overHash.update(b);}}finally{fs.closeSync(out);}
 const overDigest=overHash.digest('hex'),before=inventory(root);
 assert.throws(()=>packCalibrationChunks(root,'working',lastOwner,rows),/storage reservation|stored calibration reservation/);
 assert.deepEqual(inventory(root),before,'over-cap preflight published partial evidence');
 const retained=createHash('sha256'),input=fs.openSync(over,'r'),buffer=Buffer.alloc(limits.chunk);
 try{let n;while((n=fs.readSync(input,buffer,0,buffer.length,null))>0)retained.update(buffer.subarray(0,n));}finally{fs.closeSync(input);}
 assert.equal(retained.digest('hex'),overDigest);assert(fs.existsSync(over));
});
test('orphaned chunk authentication refuses corruption while retaining source and existing evidence',async t=>{
 const {root,rows}=await fixture(t),owner=working(root);fs.writeFileSync(join(root,'working/a'),'original');fs.mkdirSync(join(root,'chunks'));
 fs.writeFileSync(join(root,'chunks','0'.repeat(64)+'.raw'),'corrupt orphan');const before=inventory(root);
 assert.throws(()=>packCalibrationChunks(root,'working',owner,rows),/corrupt orphan/);
 assert.deepEqual(inventory(root),before);assert.equal(fs.readFileSync(join(root,'working/a'),'utf8'),'original');
});
test('prospective operator overhead is reserved before any publication or source deletion',async t=>{
 const {root,rows}=await fixture(t),owner=working(root),raw=Buffer.from('complete failed evidence');fs.writeFileSync(join(root,'working/result'),raw);
 assert.throws(()=>packCalibrationChunks(root,'working',owner,rows,{exportOverheadBytes:limits.stored}),/manifest storage reservation including export overhead/);
 assert.deepEqual(fs.readFileSync(join(root,'working/result')),raw);assert.deepEqual(inventory(root),[]);
 const ref=packCalibrationChunks(root,'working',owner,rows,{exportOverheadBytes:7221248+1024**2});
 assert.deepEqual(openCalibrationChunks(root,ref).verify().get('working/result'),raw);
 const actual=inventory(root).reduce((n,e)=>n+Math.max(e.bytes,e.allocated),0);
 assert(actual+7221248+1024**2<=limits.stored);
});
test('unique small incompressible chunks fit the actual 128 MiB cap only when bundled, with serial reuse and prior merging',async t=>{
 const {root,rows}=await fixture(t);fs.mkdirSync(join(root,'chunks'));
 // Authenticated orphan ballast is real allocated storage, never a mocked budget.
 for(let n=0;n<122;n++){const b=randomBytes(limits.chunk);fs.writeFileSync(join(root,'chunks',digest(b)+'.raw'),b);}
 const prior=inventory(root),allocated=prior.reduce((n,e)=>n+e.allocated,0),count=2000,data=[];
 assert(allocated+count*4096>limits.stored,'individual 4 KiB objects exceed the unchanged cap');
 working(root);fs.mkdirSync(join(root,'working/one'));
 for(let n=0;n<count;n++){const b=randomBytes(512);data.push(b);fs.writeFileSync(join(root,'working/one',String(n)),b);}
 const st=fs.statSync(join(root,'working/one'));
 const first=packCalibrationChunks(root,'working/one',{dev:st.dev,ino:st.ino},rows),port=openCalibrationChunks(root,first).verify();
 assert.equal(first.schemaVersion,3);assert(port.objects.length<10);
 for(let n=0;n<count;n++)assert.deepEqual(port.get('working/one/'+n),data[n]);
 const saved=inventory(root),bundles=saved.filter(e=>e.path.endsWith('.bundle'));
 assert.deepEqual(saved.filter(e=>e.path.endsWith('.raw')),prior);
 fs.mkdirSync(join(root,'working/two'));for(let n=0;n<10;n++)fs.writeFileSync(join(root,'working/two',String(n)),data[n]);
 const next=fs.statSync(join(root,'working/two')),second=packCalibrationChunks(root,'working/two',{dev:next.dev,ino:next.ino},rows);
 const top=fs.statSync(join(root,'working')),final=packCalibrationChunks(root,'working',{dev:top.dev,ino:top.ino},rows,{previous:[first,second]});
 const merged=openCalibrationChunks(root,final).verify();assert.equal(merged.files.length,count+10);
 for(let n=0;n<10;n++)assert.deepEqual(merged.get('working/two/'+n),data[n]);
 const after=inventory(root);assert.deepEqual(after.filter(e=>e.path.endsWith('.bundle')),bundles);
 assert.deepEqual(after.filter(e=>e.path.endsWith('.raw')),prior);
 assert(after.reduce((n,e)=>n+e.allocated,0)<=limits.stored);assert(after.reduce((n,e)=>n+e.bytes,0)<=limits.stored);
});
