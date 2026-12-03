// Bound decoded HTTP bytes before JSON parsing or launch-result publication.
// This is a transport limit, not server authentication or an artifact quota.
import assert from 'node:assert/strict';
export const launchResponseLimit=1024**2;
export async function readLaunchResponse(response){
 assert.equal(arguments.length,1,'launch response limit overrides forbidden');
 const reader=response.body?.getReader();
 let complete=false;
 try{
  assert(response.ok,'official HTTP '+response.status);
  assert(reader,'official HTTP response body missing');
  const declared=response.headers.get('content-length');
  if(declared!==null){
   assert(/^\d+$/.test(declared),'invalid response content length');
   const length=Number(declared);
   assert(Number.isSafeInteger(length)&&length<=launchResponseLimit,'response exceeds 1 MiB limit');
  }
  const raw=Buffer.alloc(launchResponseLimit);let bytes=0;
  for(;;){
   const {done,value}=await reader.read();
   if(done){complete=true;break;}
   assert(value.byteLength<=launchResponseLimit-bytes,'response exceeds 1 MiB limit');
   raw.set(value,bytes);bytes+=value.byteLength;
  }
  let value;
  try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw.subarray(0,bytes)));}
  catch{throw new Error('invalid UTF-8 or JSON in official HTTP response');}
  assert(value&&typeof value==='object'&&!Array.isArray(value),'official HTTP response must be a JSON object');
  return value;
 }finally{
  // A refused prefix must not leave the response draining in the background.
  // The request's original AbortSignal also covers a stalled body read.
  if(reader){try{if(!complete)await reader.cancel();}finally{reader.releaseLock();}}
 }
}
