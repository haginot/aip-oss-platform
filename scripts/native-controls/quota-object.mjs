// Immutable owner records. Reservations and transitions use the same external
// freshness head. No transition refunds bytes; interrupted records stay fenced.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {dirname,join} from 'node:path';
import {createHash} from 'node:crypto';
const hash=b=>createHash('sha256').update(b).digest('hex');
const sync=p=>{const fd=fs.openSync(p,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}};
export function assertSealedQuotaObjects(journal){
 for(const grant of journal.claims.filter(c=>c.object)){
  const state=journal.claims.filter(c=>c.kind==='object-state'&&c.grantId===grant.id).at(-1);
  assert.equal(state?.state,'SEALED','unresolved quota object');
  const identity=inspect(grant.object.path,grant.object);
  assert.deepEqual(state.receipt,{object:grant.object,...identity},'quota object identity changed');
 }
}
function inspect(path,expected,capture){
 const s=fs.lstatSync(path);
 assert(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1,'quota object type');
 assert.equal(fs.realpathSync(path),path,'quota object alias');
 const fd=fs.openSync(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  const opened=fs.fstatSync(fd);assert.equal(opened.dev,s.dev);assert.equal(opened.ino,s.ino);
  assert.equal(opened.size,expected.contentBytes,'quota object length');
  const raw=Buffer.alloc(expected.contentBytes);let offset=0;
  while(offset<raw.length){const n=fs.readSync(fd,raw,offset,raw.length-offset,offset);assert(n>0,'quota object truncated');offset+=n;}
  assert.equal(fs.readSync(fd,Buffer.alloc(1),0,1,offset),0,'quota object grew');
  assert.equal(hash(raw),expected.contentSha256,'quota object readback');
  const after=fs.fstatSync(fd);assert.equal(after.size,s.size);assert.equal(after.mtimeMs,s.mtimeMs);assert.equal(after.ctimeMs,s.ctimeMs);
  const named=fs.lstatSync(path);assert.equal(named.dev,s.dev);assert.equal(named.ino,s.ino);assert.equal(named.nlink,1);assert.equal(named.ctimeMs,s.ctimeMs);
  capture?.(raw);
  return {device:s.dev,inode:s.ino,allocatedBytes:s.blocks*512};
 }finally{fs.closeSync(fd);}
}
export function createQuotaObjectStore({read,reserve,authorize}){
 return {
  read(path,expected){
   const context=authorize(path),journal=read(),grant=journal.claims.find(c=>c.object?.path===path);
   assert(grant,'quota object reservation missing');assert.equal(grant.class,context.class,'quota object class changed');
   assert.equal(grant.kind,context.parentId?'object-allocation':'bytes','quota object allocation changed');
   assert.equal(grant.object.contentBytes,expected.bytes);assert.equal(grant.object.contentSha256,expected.sha256);
   const state=journal.claims.filter(c=>c.kind==='object-state'&&c.grantId===grant.id).at(-1);
   assert.equal(state?.state,'SEALED','quota object incomplete or failed');let raw;
   const identity=inspect(path,grant.object,b=>raw=b);
   assert.deepEqual(state.receipt,{object:grant.object,...identity},'quota object identity changed');return raw;
  },
  publish(path,raw){
  assert(Buffer.isBuffer(raw),'quota object bytes');
  const context=authorize(path,raw); // canonical owned mount and real occurrence
  assert.equal(fs.realpathSync(dirname(path)),dirname(path),'quota object parent alias');
  const object={path,pathSha256:hash(path),contentSha256:hash(raw),contentBytes:raw.length};
  const id='object:'+object.pathSha256;
  // Charge payload block rounding plus transition/inode/framing allowance.
  const grant={...context,id,kind:context.parentId?'object-allocation':'bytes',bytes:Math.ceil(raw.length/4096)*4096+65536,objects:12,object};
  const prior=read().claims.find(c=>c.id===id);
  if(prior){
   assert.deepEqual(prior,grant,'quota object request changed');
   const state=read().claims.filter(c=>c.kind==='object-state'&&c.grantId===id).at(-1);
   assert.equal(state?.state,'SEALED','quota object incomplete or failed');
   const identity=inspect(path,object);
   assert.deepEqual(state.receipt,{object,...identity},'quota object identity changed');
   return {replayed:true,receipt:state.receipt};
  }
  assert(!fs.existsSync(path),'unclaimed quota object already exists');
  const acquired=reserve(grant);assert(!acquired.replayed,'quota object competing producer');
  const transition=(state,extra={})=>reserve({id:id+':'+state,kind:'object-state',grantId:id,iteration:grant.iteration,objects:0,state,...extra});
  transition('WRITING');
  const temp=join(dirname(path),'.'+object.pathSha256+'.quota-writing');
  try{
   const fd=fs.openSync(temp,'wx',0o400);
   try{fs.writeFileSync(fd,raw);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
   const identity=inspect(temp,object);assert(identity.allocatedBytes<=grant.bytes,'quota object allocation exceeds reservation');
   fs.linkSync(temp,path);sync(dirname(path));fs.unlinkSync(temp);sync(dirname(path));
   const receipt={object,...inspect(path,object)};
   transition('SEALED',{receipt});
   return {replayed:false,receipt};
  }catch(error){
   // Preserve temporary/public bytes. No cleanup or successful reuse can be
   // inferred from an exception, a dead PID, or a missing terminal transition.
   try{transition('FAILED',{errorSha256:hash(String(error?.message??error))});}catch{}
   throw error;
  }
 }};
}
