import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {runSuiteProcess} from '../../scripts/enterprise/suite-process.mjs';
function fixture(t){const p=fs.mkdtempSync(join(tmpdir(),'suite-process-'));t.after(()=>fs.rmSync(p,{recursive:true,force:true}));return p;}
async function until(check){for(let n=0;n<300;n++){if(check())return;await delay(20);}assert.fail('process cleanup or readiness timed out');}
const absent=group=>{try{process.kill(-group,0);return false;}catch(e){if(e.code==='ESRCH')return true;throw e;}};
test('expensive completed rechecks yield time for child progress before checking again',async t=>{
 const p=fixture(t),heartbeat=join(p,'heartbeat');let completedAt,heartbeatAfterCheck,idleMs;
 const result=await runSuiteProcess({argv:[process.execPath,'-e',
  'const fs=require("node:fs");setInterval(()=>fs.appendFileSync("heartbeat","."),10)'],
  cwd:p,env:process.env,stdout:'pipe',stderr:'pipe',captureLimit:1024,timeoutMs:10000,recheck:async()=>{
   if(completedAt!==undefined){
    idleMs=performance.now()-completedAt;
    assert(fs.statSync(heartbeat).size>heartbeatAfterCheck,'child progressed during cooperative idle');
    throw Error('pacing probe complete');
   }
   if(!fs.existsSync(heartbeat))return;
   // Model a synchronous expensive filesystem check without host/native fixtures.
   Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1200);
   heartbeatAfterCheck=fs.statSync(heartbeat).size;completedAt=performance.now();
  }});
 assert(idleMs>=250,`expected adaptive idle after a 1200ms check, got ${idleMs}ms`);
 assert.equal(result.status,1);assert.match(result.error.message,/pacing probe complete/);
 assert(result.supervision.started);assert(result.supervision.cleanupConfirmed);
});
test('expiration during recheck never sends the guardian start command',async t=>{
 const p=fixture(t);let checks=0;
 const result=await runSuiteProcess({argv:[process.execPath,'-e','require("node:fs").writeFileSync("started","yes")'],
  cwd:p,env:process.env,stdout:'pipe',stderr:'pipe',captureLimit:1024,timeoutMs:250,recheck:async()=>{
   if(++checks===2)await delay(600); // Let readiness arrive while crossing the original deadline.
  }});
 assert.equal(checks,2);assert.equal(result.status,1);assert.match(result.error.message,/suite deadline exceeded/);
 assert.equal(result.supervision.started,false);assert(!fs.existsSync(join(p,'started')));
 assert(result.supervision.cleanupConfirmed);
});
test('running command deadline retains output and confirms owned group cleanup',async t=>{
 const p=fixture(t);
 const result=await runSuiteProcess({argv:[process.execPath,'-e','console.log("before deadline");setInterval(()=>{},1000)'],
  cwd:p,env:process.env,stdout:'pipe',stderr:'pipe',captureLimit:1024,timeoutMs:1200,recheck:async()=>{}});
 assert.equal(result.status,1);assert.match(result.error.message,/suite deadline exceeded/);
 assert.equal(result.stdout,'before deadline\n');assert(result.capture.complete);
 assert(result.supervision.started);assert(result.supervision.cleanupConfirmed);
 assert(absent(result.supervision.pid));
});
test('bounded capture retains real stdout and stderr and refuses overflow',async t=>{
 const p=fixture(t),options={cwd:p,env:process.env,stdout:'pipe',stderr:'pipe',timeoutMs:3000,recheck:async()=>{},captureLimit:1024};
 const passed=await runSuiteProcess({...options,argv:[process.execPath,'-e','process.stdout.write("ok");process.stderr.write("diagnostic")']});
 assert.equal(passed.status,0);assert.equal(passed.stdout,'ok');assert.equal(passed.stderr,'diagnostic');assert(passed.capture.complete);assert(passed.supervision.cleanupConfirmed);
 const binary=await runSuiteProcess({...options,argv:[process.execPath,'-e','process.stdout.write(Buffer.from([255,0,254]))']});
 assert.equal(binary.status,0);assert.deepEqual(Buffer.from(binary.stdoutBase64,'base64'),Buffer.from([255,0,254]));
 const failed=await runSuiteProcess({...options,argv:[process.execPath,'-e','process.stdout.write("x".repeat(8192));setInterval(()=>{},1000)']});
 assert.notEqual(failed.status,0);assert.match(failed.error.message,/capture limit/);assert.equal(failed.stdout.length,1024);assert(!failed.capture.complete);assert(failed.supervision.cleanupConfirmed);
});
test('suite argv remains literal across the supervised shell boundary',async t=>{
 const p=fixture(t),out=fs.openSync(join(p,'out'),'wx'),err=fs.openSync(join(p,'err'),'wx');
 const value="quotes ' \" $HOME $(touch injected) `touch injected2`\nnext";
 let r;try{r=await runSuiteProcess({argv:[process.execPath,'-e','console.log(process.argv[1])',value],cwd:p,env:process.env,stdout:out,stderr:err,timeoutMs:3000,recheck:async()=>{}});}finally{fs.closeSync(out);fs.closeSync(err);}
 assert.equal(r.status,0);assert.equal(r.supervision.cleanupConfirmed,true);assert.equal(fs.readFileSync(join(p,'out'),'utf8'),value+'\n');
 assert(!fs.existsSync(join(p,'injected'))&&!fs.existsSync(join(p,'injected2')));
});
test('bounded file streaming persists exact bytes and enforces one limit across both streams',async t=>{
 for(const overflow of [false,true]){
  const p=fixture(t),out=fs.openSync(join(p,'out'),'wx'),err=fs.openSync(join(p,'err'),'wx');
  let result;
  try{result=await runSuiteProcess({argv:[process.execPath,'-e',overflow?
   'process.stdout.write(Buffer.alloc(768,65));process.stderr.write(Buffer.alloc(768,66));setInterval(()=>{},1000)':
   'process.stdout.write(Buffer.from([0,255,254]));process.stderr.write("diagnostic")'],
   cwd:p,env:process.env,stdout:out,stderr:err,outputLimit:1024,timeoutMs:3000,recheck:async()=>{}});
  }finally{fs.closeSync(out);fs.closeSync(err);}
  const stdout=fs.readFileSync(join(p,'out')),stderr=fs.readFileSync(join(p,'err'));
  assert.deepEqual(result.outputCapture.retainedBytes,{stdout:stdout.length,stderr:stderr.length});
  assert(result.supervision.cleanupConfirmed);
  if(overflow){assert.equal(stdout.length+stderr.length,1024);assert.equal(result.status,1);assert(!result.outputCapture.complete);assert.match(result.error.message,/output limit exceeded/);}
  else{assert.equal(result.status,0);assert(result.outputCapture.complete);assert.deepEqual(stdout,Buffer.from([0,255,254]));assert.equal(stderr.toString(),'diagnostic');}
 }
});
test('bounded file output refuses existing or aliased targets and preserves actual write errors',async t=>{
 const p=fixture(t),out=fs.openSync(join(p,'out'),'wx+'),err=fs.openSync(join(p,'err'),'wx');
 let checked=false;
 const options={argv:[process.execPath,'-e','console.log("actual output")'],cwd:p,env:process.env,stdout:out,stderr:err,outputLimit:1024,timeoutMs:3000,recheck:async()=>{checked=true;}};
 try{
  await assert.rejects(runSuiteProcess({...options,stderr:out}),/must be distinct/);assert(!checked);
  fs.writeSync(out,'prior bytes');await assert.rejects(runSuiteProcess(options),/new independent regular/);assert(!checked);
  assert.equal(fs.readFileSync(join(p,'out'),'utf8'),'prior bytes');
 }finally{fs.closeSync(out);fs.closeSync(err);}
 fs.writeFileSync(join(p,'readonly'),'');const readonly=fs.openSync(join(p,'readonly'),'r'),empty=fs.openSync(join(p,'empty'),'wx');
 try{
  const result=await runSuiteProcess({...options,stdout:readonly,stderr:empty});
  assert.equal(result.status,1);assert.match(result.error.message,/output recording failed/);assert(!result.outputCapture.complete);assert(result.supervision.cleanupConfirmed);
 }finally{fs.closeSync(readonly);fs.closeSync(empty);}
});
for(const mode of ['caller','guardian'])test(`${mode} SIGKILL still terminates the live suite group`,async t=>{
 const p=fixture(t),module=new URL('../../scripts/enterprise/suite-process.mjs',import.meta.url).href;
 const command="import fs from 'node:fs';import {execFileSync} from 'node:child_process';console.log('durable prefix');const group=Number(execFileSync('/bin/ps',['-p',String(process.pid),'-o','pgid='],{encoding:'utf8'}));fs.writeFileSync('ready.json',JSON.stringify({pid:process.pid,group}));setInterval(()=>fs.writeFileSync('heartbeat',String(Date.now())),10);";
 fs.writeFileSync(join(p,'worker.mjs'),`import fs from 'node:fs';import {runSuiteProcess} from ${JSON.stringify(module)};await runSuiteProcess({argv:[process.execPath,'--input-type=module','-e',${JSON.stringify(command)}],cwd:process.cwd(),env:process.env,stdout:fs.openSync('out','wx'),stderr:fs.openSync('err','wx'),outputLimit:4096,timeoutMs:6000,recheck:async()=>{}});`);
 const worker=spawn(process.execPath,['worker.mjs'],{cwd:p,stdio:'ignore'}),closed=once(worker,'close');
 t.after(()=>{if(worker.exitCode===null&&worker.signalCode===null)worker.kill('SIGKILL');});
 await until(()=>fs.existsSync(join(p,'ready.json'))&&fs.existsSync(join(p,'heartbeat'))&&fs.readFileSync(join(p,'out'),'utf8').includes('durable prefix'));
 const {group}=JSON.parse(fs.readFileSync(join(p,'ready.json')));assert(group>1&&group!==process.pid);
 if(mode==='caller')worker.kill('SIGKILL');else process.kill(group,'SIGKILL');
 await closed;await until(()=>absent(group));
 assert.equal(fs.readFileSync(join(p,'out'),'utf8'),'durable prefix\n');
 const last=fs.readFileSync(join(p,'heartbeat'),'utf8');await delay(100);assert.equal(fs.readFileSync(join(p,'heartbeat'),'utf8'),last);
});
for(const mode of ['file','memory'])test(`detached descendant holding ${mode} output cannot certify cleanup`,async t=>{
 const p=fs.mkdtempSync(join(tmpdir(),'suite-detached-pipe-')),owner=fs.statSync(p);
 t.after(async()=>{
  const marker=join(p,'escaped.json');
  if(fs.existsSync(marker)){
   const {pid}=JSON.parse(fs.readFileSync(marker));
   await until(()=>{try{return absent(pid);}catch(e){if(e.code==='EPERM')return false;throw e;}});
  }
  assert.equal(fs.statSync(p).ino,owner.ino);assert.equal(fs.statSync(p).dev,owner.dev);
  fs.rmSync(p,{recursive:true});
 });
 const escaped="import fs from 'node:fs';fs.writeFileSync('escaped.json',JSON.stringify({pid:process.pid}));console.log('retained detached prefix');setTimeout(()=>process.exit(0),3000);";
 const main=`import {spawn} from 'node:child_process';spawn(process.execPath,['--input-type=module','-e',${JSON.stringify(escaped)}],{detached:true,stdio:'inherit'}).unref();setTimeout(()=>process.exit(0),200);`;
 const out=mode==='file'?fs.openSync(join(p,'out'),'wx'):'pipe',err=mode==='file'?fs.openSync(join(p,'err'),'wx'):'pipe';
 let result;
 try{result=await runSuiteProcess({argv:[process.execPath,'--input-type=module','-e',main],cwd:p,env:process.env,stdout:out,stderr:err,
  ...(mode==='file'?{outputLimit:1024}:{captureLimit:1024}),timeoutMs:5000,recheck:async()=>{}});}
 finally{if(mode==='file'){fs.closeSync(out);fs.closeSync(err);}}
 assert(fs.existsSync(join(p,'escaped.json')),'real detached child ran');
 assert.equal(result.status,1,'a detached output holder must fail closed');
 assert.match(result.error.message,/output pipes remained open/);
 assert.equal(result.supervision.cleanupConfirmed,false);
 assert.equal((result.outputCapture??result.capture).complete,false);
 assert.match(mode==='file'?fs.readFileSync(join(p,'out'),'utf8'):result.stdout,/retained detached prefix/);
});
