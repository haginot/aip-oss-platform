// The helper holds the parent-directory kernel lock and performs every write.
// Losing the helper never leaves the caller authorized to publish a directory.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {bootstrapExecutables,verifyBootstrapExecutables} from './bootstrap-executables.mjs';
export async function preparationStore(destination,binding,files,links,operation,executables=bootstrapExecutables()){
 verifyBootstrapExecutables(executables);
 const child=spawn(executables.python.target,['-I','-S',fileURLToPath(new URL('./preparation-store.py',import.meta.url))],
  {stdio:['pipe','pipe','pipe'],env:{PATH:executables.searchPath,LC_ALL:'C',TZ:'UTC'}});
 const lines=createInterface({input:child.stdout});let errors='',pending;
 child.stderr.on('data',b=>{errors+=b;});child.stdin.on('error',()=>{});
 const closed=once(child,'close');
 closed.then(()=>pending?.reject(Error('preparation writer ended: '+errors)));
 lines.on('line',line=>{try{pending?.resolve(JSON.parse(line));}catch(e){pending?.reject(e);}});
 async function request(value){
  assert(!pending,'concurrent preparation request');assert(child.exitCode===null&&child.signalCode===null,'preparation writer lost: '+errors);
  try{return await new Promise((resolve,reject)=>{pending={resolve,reject};child.stdin.write(JSON.stringify(value)+'\n',e=>{if(e)reject(e);});});}
  finally{pending=undefined;}
 }
 try{
  const ready=await request({destination,binding,files:[...files].map(([path,raw])=>({path,raw:Buffer.from(raw).toString('base64')})),links});
  assert(ready.ready,'preparation writer not ready');
  const command=async(operation,extra={})=>{const result=await request({operation,...extra});assert(result.ok);assert.equal(result.operation,operation);return result;};
  return await operation({stage:ready.stage,recovered:ready.recovered,published:ready.published,validationResult:ready.validationResult,writerPid:child.pid,
   check:()=>command('check'),validate:()=>command('validate'),
   recordValidation:result=>command('validation-result',{result}),
   commit:files=>command('commit',{files:Object.fromEntries([...files].map(([path,raw])=>[path,Buffer.from(raw).toString('base64')]))})});
 }finally{child.stdin.end();await closed;lines.close();}
}
