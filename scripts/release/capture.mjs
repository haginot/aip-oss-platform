import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {verifyDiagnosticCapture} from './bounded-tap-reporter.mjs';

// Authenticate the pinned Node TAP envelope, not an arbitrary count comment.
// Stdout is escaped into comments by Node; only actual assertions/plans can
// establish enumeration. Read YAML as opaque evidence so failure payloads
// resembling TAP cannot become assertions or counters.
export function terminalTapSummary(stdout){
 let counts=null;
 const invalid=reason=>({valid:false,reason,counts});
 const summary=stdout.match(/(?:^|\n)# tests (\d+)\n# suites (\d+)\n# pass (\d+)\n# fail (\d+)\n# cancelled (\d+)\n# skipped (\d+)\n# todo (\d+)\n# duration_ms (\d+(?:\.\d+)?)\n$/);
 if(!summary||summary.index+summary[0].length!==stdout.length)return invalid('missing or truncated terminal TAP summary');
 const keys=['tests','suites','passed','failed','cancelled','skipped','todo'];
 counts=Object.fromEntries(keys.map((key,i)=>[key,Number(summary[i+1])]));
 if(!Object.values(counts).every(Number.isSafeInteger))return invalid('unsafe TAP count');
 const lines=stdout.slice(0,summary.index).split('\n');
 if(lines.shift()!=='TAP version 13')return invalid('missing TAP version');
 const observed=Object.fromEntries(keys.map(key=>[key,0])),levels=new Map();
 let rootPlan=false,unsuccessfulAssertion=false;
 for(let i=0;i<lines.length;i++){
  const line=lines[i];
  // Summary records and escaped stdout counters are at root depth. Indented
  // test diagnostics may use the same words without becoming summary records.
  if(/^# (?:tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\s+\d+(?:\s|$)/.test(line))return invalid('nonterminal or duplicate TAP counter');
  if(line===''||/^ *# /.test(line))continue;
  const plan=line.match(/^((?: {4})*)1\.\.(\d+)$/);
  if(plan){
   const depth=plan[1].length;
   if(rootPlan||Number(plan[2])!==(levels.get(depth)??0))return invalid('inconsistent or duplicate TAP plan');
   if([...levels.keys()].some(level=>level>depth))return invalid('missing nested TAP plan');
   levels.delete(depth);if(depth===0)rootPlan=true;
   continue;
  }
  const assertion=line.match(/^((?: {4})*)(ok|not ok) ([1-9]\d*)(?: - .*)?$/);
  if(!assertion||rootPlan)return invalid('unexpected or post-plan TAP content');
  const depth=assertion[1].length,number=Number(assertion[3]);
  if(number!==(levels.get(depth)??0)+1||[...levels.keys()].some(level=>level>depth))return invalid('inconsistent TAP assertion enumeration');
  levels.set(depth,number);
  const indent=' '.repeat(depth+2);
  if(lines[++i]!==indent+'---')return invalid('missing TAP assertion details');
  let type,cancelled=false;
  for(i++;i<lines.length&&lines[i]!==indent+'...';i++){
   if(lines[i]===indent+"type: 'test'")type='test';
   if(lines[i]===indent+"type: 'suite'")type='suite';
   if(["failureType: 'cancelledByParent'","failureType: 'testTimeoutFailure'","failureType: 'testAborted'"].some(value=>lines[i]===indent+value))cancelled=true;
  }
  if(i===lines.length||!type)return invalid('incomplete TAP assertion details');
  const directive=line.match(/(?<!\\) # (SKIP|TODO)(?: |$)/)?.[1];
  unsuccessfulAssertion ||= assertion[2]==='not ok'||Boolean(directive);
  if(type==='suite'){observed.suites++;continue;}
  observed.tests++;
  observed[directive==='SKIP'?'skipped':directive==='TODO'?'todo':cancelled?'cancelled':assertion[2]==='not ok'?'failed':'passed']++;
 }
 if(!rootPlan||levels.size)return invalid('missing terminal TAP plan');
 if(keys.some(key=>counts[key]!==observed[key]))return invalid('terminal TAP counts disagree with assertions');
 return {valid:true,counts,unsuccessfulAssertion};
}

// Preserve each raw chunk before waiting for process completion. SIGKILL may
// prevent a final report, but must not erase output already emitted by tests.
// Descendant containment remains the enclosing suite guardian's responsibility.
export async function captureRelease({argv,cwd,env,output,stem,timeoutMs,maxBuffer=8e6,compactDiagnostics=false}){
 assert(argv.length>0&&argv.every(x=>typeof x==='string'));
 assert(Number.isSafeInteger(timeoutMs)&&timeoutMs>0);
 assert(Number.isSafeInteger(maxBuffer)&&maxBuffer>0&&maxBuffer<=8e6);
 assert(/^[a-z0-9-]+$/.test(stem));
 fs.mkdirSync(output,{recursive:true});
 const attempt=fs.mkdtempSync(join(output,stem+'-'));
 const fds={},chunks={stdout:[],stderr:[]},observed={stdout:0,stderr:0};
 let child,error=null,timer,killTimer;
 const stop=(code,message)=>{
  error??={code,message};
  if(child&&child.exitCode===null&&child.signalCode===null){
   child.kill('SIGTERM');
   killTimer??=setTimeout(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');},1000);
  }
 };
 const interrupted=signal=>stop('INTERRUPTED','release controller received '+signal);
 const term=()=>interrupted('SIGTERM'),int=()=>interrupted('SIGINT');
 try{
  for(const name of ['stdout','stderr'])fds[name]=fs.openSync(join(attempt,`${name}.log`),'wx',0o600);
  for(const path of [attempt,output]){const dir=fs.openSync(path,'r');try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}}
  child=spawn(argv[0],argv.slice(1),{cwd,env:{...env,...(compactDiagnostics?{AIP_RELEASE_DIAGNOSTICS_DIR:resolve(attempt,'diagnostics')}:{})},stdio:['ignore','pipe','pipe']});
  process.on('SIGTERM',term);process.on('SIGINT',int);
  for(const name of ['stdout','stderr'])child[name].on('data',raw=>{
   const available=Math.max(0,maxBuffer-observed[name]);observed[name]+=raw.length;
   const kept=raw.subarray(0,available);
   try{if(kept.length){fs.writeFileSync(fds[name],kept);fs.fsyncSync(fds[name]);chunks[name].push(kept);}}
   catch(e){stop(e.code??'RECORDING_ERROR',e.message);}
   if(observed[name]>maxBuffer)stop('ENOBUFS','release '+name+' exceeded buffer bound; retained prefix is incomplete');
  });
  timer=setTimeout(()=>stop('ETIMEDOUT','release regression deadline exceeded'),timeoutMs);
  const result=await new Promise(resolve=>{
   child.on('error',e=>{error??={code:e.code,message:e.message};});
   child.on('close',(status,signal)=>resolve({status,signal}));
  });
  const streams=Object.fromEntries(['stdout','stderr'].map(name=>{
   const raw=Buffer.concat(chunks[name]);return [name,{path:join(attempt,name+'.log'),bytes:raw.length,sha256:createHash('sha256').update(raw).digest('hex')}];
  }));
  let diagnostics;
  if(compactDiagnostics){
   try{diagnostics=verifyDiagnosticCapture(Buffer.concat(chunks.stdout).toString('utf8'),resolve(attempt,'diagnostics'),cwd);}
   catch(e){error??={code:'DIAGNOSTIC_ARTIFACT_INVALID',message:e.message};}
  }
  return {...result,error,stdout:Buffer.concat(chunks.stdout).toString('utf8'),stderr:Buffer.concat(chunks.stderr).toString('utf8'),
   capture:{directory:attempt,pid:child.pid,observed,streams,diagnostics,maxBuffer,complete:!error&&observed.stdout<=maxBuffer&&observed.stderr<=maxBuffer}};
 }finally{
  clearTimeout(timer);clearTimeout(killTimer);process.off('SIGTERM',term);process.off('SIGINT',int);
  for(const fd of Object.values(fds))fs.closeSync(fd);
 }
}
