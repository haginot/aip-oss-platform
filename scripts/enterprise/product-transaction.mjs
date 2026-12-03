import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {dirname,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {hash,confined} from './evidence.mjs';
import {bootstrapExecutables,verifyPinnedExecutables} from './bootstrap-executables.mjs';
import {readSourceStorage} from '../native-controls/source-storage.mjs';
export const encode=value=>Buffer.from(JSON.stringify(value,null,2)+'\n');
export function present(path){try{fs.lstatSync(path);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}}
function sync(path){const fd=fs.openSync(path,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
export function publishExclusive(root,path,raw){
 const absolute=confined(root,path);assert(!present(absolute),'foreign existing publication '+path);
 fs.mkdirSync(dirname(absolute),{recursive:true});
 const temp=absolute+'.'+randomUUID()+'.tmp',fd=fs.openSync(temp,'wx',0o600);
 try{fs.writeFileSync(fd,raw);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 // link is the one no-clobber commit point, including against concurrent writers.
 fs.linkSync(temp,absolute);sync(dirname(absolute));fs.unlinkSync(temp);sync(dirname(absolute));
 assert.deepEqual(fs.readFileSync(absolute),raw,'publication readback');
}
export async function productTransaction(root,binding,operation){
 // Fresh regular callers bind this manifest in the reviewed release; isolated
 // store tests still capture and recheck their own actual executable closure.
 const manifestPath=join(root,'evidence/fresh-release/source.json');
 const executables=present(manifestPath)?JSON.parse(readSourceStorage(manifestPath)).bootstrapExecutables:bootstrapExecutables();
 verifyPinnedExecutables(executables);
 const child=spawn(executables.python.target,['-I','-S',join(import.meta.dirname,'product-lock.py'),root],{stdio:['pipe','pipe','pipe'],env:{PATH:executables.searchPath,LC_ALL:'C',TZ:'UTC'}});
 let error='';child.stderr.on('data',b=>{error+=b;});
 child.stdin.on('error',()=>{});
 const lines=createInterface({input:child.stdout});
 const closed=once(child,'close');child.stdin.write(JSON.stringify(binding)+'\n');
 const admitted=await Promise.race([once(lines,'line').then(([line])=>JSON.parse(line)),closed.then(()=>{throw Error('product lock refused: '+error);})]);
 assert(admitted.locked);let success=false;
 let pendingReject;
 // One close observer for the lease lifetime. A heartbeat must not accumulate
 // unresolved closed.then callbacks for every check in an hour-long suite.
 closed.then(()=>pendingReject?.(Error('product writer helper lost: '+error)));
 async function request(operation,path,raw,before,objectCodec){
  assert(child.exitCode===null&&child.signalCode===null,'product writer helper lost');
  assert(!pendingReject,'concurrent product writer request');
  const id=randomUUID();
  let onLine;
  try{
   const response=await new Promise((resolve,reject)=>{
    pendingReject=reject;
    onLine=line=>{try{resolve(JSON.parse(line));}catch(e){reject(e);}};
    lines.once('line',onLine);
    child.stdin.write(JSON.stringify({id,operation,...(operation==='check'?{}:{path,raw:Buffer.from(raw).toString('base64')}),
     ...(operation==='replace'?{before:before===null?null:Buffer.from(before).toString('base64')}:{}),
     ...(objectCodec?{objectCodec}:{})})+'\n',e=>{if(e)reject(e);});
   });
   assert.equal(response.id,id);assert(response.ok,response.error);
  }finally{pendingReject=undefined;if(onLine)lines.off('line',onLine);}
 }
 const lease={identity:admitted.identity,writerPid:child.pid,
  check:()=>request('check'),
  publish:(path,raw)=>request('publish',path,raw),
  replace:(path,before,raw)=>request('replace',path,raw,before),
  replaceCompressed:(path,before,raw)=>request('replace',path,raw,before,'gzip')};
 try{const result=await operation(lease);success=true;return result;}
 finally{
  // Failure/EOF retains the owner fence. Recovery requires positive PID AND
  // process-group death and identical binding under the kernel lock.
  child.stdin.end(success?'release\n':'retain\n');
  const [code]=await closed;assert.equal(code,0,'product lock helper: '+error);
 }
}
export function readCommit(root,path){
 const raw=fs.readFileSync(confined(root,path)),commit=JSON.parse(raw);
 assert.equal(commit.schemaVersion,1);assert.equal(commit.kind,'fresh-initialization');
 assert.match(commit.attemptId,/^[a-f0-9]{64}$/,'initialization attempt identity');
 assert.deepEqual(commit.components.map(e=>e.role).sort(),['authority','index','progress','selection'],'exact initialization component roles required');
 for(const e of commit.components){
  assert.equal(e.path,`evidence/enterprise/fresh-attempts/${commit.attemptId}/${e.role}.json`,'component location');
  const path=confined(root,e.path),st=fs.lstatSync(path);assert(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1,'component must be an independent regular file');
  const b=fs.readFileSync(path);assert.equal(hash(b),e.sha256,'committed component changed');assert.equal(b.length,e.bytes);
 }
 return {commit,sha256:hash(raw)};
}
