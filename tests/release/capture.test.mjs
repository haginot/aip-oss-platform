import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {captureRelease} from '../../scripts/release/capture.mjs';
function fixture(t){
 const free=fs.statfsSync(tmpdir());assert(free.bavail*free.bsize>=128*1024**2+65536,'128 MiB reserve');
 const output=fs.mkdtempSync(join(tmpdir(),'release-capture-'));
 t.after(()=>fs.rmSync(output,{recursive:true,force:true}));
 return {output,cwd:output,env:process.env,stem:'test',timeoutMs:3000};
}
test('raw release output is readable before exit and independent retries retain both outputs',async t=>{
 const options=fixture(t);
 const first=captureRelease({...options,argv:[process.execPath,'-e','console.log("before exit");setTimeout(()=>console.error("last"),300)']});
 let found=false;
 for(let i=0;i<100;i++){
  const dirs=fs.readdirSync(options.output);
  if(dirs.length&&fs.readFileSync(join(options.output,dirs[0],'stdout.log'),'utf8').includes('before exit')){found=true;break;}
  await new Promise(r=>setTimeout(r,10));
 }
 assert(found);const a=await first;assert.equal(a.status,0);assert(a.capture.complete);
 const before=fs.readFileSync(join(a.capture.directory,'stdout.log'));
 const b=await captureRelease({...options,argv:[process.execPath,'-e','console.log("retry")']});
 assert.notEqual(a.capture.directory,b.capture.directory);
 assert.deepEqual(fs.readFileSync(join(a.capture.directory,'stdout.log')),before);
 assert.equal(fs.readFileSync(join(a.capture.directory,'stderr.log'),'utf8'),'last\n');
});
test('deadline preserves raw emitted bytes and marks failure without a passing receipt',async t=>{
 const options=fixture(t);
 const r=await captureRelease({...options,timeoutMs:300,argv:[process.execPath,'-e','console.log("before timeout");setInterval(()=>{},1000)']});
 assert.equal(r.error.code,'ETIMEDOUT');assert.equal(r.capture.complete,false);
 assert.equal(fs.readFileSync(join(r.capture.directory,'stdout.log'),'utf8'),'before timeout\n');
});
test('actual excessive output is bounded, retained as incomplete, and child is stopped',async t=>{
 const options=fixture(t);
 const r=await captureRelease({...options,maxBuffer:128,argv:[process.execPath,'-e','process.stdout.write("x".repeat(4096));setInterval(()=>{},1000)']});
 assert.equal(r.error.code,'ENOBUFS');assert.equal(r.capture.complete,false);
 assert.equal(fs.statSync(join(r.capture.directory,'stdout.log')).size,128);
 assert(r.capture.observed.stdout>=4096);
});
