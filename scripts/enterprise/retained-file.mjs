import assert from 'node:assert/strict';
import fs from 'node:fs';
// Read only the admitted extent of one independent regular object. Reading a
// path with readFileSync after stat would allow concurrent growth to allocate
// beyond that extent. Callers still authenticate these bytes by their hashes.
export function readRetainedFile(path,{maxBytes,bytes=maxBytes,label='retained object',exact=true}){
 assert(Number.isSafeInteger(maxBytes)&&maxBytes>=0,'invalid retained read bound');
 assert(Number.isSafeInteger(bytes)&&bytes>=0&&bytes<=maxBytes,'invalid retained read length');
 const fd=fs.openSync(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{
  const before=fs.fstatSync(fd);
  assert(before.isFile()&&before.nlink===1,label+' requires an independent regular file');
  assert(before.size<=maxBytes,label+' exceeds reservation');
  if(exact)assert.equal(before.size,bytes,label+' length changed');
  const raw=Buffer.alloc(before.size);let offset=0;
  while(offset<raw.length){const n=fs.readSync(fd,raw,offset,raw.length-offset,offset);assert(n>0,label+' truncated during read');offset+=n;}
  assert.equal(fs.readSync(fd,Buffer.alloc(1),0,1,offset),0,label+' grew during read');
  const after=fs.fstatSync(fd),named=fs.lstatSync(path);
  for(const st of [after,named]){
   assert(st.isFile()&&st.nlink===1,label+' requires an independent regular file');
   for(const key of ['dev','ino','size','mtimeMs','ctimeMs'])assert.equal(st[key],before[key],label+' changed during read');
  }
  return raw;
 }finally{fs.closeSync(fd);}
}
