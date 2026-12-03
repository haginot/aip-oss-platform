import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {readRetainedFile} from '../../scripts/enterprise/retained-file.mjs';
function fixture(t){const root=fs.mkdtempSync(join(tmpdir(),'retained-file-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;}
test('retained reader returns exact binary and empty bytes within the admitted extent',t=>{
 const root=fixture(t),path=join(root,'raw'),raw=Buffer.from([0,255,254,1]);fs.writeFileSync(path,raw);
 assert.deepEqual(readRetainedFile(path,{maxBytes:4}),raw);
 assert.deepEqual(readRetainedFile(path,{maxBytes:12,exact:false}),raw);
 fs.writeFileSync(path,'');assert.deepEqual(readRetainedFile(path,{maxBytes:0}),Buffer.alloc(0));
});
test('retained reader rejects invalid bounds, oversize, aliases and nonregular targets',t=>{
 const root=fixture(t),path=join(root,'raw');fs.writeFileSync(path,'four');
 for(const maxBytes of [-1,NaN,Infinity,1.5])assert.throws(()=>readRetainedFile(path,{maxBytes}),/read bound/);
 assert.throws(()=>readRetainedFile(path,{maxBytes:3}),/reservation/);
 assert.throws(()=>readRetainedFile(path,{maxBytes:5}),/length/);
 fs.symlinkSync(path,join(root,'symlink'));assert.throws(()=>readRetainedFile(join(root,'symlink'),{maxBytes:4}));
 fs.linkSync(path,join(root,'hardlink'));assert.throws(()=>readRetainedFile(path,{maxBytes:4}),/independent regular/);
 assert.throws(()=>readRetainedFile(root,{maxBytes:4096}),/independent regular/);
});
test('actual growth, truncation, replacement and aliasing during bounded read are rejected',t=>{
 const root=fixture(t),original=fs.readSync;
 for(const mutation of ['grow','truncate','replace','alias']){
  const path=join(root,mutation),raw=Buffer.alloc(32,65);fs.writeFileSync(path,raw);let injected=false,totalRequested=0;
  try{
   fs.readSync=function(fd,buffer,offset,length,position){
    totalRequested+=length;const result=original.call(fs,fd,buffer,offset,length,position);
    if(!injected){injected=true;
     if(mutation==='grow')fs.appendFileSync(path,Buffer.alloc(8192));
     if(mutation==='truncate')fs.truncateSync(path,0);
     if(mutation==='replace'){fs.renameSync(path,path+'.old');fs.writeFileSync(path,raw);}
     if(mutation==='alias')fs.linkSync(path,path+'.alias');
    }return result;
   };
   assert.throws(()=>readRetainedFile(path,{maxBytes:32}),/grew|changed|independent regular/);
  }finally{fs.readSync=original;}
  assert(injected);assert(totalRequested<=33,'reader must not request the grown extent');
 }
});
