// Raw command output is evidence, not the runner's bounded display string.
// The owner writes inside the already reserved hard output domain. A failed
// write poisons this capture; it never permits a successful terminal record.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {PassThrough} from 'node:stream';
const digest=()=>createHash('sha256');
export function createGateOutput(domain,executionId,iteration){
 assert.match(executionId,/^[a-zA-Z0-9_-]+$/);
 assert(Number.isSafeInteger(iteration)&&iteration>0&&iteration<=236);
 const streams={};let total=0,failure,closed=false;
 function close(fd){try{fs.closeSync(fd);}catch(error){failure??=error;}}
 function closeStreams(){
  closed=true;
  for(const s of Object.values(streams)){
   const fd=s.fd;delete s.fd;close(fd);
  }
 }
 function root(){
  const s=fs.lstatSync(domain.path);assert(s.isDirectory()&&fs.realpathSync(domain.path)===domain.path,'gate output root alias');
  assert.equal(s.dev,domain.device);assert.equal(s.ino,domain.inode);
 }
 try{
  root();
  for(const name of ['stdout','stderr']){
   const path=join(domain.path,`engine-output-${executionId}-${iteration}-${name}.bin`);
   const fd=fs.openSync(path,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o400);
   const s=streams[name]={fd,path};
   s.identity=fs.fstatSync(fd);s.hash=digest();s.bytes=0;
  }
 }catch(error){failure=error;closeStreams();throw error;}
 function identity(s){
  root();const fd=fs.fstatSync(s.fd),named=fs.lstatSync(s.path);
  for(const actual of [fd,named]){
   assert(actual.isFile()&&actual.nlink===1,'gate output file type');
   assert.equal(actual.dev,s.identity.dev);assert.equal(actual.ino,s.identity.ino,'gate output replaced');
   assert.equal(actual.size,s.bytes,'gate output modified');
  }
 }
 function write(name,raw){
  if(failure)throw failure;
  try{
   assert(!closed,'gate output closed');assert(Buffer.isBuffer(raw),'raw gate output required');
   const s=streams[name];assert(s,'unknown gate stream');identity(s);
   assert(total+raw.length<=Math.min(domain.bytes,128*1024**2),'gate output quota exhausted');
   let offset=0;
   while(offset<raw.length){const n=fs.writeSync(s.fd,raw,offset,raw.length-offset,s.bytes+offset);assert(n>0,'gate output short write');offset+=n;}
   s.bytes+=raw.length;total+=raw.length;s.hash.update(raw);
  }catch(error){failure=error;throw error;}
 }
 return {write,pipe(stream,name,onError){
  if(!stream)return stream;
  const display=new PassThrough();let reported=false;
  stream.on('data',raw=>{try{write(name,raw);}catch(error){if(!reported){reported=true;onError(error);}}});
  stream.pipe(display);return display;
 },seal(){
  assert(!closed,'gate output already sealed');
  try{
   if(failure)throw failure;
   for(const s of Object.values(streams)){
    identity(s);fs.fsyncSync(s.fd);
    const fd=fs.openSync(s.path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    try{
     const opened=fs.fstatSync(fd);assert.equal(opened.ino,s.identity.ino);assert.equal(opened.dev,s.identity.dev);
     const h=digest(),buffer=Buffer.alloc(1024**2);let offset=0;
     while(offset<s.bytes){const n=fs.readSync(fd,buffer,0,Math.min(buffer.length,s.bytes-offset),offset);assert(n>0,'gate output truncated');h.update(buffer.subarray(0,n));offset+=n;}
     assert.equal(fs.readSync(fd,buffer,0,1,offset),0,'gate output grew');
     assert.equal(h.digest('hex'),s.hash.digest('hex'),'gate output content changed');identity(s);
    }catch(error){failure??=error;throw error;}
    finally{close(fd);}
    if(failure)throw failure;
   }
  }catch(error){failure??=error;}
  finally{closeStreams();}
  if(failure)throw failure;
  return Object.fromEntries(Object.entries(streams).map(([name,s])=>[name,{path:s.path,bytes:s.bytes}]));
 }};
}
