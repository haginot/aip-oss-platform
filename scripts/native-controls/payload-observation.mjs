// Owner-side observations of the complete output domain. This is not a
// quiescence certificate: no source byte, reservation or mount is retired.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
const hash=b=>createHash('sha256').update(b).digest('hex');
export const payloadObservationLimits=Object.freeze({bytes:128*1024**2,entries:16384,manifest:4*1024**2});
const identity=s=>({device:s.dev,inode:s.ino,mode:s.mode,bytes:s.size,allocatedBytes:s.blocks*512,mtime:s.mtimeMs,ctime:s.ctimeMs});
export function observePayload(domain){
 const root=domain.path,initial=fs.lstatSync(root);
 assert(initial.isDirectory()&&!initial.isSymbolicLink()&&fs.realpathSync(root)===root,'payload root alias');
 assert.equal(initial.dev,domain.device,'payload device changed');assert.equal(initial.ino,domain.inode,'payload root changed');
 const entries=[];let bytes=0,allocatedBytes=0,manifestBytes=0;
 function walk(relative){
  assert(entries.length<payloadObservationLimits.entries,'payload entry bound');
  const path=relative?join(root,relative):root,s=fs.lstatSync(path);
  assert.equal(s.dev,domain.device,'nested payload device');
  assert(s.isDirectory()||s.isFile(),'unknown payload file type');
  assert(s.isDirectory()||s.nlink===1,'payload hardlink');
  assert.equal(fs.realpathSync(path),path,'payload alias');
  const row={path:relative,type:s.isDirectory()?'directory':'file',...identity(s)};
  allocatedBytes+=row.allocatedBytes;
  assert(allocatedBytes<=domain.bytes,'payload allocated bound');
  entries.push(row);
  if(s.isDirectory()){
   const names=fs.readdirSync(path).sort();
   for(const name of names)walk(relative?relative+'/'+name:name);
   assert.deepEqual(fs.readdirSync(path).sort(),names,'payload directory changed');
  }else{
   bytes+=s.size;assert(bytes<=payloadObservationLimits.bytes,'payload logical bound');
   const fd=fs.openSync(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
   try{
    assert.deepEqual(identity(fs.fstatSync(fd)),identity(s),'payload opened identity changed');
    const h=createHash('sha256'),buffer=Buffer.alloc(Math.min(s.size+1,1024**2));let offset=0;
    while(offset<s.size){const n=fs.readSync(fd,buffer,0,Math.min(buffer.length,s.size-offset),offset);assert(n>0,'payload truncated');h.update(buffer.subarray(0,n));offset+=n;}
    assert.equal(fs.readSync(fd,buffer,0,1,offset),0,'payload grew');
    assert.deepEqual(identity(fs.fstatSync(fd)),identity(s),'payload changed during read');row.sha256=h.digest('hex');
   }finally{fs.closeSync(fd);}
  }
  assert.deepEqual(identity(fs.lstatSync(path)),identity(s),'payload changed during observation');
  manifestBytes+=Buffer.byteLength(JSON.stringify(row))+1;assert(manifestBytes<=payloadObservationLimits.manifest,'payload manifest bound');
 }
 walk('');
 // Detect changes to earlier files while later files were read. A successful
 // sample still grants no permission to delete files or reuse their capacity.
 for(const row of entries){const actual=fs.lstatSync(row.path?join(root,row.path):root);assert.deepEqual(identity(actual),Object.fromEntries(Object.keys(identity(actual)).map(k=>[k,row[k]])),'payload changed after read');}
 return {entries,bytes,allocatedBytes};
}
export function createPayloadObserver({domain,directory,executionId,context,read,reserve,publish,archive}){
 assert.match(executionId,/^[a-zA-Z0-9_-]+$/);let active;
 const path=(iteration,kind)=>join(directory,`payload-${executionId}-${iteration}-${kind}.json`);
 const record=(iteration,kind)=>{
  const file=path(iteration,kind),grant=read().claims.find(c=>c.object?.path===file);
  if(!grant)return undefined;
  const state=read().claims.find(c=>c.kind==='object-state'&&c.grantId===grant.id&&c.state==='SEALED');
  assert(state,'payload observation publication incomplete');
  assert.equal(fs.realpathSync(file),file,'payload observation alias');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
   const s=fs.fstatSync(fd);assert(s.isFile()&&s.nlink===1,'payload observation type');
   assert(s.size<=payloadObservationLimits.manifest+8192,'payload observation bound');assert.equal(s.size,grant.object.contentBytes);
   assert.equal(s.dev,state.receipt.device);assert.equal(s.ino,state.receipt.inode);assert.equal(s.blocks*512,state.receipt.allocatedBytes);
   const raw=Buffer.alloc(s.size);let offset=0;
   while(offset<raw.length){const n=fs.readSync(fd,raw,offset,raw.length-offset,offset);assert(n>0,'payload observation truncated');offset+=n;}
   assert.deepEqual(identity(fs.fstatSync(fd)),identity(s),'payload observation changed');
   assert.deepEqual(identity(fs.lstatSync(file)),identity(s),'payload observation replaced');
   assert.equal(hash(raw),grant.object.contentSha256);return JSON.parse(raw);
  }finally{fs.closeSync(fd);}
 };
 const emit=(iteration,kind,value)=>publish(path(iteration,kind),Buffer.from(JSON.stringify(value)+'\n'));
 return {
  begin(command){
   assert(!active,'payload observer already running');
   const {iteration}=context(),commandSha256=hash(command);
   for(const c of read().claims.filter(c=>c.kind==='bytes'&&c.class==='payload')){
    const terminal=record(c.iteration,'after');assert(terminal?.complete,'prior payload observation unresolved');
    if(archive){assert(terminal.archive,'prior payload archive missing');archive.verify(terminal.archive,terminal.observation);}
   }
   const before=observePayload(domain),prior=record(iteration,'before');
   if(prior){
    assert.equal(prior.commandSha256,commandSha256,'payload replay command changed');
    const terminal=record(iteration,'after');
    assert(terminal.result.exitCode===0&&!terminal.result.timedOut,'failed payload cannot replay');
    assert.deepEqual(before,terminal.observation,'payload changed before replay');
    active={iteration,commandSha256,before,replay:true};return {replayed:true};
   }
   const acquired=reserve({id:'payload:'+iteration,kind:'bytes',class:'payload',iteration,bytes:domain.bytes,objects:3});
   assert(!acquired.replayed,'payload competing producer');
   emit(iteration,'before',{purpose:'PAYLOAD_OBSERVATION_NOT_RETIREMENT',iteration,commandSha256,observation:before});
   active={iteration,commandSha256,before,replay:false};
   return {replayed:false};
  },
  finish(result,captureError){
   assert(active,'payload observer not running');const current=active;
   try{
    assert.equal(context().iteration,current.iteration,'payload occurrence changed');
    if(captureError)throw captureError;
    const observation=observePayload(domain);
    if(current.replay){assert.deepEqual(observation,current.before,'readonly payload replay wrote output');return;}
    const saved=archive?.capture(observation);
    emit(current.iteration,'after',{purpose:'PAYLOAD_OBSERVATION_NOT_RETIREMENT',iteration:current.iteration,
     commandSha256:current.commandSha256,complete:true,result,observation,...(saved?{archive:saved}:{}),retirementAllowed:false});
   }catch(error){
    const failure=captureError??error;
    // Publication can fail too. Keep the first failure and the charged,
    // unresolved before record; never turn terminal cleanup into success.
    try{
     if(!current.replay)emit(current.iteration,'after',{purpose:'PAYLOAD_OBSERVATION_NOT_RETIREMENT',iteration:current.iteration,
      commandSha256:current.commandSha256,complete:false,result,errorSha256:hash(String(failure)),retirementAllowed:false});
    }catch{}
    throw failure;
   }finally{if(active===current)active=undefined;}
  }
 };
}
