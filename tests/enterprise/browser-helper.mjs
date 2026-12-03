import {writeScreenshot} from '../../scripts/enterprise/calibration-png.mjs';
import {spawn} from 'node:child_process';
import {mkdtemp,rm,readdir,access,mkdir} from 'node:fs/promises';
import {tmpdir,homedir} from 'node:os';
import {join} from 'node:path';
export async function browser({environment}={}){
 let directory,processChild,ws;
 const cleanup=async()=>{
  ws?.close();
  if(processChild&&processChild.exitCode===null&&processChild.signalCode===null){
   await new Promise(resolve=>{
    const timer=setTimeout(()=>processChild.kill('SIGKILL'),1000);
    processChild.once('close',()=>{clearTimeout(timer);resolve();});
    processChild.kill('SIGTERM');
   });
  }
  if(directory)await rm(directory,{recursive:true,force:true});
 };
 try{
 let executable=process.env.ENTERPRISE_CHROME;
 if(!executable){const base=join(homedir(),'Library/Caches/ms-playwright');for(const version of (await readdir(base)).filter(x=>x.startsWith('chromium_headless_shell-')).sort().reverse()){const candidate=join(base,version,'chrome-headless-shell-mac-arm64/chrome-headless-shell');try{await access(candidate);executable=candidate;break;}catch{}}}
 if(!executable)throw Error('ENTERPRISE_CHROME must point to a local Chromium executable');
 directory=await mkdtemp(join(tmpdir(),'enterprise-browser-'));processChild=spawn(executable,['--headless','--disable-gpu','--disable-background-networking','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+directory,'about:blank']);
 let stderr='';
 const endpoint=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Chromium startup timeout: '+stderr)),15000);processChild.stderr.on('data',data=>{stderr+=data;const url=stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/)?.[1];if(url){clearTimeout(timer);resolve(url);}});processChild.on('error',error=>{clearTimeout(timer);reject(error);});processChild.on('exit',code=>{clearTimeout(timer);reject(Error('Chromium exit '+code+': '+stderr));});});
 const port=new URL(endpoint).port;const target=await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`,{method:'PUT'})).json();ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;});let sequence=0;const pending=new Map();ws.onmessage=event=>{const data=JSON.parse(event.data);if(data.id){const p=pending.get(data.id);if(p){pending.delete(data.id);clearTimeout(p.timer);data.error?p.reject(Error(JSON.stringify(data.error))):p.resolve(data.result);}}};
 const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++sequence;const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method+'; Chromium stderr: '+stderr.slice(-8192)));},10000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});
 const evaluate=async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
 const until=async expression=>{const end=Date.now()+10000;let last;while(Date.now()<end){try{last=await evaluate(expression);if(last)return last;}catch{}await new Promise(r=>setTimeout(r,50));}throw Error('Browser condition timeout: '+expression+' last='+JSON.stringify(last));};
 await send('Page.enable');await send('Runtime.enable');await send('Emulation.setDeviceMetricsOverride',{width:1100,height:1000,deviceScaleFactor:1,mobile:false});
 return {executable,send,evaluate,until,async navigate(url){await send('Page.navigate',{url});await until('document.readyState === "complete"');},async click(selector){await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);},async fill(selector,value){await evaluate(`document.querySelector(${JSON.stringify(selector)}).value=${JSON.stringify(value)}`);},async screenshot(name){const output=process.env.ENTERPRISE_SUITE_OUTPUT??'evidence/enterprise/browser';await mkdir(output,{recursive:true});const {data}=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true});await writeScreenshot(join(output,name+'.png'),data);},async close(){await cleanup();}};
 }catch(error){
  const failures=[error];
  try{await cleanup();}catch(e){failures.push(e);}
  try{await environment?.close();}catch(e){failures.push(e);}
  if(failures.length>1)throw new AggregateError(failures,'Browser startup and cleanup failed');
  throw error;
 }
}
