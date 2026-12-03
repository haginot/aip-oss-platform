// Start and failure publication share the diagnostic reservation itself. Freeing
// a file on the metadata mount cannot make space on the diagnostic mount.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,dirname} from 'node:path';
const MiB=1024**2;
const sync=path=>{const fd=fs.openSync(path,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}};
export function startQuotaStorage({domains,binding,reserve}){
 assert.match(binding.executionId,/^[a-zA-Z0-9_-]+$/,'quota execution ID');
 // Persist every grant before allocating. Partial starts remain charged and
 // cannot acquire a new identity just because a later allocation failed.
 for(const role of ['source','provider','metadata','diagnostic'])reserve({
  id:'persistent:'+role,iteration:1,kind:'bytes',class:role,bytes:domains[role].bytes,objects:1});
 const path=join(domains.diagnostic.path,'failure-reserve-'+binding.executionId);
 const fd=fs.openSync(path,'wx',0o600);
 try{fs.writeFileSync(fd,Buffer.alloc(MiB));fs.fsyncSync(fd);
  const st=fs.fstatSync(fd);assert(st.blocks*512>=MiB,'diagnostic reserve must be physically allocated');
  sync(dirname(path));return {path,dev:st.dev,ino:st.ino,bytes:MiB};
 }finally{fs.closeSync(fd);}
}
export function publishQuotaFailure(reservation,binding,error){
 const path=reservation.path,target=join(dirname(path),'failure-'+binding.executionId+'.json');
 const st=fs.lstatSync(path);
 assert(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.dev===reservation.dev&&st.ino===reservation.ino,
  'failure reserve changed');
 const raw=Buffer.from(JSON.stringify({purpose:'QUOTA_EXECUTION_FAILURE',binding,
  message:String(error?.message??error).slice(0,8192)})+'\n');
 assert(raw.length<=reservation.bytes,'failure report exceeds reservation');
 assert(!fs.existsSync(target),'failure report already exists');
 const fd=fs.openSync(path,fs.constants.O_RDWR|fs.constants.O_NOFOLLOW);
 try{
  const opened=fs.fstatSync(fd);assert.equal(opened.dev,st.dev);assert.equal(opened.ino,st.ino);
  // APFS overwrites need copy-on-write space. Release the reserved extent on
  // this same mount before writing the bounded diagnosis, retaining its inode.
  // A crash here leaves a fenced incomplete reserve, never a success receipt.
  fs.ftruncateSync(fd,0);fs.fsyncSync(fd);
  let offset=0;while(offset<raw.length){const n=fs.writeSync(fd,raw,offset,raw.length-offset,offset);assert(n>0);offset+=n;}
  fs.fsyncSync(fd);fs.ftruncateSync(fd,raw.length);fs.fsyncSync(fd);
 }finally{fs.closeSync(fd);}
 assert.deepEqual(fs.readFileSync(path),raw,'failure report readback');
 fs.linkSync(path,target);sync(dirname(path));fs.unlinkSync(path);sync(dirname(path));
 return target;
}
