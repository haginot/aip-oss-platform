// Reuse the native guardian/sentinel pair. Only its private input pipe is
// closed on revocation: never signal a possibly reused PID from the parent.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
const guardian=fileURLToPath(new URL('../native-controls/gate-supervisor.mjs',import.meta.url));
const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
export async function runSuiteProcess({argv,cwd,env,stdout,stderr,timeoutMs,recheck,captureLimit,outputLimit}){
 assert(Array.isArray(argv)&&argv.length&&argv.every(s=>typeof s==='string'&&!s.includes('\0')),'invalid suite argv');
 assert(Number.isSafeInteger(timeoutMs)&&timeoutMs>0,'invalid suite timeout');
 if(captureLimit!==undefined){
  assert.equal(outputLimit,undefined,'choose memory capture or bounded file output');
  assert(Number.isSafeInteger(captureLimit)&&captureLimit>0&&captureLimit<=4*1024**2,'invalid capture limit');
  assert.equal(stdout,'pipe');assert.equal(stderr,'pipe');
 }
 if(outputLimit!==undefined){
  assert(Number.isSafeInteger(outputLimit)&&outputLimit>0&&outputLimit<=128*1024**2,'invalid file output limit');
  const identities=[];
  for(const fd of [stdout,stderr]){
   assert(Number.isSafeInteger(fd)&&fd>=0,'bounded output requires open file descriptors');
   const st=fs.fstatSync(fd);assert(st.isFile()&&st.nlink===1&&st.size===0,'bounded output requires new independent regular files');
   identities.push(st.dev+':'+st.ino);
  }
  assert.notEqual(identities[0],identities[1],'stdout and stderr must be distinct');
 }
 await recheck();
 const child=spawn(process.execPath,[guardian,argv.map(quote).join(' ')],{cwd,env,detached:true,
  stdio:['pipe',outputLimit===undefined?stdout:'pipe',outputLimit===undefined?stderr:'pipe','ipc']});
 let code=null,error=null,ready=false,closed=false,started=false,guardianExitedAt=null,unconfirmedOutput=false;
 const end=()=>{if(!child.stdin.destroyed)child.stdin.end();};
 const captured={stdout:[],stderr:[]},observed={stdout:0,stderr:0};let retained=0;
 const written={stdout:0,stderr:0};let recordingComplete=true;
 if(outputLimit!==undefined)for(const [name,fd] of [['stdout',stdout],['stderr',stderr]])child[name].on('data',chunk=>{
  observed[name]+=chunk.length;
  const allowed=Math.max(0,outputLimit-retained),part=chunk.subarray(0,allowed);
  retained+=part.length;
  try{if(part.length&&recordingComplete){fs.writeFileSync(fd,part);fs.fsyncSync(fd);written[name]+=part.length;}}
  catch(e){recordingComplete=false;error??=Error('suite output recording failed: '+e.message,{cause:e});end();}
  if(observed.stdout+observed.stderr>outputLimit){error??=Error('suite output limit exceeded; retained prefix is incomplete');end();}
 });
 if(captureLimit!==undefined)for(const name of ['stdout','stderr'])child[name].on('data',chunk=>{
  observed[name]+=chunk.length;
  const allowed=Math.max(0,captureLimit-retained),part=chunk.subarray(0,allowed);
  if(part.length)captured[name].push(part);retained+=part.length;
  if(observed.stdout+observed.stderr>captureLimit){error??=Error('suite capture limit exceeded; retained prefix is incomplete');end();}
 });
 const completed=new Promise(resolve=>{
  child.once('error',e=>{error??=e;end();});
  child.once('exit',()=>{guardianExitedAt=Date.now();});
  child.once('close',(exitCode,signal)=>{closed=true;resolve({exitCode,signal});});
 });
 // Consume errors on a guardian that has already closed its private pipe.
 child.stdin.on('error',e=>{if(!closed){error??=e;end();}});
 child.on('message',m=>{
  if(m?.type==='gate-ready'){if(ready){error??=Error('duplicate guardian readiness');end();}ready=true;}
  else if(m?.type==='gate-exit'&&Number.isInteger(m.code)){code=m.code;}
  else {error??=Error('invalid guardian message');end();}
 });
 const deadline=Date.now()+timeoutMs;
 while(!closed){
  // A detached descendant can outlive the guardian and keep inherited pipes
  // open. Bound that wait without pretending the unknown holder is quiescent.
  if(guardianExitedAt!==null&&Date.now()-guardianExitedAt>=1000&&
   [child.stdout,child.stderr].some(s=>s&&!s.readableEnded&&!s.destroyed)){
   unconfirmedOutput=true;recordingComplete=false;
   error??=Error('output pipes remained open after guardian exit; descendant cleanup unconfirmed');
   child.stdout?.destroy();child.stderr?.destroy();
  }
  let idleMs=100;
  if(!error){
   try{
    if(Date.now()>=deadline)throw Error('suite deadline exceeded');
    const recheckStarted=performance.now();
    await recheck();
    idleMs=Math.max(100,Math.min(1000,(performance.now()-recheckStarted)/4));
    if(Date.now()>=deadline)throw Error('suite deadline exceeded');
    if(ready&&!started&&!closed){started=true;child.send({type:'start'},e=>{if(e){error??=e;end();}});}
   }catch(e){error=e;end();}
  }
  // Keep one completion listener; repeated Promise.race would retain a
  // reaction on the pending completion promise at every monitoring interval.
  // Completed expensive checks yield cooperatively, without moving the
  // original deadline. Revocation/cleanup keeps its existing 100ms cadence.
  await delay(error?100:Math.min(idleMs,Math.max(0,deadline-Date.now())));
 }
 const termination=await completed;
 // A direct output fd does not prove descendants exited. The live sentinel
 // holds the process group until its final KILL; wait for kernel disappearance.
 const cleanupDeadline=Date.now()+5000;
 let cleanupConfirmed=!child.pid;
 if(child.pid)for(;;){
  try{process.kill(-child.pid,0);}catch(e){if(e.code==='ESRCH'){cleanupConfirmed=true;break;}error??=e;break;}
  if(Date.now()>=cleanupDeadline){error??=Error('suite group cleanup unconfirmed');break;}
  await delay(10);
 }
 if(unconfirmedOutput)cleanupConfirmed=false;
 if(code===null)error??=Error('guardian ended without a command result');
 return {status:error?1:code,signal:error?termination.signal:null,error,
  ...(outputLimit===undefined?{}:{outputCapture:{limit:outputLimit,observedBytes:observed,retainedBytes:written,
   complete:recordingComplete&&observed.stdout+observed.stderr<=outputLimit}}),
  ...(captureLimit===undefined?{}:{stdout:Buffer.concat(captured.stdout).toString('utf8'),stderr:Buffer.concat(captured.stderr).toString('utf8'),
   stdoutBase64:Buffer.concat(captured.stdout).toString('base64'),stderrBase64:Buffer.concat(captured.stderr).toString('base64'),
   capture:{limit:captureLimit,observedBytes:observed,complete:!unconfirmedOutput&&observed.stdout+observed.stderr<=captureLimit}}),
  supervision:{pid:child.pid,started,reportedExitCode:code,guardianExitCode:termination.exitCode,guardianSignal:termination.signal,cleanupConfirmed}};
}
