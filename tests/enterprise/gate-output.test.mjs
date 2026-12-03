import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
import {createGateOutput} from '../../scripts/native-controls/gate-output.mjs';
function fixture(t,bytes=128*1024**2){
 const path=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'gate-output-')));
 t.after(()=>fs.rmSync(path,{recursive:true,force:true}));const s=fs.statSync(path);
 return {path,domain:{path,device:s.dev,inode:s.ino,bytes},file:name=>join(path,`engine-output-test-1-${name}.bin`)};
}
test('real subprocess output is saved before decoding, beyond the display limit',async t=>{
 const f=fixture(t),capture=createGateOutput(f.domain,'test',1);
 const child=spawn(process.execPath,['-e','process.stdout.write(Buffer.alloc(131073,255));process.stderr.write(Buffer.from([226,130,172,255]));']);
 const failures=[],out=capture.pipe(child.stdout,'stdout',e=>failures.push(e)),err=capture.pipe(child.stderr,'stderr',e=>failures.push(e));
 out.setEncoding('utf8');err.setEncoding('utf8');let display='',errors='';out.on('data',b=>display+=b);err.on('data',b=>errors+=b);
 await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',code=>code===0?resolve():reject(Error(String(code))));});
 assert.deepEqual(failures,[]);const result=capture.seal();assert.equal(result.stdout.bytes,131073);
 assert.deepEqual(fs.readFileSync(f.file('stdout')),Buffer.alloc(131073,255));
 assert.deepEqual(fs.readFileSync(f.file('stderr')),Buffer.from([226,130,172,255]));
 assert.equal(display.length,131073);assert.equal(errors,'€�');
});
test('combined byte limit refuses before the overflowing write and preserves original bytes',t=>{
 const f=fixture(t,8),capture=createGateOutput(f.domain,'test',1);
 capture.write('stdout',Buffer.from('12345'));capture.write('stderr',Buffer.from('678'));
 assert.throws(()=>capture.write('stdout',Buffer.from('9')),/quota exhausted/);
 assert.throws(()=>capture.seal(),/quota exhausted/);
 assert.equal(fs.readFileSync(f.file('stdout'),'utf8'),'12345');assert.equal(fs.readFileSync(f.file('stderr'),'utf8'),'678');
});
test('write error poisons capture and seal closes descriptors while retaining partial output',t=>{
 const f=fixture(t),capture=createGateOutput(f.domain,'test',1);capture.write('stdout',Buffer.from('before'));
 const write=fs.writeSync;fs.writeSync=()=>{throw Object.assign(Error('actual write refused'),{code:'ENOSPC'});};
 try{assert.throws(()=>capture.write('stdout',Buffer.from('after')),/write refused/);}finally{fs.writeSync=write;}
 assert.throws(()=>capture.seal(),/write refused/);assert.equal(fs.readFileSync(f.file('stdout'),'utf8'),'before');
});
test('content changes, hardlinks and inode replacement cannot be sealed as captured output',t=>{
 for(const fault of ['content','hardlink','inode']){
  const f=fixture(t),capture=createGateOutput(f.domain,'test',1);capture.write('stdout',Buffer.from('original'));
  const path=f.file('stdout');
  if(fault==='content'){fs.chmodSync(path,0o600);fs.writeFileSync(path,'modified');}
  if(fault==='hardlink')fs.linkSync(path,path+'.link');
  if(fault==='inode'){fs.renameSync(path,path+'.old');fs.writeFileSync(path,'original');}
  assert.throws(()=>capture.seal());
 }
});
test('existing output is never replaced by a repeated constructor',t=>{
 const f=fixture(t),capture=createGateOutput(f.domain,'test',1);capture.write('stdout',Buffer.from('original'));capture.seal();
 assert.throws(()=>createGateOutput(f.domain,'test',1),/EEXIST/);assert.equal(fs.readFileSync(f.file('stdout'),'utf8'),'original');
});
