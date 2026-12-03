import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomBytes,createHash} from 'node:crypto';
import {quotaCommand,inspectHardDomain,assertPrivateStdio} from '../../scripts/native-controls/hard-quota.mjs';
import {startQuotaStorage,publishQuotaFailure} from '../../scripts/native-controls/quota-start.mjs';
import {createGateOutput} from '../../scripts/native-controls/gate-output.mjs';
import {withVolume} from './volume.mjs';
// No environmental skip conversion for this new control: attachment failure is
// a failed qualification. Run this exact test on an admitted normal-host image.
test('hard quota covers detached direct writers, small files, sparse and incompressible data', {timeout:120000}, async()=>{
 await withVolume(async volume=>{
  const root=volume.mount,stat=fs.statSync(root),domain={path:root,device:stat.dev,inode:stat.ino,bytes:64*1024**2};
  const actual=inspectHardDomain(domain);assert(actual.capacity<=domain.bytes);
  const outside=join(volume.base,'outside'),diagnosis=join(volume.base,'quota-diagnosis.json');fs.writeFileSync(outside,'protected');
  fs.symlinkSync(outside,join(root,'escape'));
  const writer=`const fs=require('node:fs'),crypto=require('node:crypto');
   let bytes=0,code;const root=${JSON.stringify(root)},outside=${JSON.stringify(outside)};
   const denied=[];for(const p of [outside,root+'/escape'])try{fs.writeFileSync(p,'bad');throw Error('escaped quota');}catch(e){if(!['EPERM','EACCES'].includes(e.code))throw e;denied.push(e.code);}
   for(let n=0;n<256;n++){fs.mkdirSync(root+'/d'+n);fs.writeFileSync(root+'/d'+n+'/small',crypto.randomBytes(257));}
   const sparse=fs.openSync(root+'/sparse','wx');fs.ftruncateSync(sparse,1024**3);fs.closeSync(sparse);
   const sparseStat=fs.statSync(root+'/sparse');
   fs.writeFileSync(root+'/source','hardlink');fs.linkSync(root+'/source',root+'/alias');fs.renameSync(root+'/alias',root+'/renamed');
   const fd=fs.openSync(root+'/incompressible','wx');
   try{for(;;){const b=crypto.randomBytes(256*1024);bytes+=fs.writeSync(fd,b);}}catch(e){code=e.code;}finally{fs.closeSync(fd);}
   // The separate bounded diagnostic writer receives the result over a pipe.
   // Do not rely on reopening/truncating a file after genuine ENOSPC.
   process.stdout.write(JSON.stringify({pid:process.pid,bytes,code,denied,smallFiles:256,sparseLogical:sparseStat.size,sparseAllocated:sparseStat.blocks*512}));`;
  const parent=`const {spawn}=require('node:child_process');const c=spawn(process.execPath,['-e',${JSON.stringify(writer)}],{detached:true,stdio:['ignore','inherit','inherit']});c.unref();`;
  const wrapped=quotaCommand([domain],process.execPath,['-e',parent]);
  const child=spawn(wrapped.command,wrapped.args,{env:{PATH:process.env.PATH},stdio:['ignore','pipe','pipe']});
  let stderr='',stdout='';child.stderr.on('data',b=>{stderr+=b;});child.stdout.on('data',b=>{stdout+=b;assert(Buffer.byteLength(stdout)<=4096,'bounded diagnosis pipe');});
  const [exit]=await once(child,'close');assert.equal(exit,0,stderr);assert.equal(stderr,'');
  const result=JSON.parse(stdout);assert.equal(result.code,'ENOSPC');
  assert.equal(fs.statSync(join(root,'incompressible')).size,result.bytes,'actual accepted writes must match the retained file');
  assert(result.bytes>16*1024**2,'retain strict >16 MiB actual filler assertion');assert.equal(fs.readFileSync(outside,'utf8'),'protected');
  assert.equal(result.smallFiles,256);assert(result.sparseAllocated<result.sparseLogical);
  // An escaped group still hits the kernel quota. Its exact process must have
  // stopped before withVolume is allowed to detach or remove this fixture.
  for(let n=0;n<100;n++){
   try{process.kill(result.pid,0);}catch(e){if(e.code==='ESRCH')break;throw e;}
   await new Promise(r=>setTimeout(r,10));
  }
  assert.throws(()=>process.kill(result.pid,0),e=>e.code==='ESRCH');
  fs.writeFileSync(diagnosis,JSON.stringify({purpose:'ACTUAL_KERNEL_QUOTA_PROBE',domain:actual,result,exit})+'\n',{flag:'wx'});
  assert.deepEqual(JSON.parse(fs.readFileSync(diagnosis)).result,result);
 });
});
test('quota rejects inherited writable descriptors and a false mount before execution',()=>{
 for(const stdio of ['inherit',[0,1,2],['pipe','pipe',12]])assert.throws(()=>assertPrivateStdio({stdio}),/inherit writable/);
 assertPrivateStdio({stdio:['pipe','pipe','pipe']});
 const path=fs.realpathSync(import.meta.dirname),s=fs.statSync(path);
 assert.throws(()=>inspectHardDomain({path,device:s.dev,inode:s.ino,bytes:1024**3}),/not a mount/);
});
test('readonly gate replay validates current bytes and denies writes by detached descendants', {timeout:120000},async()=>{
 await withVolume(async volume=>{
  const root=volume.mount,s=fs.statSync(root),domain={path:root,device:s.dev,inode:s.ino,bytes:64*1024**2};
  // APFS may create .fseventsd asynchronously at its mount root. Compare all
  // entries in the fixture's own directory, without ignoring any filename.
  const evidence=join(root,'evidence');fs.mkdirSync(evidence);
  const proof=join(evidence,'proof'),outside=join(volume.base,'outside'),alias=join(evidence,'alias');
  fs.writeFileSync(outside,'protected');fs.symlinkSync(outside,alias);
  const run=async(command,args)=>{
   const child=spawn(command,args,{env:{PATH:process.env.PATH},stdio:['ignore','pipe','pipe']});
   let stdout='',stderr='';child.stdout.on('data',b=>{stdout+=b;assert(Buffer.byteLength(stdout)<=8192);});
   child.stderr.on('data',b=>{stderr+=b;assert(Buffer.byteLength(stderr)<=8192);});
   const [exit,signal]=await once(child,'close');return {exit,signal,stdout,stderr};
  };
  const produce=quotaCommand([domain],process.execPath,['-e',`require('node:fs').writeFileSync(${JSON.stringify(proof)},'original')`]);
  assert.equal((await run(produce.command,produce.args)).exit,0,'first producer must write inside its quota');
  const validate=`const fs=require('node:fs');const p=${JSON.stringify(proof)},out=${JSON.stringify(outside)},alias=${JSON.stringify(alias)};
   if(fs.readFileSync(p,'utf8')!=='original')process.exit(3);
   const attempts=[()=>fs.appendFileSync(p,'bad'),()=>fs.truncateSync(p,0),()=>fs.chmodSync(p,0o400),
    ()=>fs.renameSync(p,p+'.renamed'),()=>fs.unlinkSync(p),()=>fs.mkdirSync(p+'.dir'),
    ()=>fs.writeFileSync(out,'bad'),()=>fs.writeFileSync(alias,'bad'),()=>fs.writeFileSync(p+'.new','bad')];
   const denied=[];for(const attempt of attempts){try{attempt();throw Error('readonly replay wrote');}catch(e){if(!['EPERM','EACCES'].includes(e.code))throw e;denied.push(e.code);}}
   process.stdout.write(JSON.stringify({pid:process.pid,read:fs.readFileSync(p,'utf8'),denied}));`;
  // The validator itself is a detached grandchild. Inheritance of the write
  // denial must survive leaving the initial sandbox-exec process group.
  const parent=`const c=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(validate)}],{detached:true,stdio:['ignore','inherit','inherit']});c.unref();`;
  const readonly=quotaCommand([domain],process.execPath,['-e',parent],{readonly:true});
  const replay=await run(readonly.command,readonly.args);assert.equal(replay.exit,0,replay.stderr);assert.equal(replay.stderr,'');
  const result=JSON.parse(replay.stdout);assert.equal(result.read,'original');assert.equal(result.denied.length,9);
  for(let n=0;n<100;n++){
   try{process.kill(result.pid,0);}catch(e){if(e.code==='ESRCH')break;throw e;}
   await new Promise(r=>setTimeout(r,10));
  }
  assert.throws(()=>process.kill(result.pid,0),e=>e.code==='ESRCH');
  fs.writeFileSync(join(volume.base,'readonly-replay-child.json'),JSON.stringify({result,processAbsent:true})+'\n',{flag:'wx'});
  assert.equal(fs.readFileSync(proof,'utf8'),'original');assert.equal(fs.readFileSync(outside,'utf8'),'protected');
  assert.deepEqual(fs.readdirSync(evidence).sort(),['alias','proof']);
  fs.writeFileSync(proof,'changed');
  const changed=quotaCommand([domain],process.execPath,['-e',validate],{readonly:true});
  const rejected=await run(changed.command,changed.args);assert.equal(rejected.exit,3,'replay must actually validate current input');
  assert.equal(fs.readFileSync(proof,'utf8'),'changed');
  fs.writeFileSync(join(volume.base,'readonly-replay-diagnosis.json'),JSON.stringify({purpose:'READONLY_GATE_SANDBOX_COMPONENT_NOT_APPROVAL',
   result,changedInputExit:rejected.exit,firstProducerWrote:true})+'\n',{flag:'wx'});
 });
});
test('reserved diagnostic extent preserves the actual failure after APFS ENOSPC', {timeout:120000},async()=>{
 await withVolume(async volume=>{
  const binding={executionId:'native-diagnostic-test'},claims=[];
  const domains=Object.fromEntries(['source','provider','metadata','diagnostic'].map(role=>[role,{path:volume.mount,bytes:64*1024**2}]));
  // The callback records protocol grants for this storage component test. It
  // does not claim to provision a production six-domain quota profile.
  const reservation=startQuotaStorage({domains,binding,reserve:c=>claims.push(c)});
  const fd=fs.openSync(join(volume.mount,'incompressible'),'wx');let bytes=0,error;
  try{for(;;)bytes+=fs.writeSync(fd,randomBytes(256*1024));}catch(e){error=e;}finally{fs.closeSync(fd);}
  assert.equal(error.code,'ENOSPC');assert(bytes>16*1024**2,'retain strict >16 MiB actual filler assertion');
  const report=publishQuotaFailure(reservation,binding,error),raw=fs.readFileSync(report);
  const value=JSON.parse(raw);assert.equal(value.purpose,'QUOTA_EXECUTION_FAILURE');assert.match(value.message,/ENOSPC/);
  assert.equal(fs.statSync(report).ino,reservation.ino);assert(!fs.existsSync(reservation.path));assert.equal(claims.length,4);
  fs.writeFileSync(join(volume.base,'quota-failure-diagnosis.json'),JSON.stringify({purpose:'ACTUAL_APFS_FAILURE_RESERVE_COMPONENT_NOT_APPROVAL',
   bytes,claims,report:value,reportSha256:createHash('sha256').update(raw).digest('hex'),reserveInode:reservation.ino})+'\n',{flag:'wx'});
 });
});
test('raw gate output hits real APFS ENOSPC and cannot seal as successful evidence', {timeout:120000},async()=>{
 await withVolume(async volume=>{
  const stat=fs.statSync(volume.mount),domain={path:volume.mount,device:stat.dev,inode:stat.ino,bytes:64*1024**2};
  inspectHardDomain(domain);
  const capture=createGateOutput(domain,'native-stdio',1);
  const wrapped=quotaCommand([domain],process.execPath,['-e',"const c=require('node:crypto');function write(){while(process.stdout.write(c.randomBytes(256*1024))){}process.stdout.once('drain',write);}write();"]);
  const child=spawn(wrapped.command,wrapped.args,{detached:true,env:{PATH:process.env.PATH},stdio:['ignore','pipe','pipe']});
  let failure,sealed=false;const stop=()=>{try{process.kill(-child.pid,'SIGKILL');}catch(e){if(e.code!=='ESRCH')throw e;}};
  const refuse=e=>{failure??=e;stop();};
  capture.pipe(child.stdout,'stdout',refuse).resume();capture.pipe(child.stderr,'stderr',refuse).resume();
  try{
   await once(child,'close');assert.equal(failure?.code,'ENOSPC','real filesystem refusal required');
   sealed=true;assert.throws(()=>capture.seal(),e=>e.code==='ENOSPC');
   const path=join(volume.mount,'engine-output-native-stdio-1-stdout.bin'),bytes=fs.statSync(path).size;
   assert(bytes>16*1024**2,'retain strict >16 MiB actual output assertion');
   fs.writeFileSync(join(volume.base,'gate-output-diagnosis.json'),JSON.stringify({purpose:'ACTUAL_APFS_STDIO_COMPONENT_NOT_APPROVAL',
    domain,bytes,error:failure.code,sealed:false,pid:child.pid})+'\n',{flag:'wx'});
  }finally{
   stop();
   for(let n=0;n<100;n++){
    let alive=false;for(const pid of [child.pid,-child.pid])try{process.kill(pid,0);alive=true;}catch(e){if(e.code!=='ESRCH')throw e;}
    if(!alive)break;await new Promise(r=>setTimeout(r,10));
   }
   for(const pid of [child.pid,-child.pid])assert.throws(()=>process.kill(pid,0),e=>e.code==='ESRCH');
   if(!sealed)try{capture.seal();}catch{}
  }
 });
});
