import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {test} from 'node:test';
import {createGateOutput} from '../../scripts/native-controls/gate-output.mjs';

function fixture(t){
 const path=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'gate-descriptors-'))),s=fs.statSync(path);
 const open=fs.openSync,close=fs.closeSync,opened=[],live=new Set(),attempts=[];
 t.mock.method(fs,'openSync',(...args)=>{
  const fd=open(...args);opened.push(fd);live.add(fd);return fd;
 });
 const faults={};
 t.mock.method(fs,'closeSync',fd=>{attempts.push(fd);close(fd);live.delete(fd);faults.close?.(fd);});
 t.after(()=>{for(const fd of live)close(fd);fs.rmSync(path,{recursive:true,force:true});});
 return {domain:{path,device:s.dev,inode:s.ino,bytes:128*1024**2},opened,live,attempts,faults};
}

for(const nth of [1,2])for(const rollbackError of [false,true]){
 test(`post-open fstat ${nth}, rollback error ${rollbackError}: every acquired descriptor closes and startup error survives`,t=>{
  const f=fixture(t),primary=Error('post-open initialization failed'),secondary=Error('rollback close failed');
  const fstat=fs.fstatSync;
  t.mock.method(fs,'fstatSync',(...args)=>{if(f.opened.length===nth)throw primary;return fstat(...args);});
  if(rollbackError)f.faults.close=fd=>{
   if(fd===f.opened[0])throw secondary;
  };
  let caught;try{createGateOutput(f.domain,'test',1);}catch(error){caught=error;}
  assert.equal(f.opened.length,nth);
  assert.deepEqual(f.attempts,f.opened,'rollback attempts every acquired descriptor');
  assert.equal(f.live.size,0);
  assert.equal(caught,primary,'rollback must not replace the startup error');
  for(const fd of f.opened)assert.throws(()=>fstat(fd),{code:'EBADF'});
 });
}

for(const primaryFault of ['none','write','readback']){
 test(`seal first close failure with ${primaryFault}: remaining descriptors close and first error stays sticky`,t=>{
  const f=fixture(t),capture=createGateOutput(f.domain,'test',1),writers=[...f.opened];
  const primary=Error('primary '+primaryFault),secondary=Error('first close failed');
  capture.write('stdout',Buffer.from('retained'));
  if(primaryFault==='write'){
   t.mock.method(fs,'writeSync',()=>{throw primary;});
   assert.throws(()=>capture.write('stdout',Buffer.from('refused')),e=>e===primary);
  }
  let sealing=true;
  if(primaryFault==='readback'){
   const read=fs.readSync;
   t.mock.method(fs,'readSync',(...args)=>{if(sealing)throw primary;return read(...args);});
  }
  let refused=false;
  f.faults.close=fd=>{
   if(!refused&&(primaryFault==='readback'||fd===writers[0])){refused=true;throw secondary;}
  };
  const expected=primaryFault==='none'?secondary:primary;
  let caught;try{capture.seal();}catch(error){caught=error;}
  sealing=false;
  assert.deepEqual(f.attempts.filter(fd=>writers.includes(fd)),writers,'both writable descriptors are closed');
  assert.equal(f.live.size,0);
  assert.equal(caught,expected);
  const attempts=[...f.attempts];
  assert.throws(()=>capture.write('stderr',Buffer.from('late')),e=>e===expected);
  assert.throws(()=>capture.seal());assert.deepEqual(f.attempts,attempts,'terminal calls never close recycled descriptor numbers');
  assert.equal(fs.readFileSync(join(f.domain.path,'engine-output-test-1-stdout.bin'),'utf8'),'retained');
 });
}

test('successful seal rejects repeated terminal writes without closing descriptors again',t=>{
 const f=fixture(t),capture=createGateOutput(f.domain,'test',1);
 capture.write('stdout',Buffer.from('ok'));assert.equal(capture.seal().stdout.bytes,2);
 const attempts=[...f.attempts];
 assert.throws(()=>capture.seal(),/already sealed/);
 assert.throws(()=>capture.write('stdout',Buffer.from('late')),/closed/);
 assert.deepEqual(f.attempts,attempts);assert.equal(f.live.size,0);
});
