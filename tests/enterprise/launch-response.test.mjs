import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {gzipSync} from 'node:zlib';
import {readLaunchResponse,launchResponseLimit} from '../../scripts/enterprise/launch-response.mjs';

async function serverFixture(t,handle){
 const server=createServer(handle);
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
 const url='http://127.0.0.1:'+server.address().port;
 return (path='/',timeout=2000)=>fetch(url+path,{redirect:'error',signal:AbortSignal.timeout(timeout)});
}
test('real HTTP JSON supports UTF-8 and the exact 1 MiB boundary',async t=>{
 const text='x'.repeat(launchResponseLimit-Buffer.byteLength(JSON.stringify({text:''})));
 const get=await serverFixture(t,(req,res)=>res.end(req.url==='/limit'?JSON.stringify({text}):JSON.stringify({text:'日本語'})));
 assert.deepEqual(await readLaunchResponse(await get()),{text:'日本語'});
 assert.deepEqual(await readLaunchResponse(await get('/limit')),{text});
});
test('oversized declared response is cancelled without waiting for its body',async t=>{
 let closed;const close=new Promise(resolve=>closed=resolve);
 const get=await serverFixture(t,(req,res)=>{
  res.on('close',closed);res.writeHead(200,{'content-length':String(launchResponseLimit+1)});res.flushHeaders();
 });
 await assert.rejects(readLaunchResponse(await get()),/response.*limit/);
 await close;
});
test('chunked overflow cancels an unfinished real response at the byte limit',async t=>{
 let closed;const close=new Promise(resolve=>closed=resolve);
 const get=await serverFixture(t,(req,res)=>{
  res.on('close',closed);res.writeHead(200,{'transfer-encoding':'chunked'});
  res.write(' '.repeat(launchResponseLimit+1)); // No end: rejection must cancel.
 });
 await assert.rejects(readLaunchResponse(await get()),/response.*limit/);
 await close;
});
test('compressed HTTP body is bounded after decoding, not by its small wire length',async t=>{
 const packed=gzipSync(JSON.stringify({text:'x'.repeat(launchResponseLimit)}));
 assert(packed.length<launchResponseLimit);
 const get=await serverFixture(t,(req,res)=>{res.writeHead(200,{'content-encoding':'gzip','content-length':String(packed.length)});res.end(packed);});
 await assert.rejects(readLaunchResponse(await get()),/response.*limit/);
});
test('response rejection never echoes malformed response secrets',async t=>{
 const get=await serverFixture(t,(req,res)=>{
  if(req.url==='/utf8')res.end(Buffer.from([0x7b,0x22,0x78,0x22,0x3a,0x22,0xff,0x22,0x7d]));
  else if(req.url==='/array')res.end('[]');
  else if(req.url==='/status'){res.writeHead(403);res.end('private-token');}
  else res.end('{"token":"private-token", BAD JSON');
 });
 for(const path of ['/','/utf8','/array','/status']){
  await assert.rejects(readLaunchResponse(await get(path)),error=>{
   assert(!error.message.includes('private-token'));assert(!error.message.includes('BAD JSON'));return true;
  });
 }
});
test('the original request timeout covers incomplete response bodies',async t=>{
 let closed;const close=new Promise(resolve=>closed=resolve);
 const get=await serverFixture(t,(req,res)=>{res.on('close',closed);res.write('{"incomplete":');});
 await assert.rejects(readLaunchResponse(await get('/',100)));
 await close;
});
