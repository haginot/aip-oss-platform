import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
const runtime=new URL('../../scripts/foundation/runtime.mjs',import.meta.url).href;
function child(t,body,expected=0){
 const root=fs.mkdtempSync(join(tmpdir(),'cluster-lifecycle-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const script=join(root,'case.mjs'),record=join(root,'owner.json');
 fs.writeFileSync(script,`import test,{before} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {startCluster} from ${JSON.stringify(runtime)};
 let cluster;const remember=()=>fs.writeFileSync(${JSON.stringify(record)},JSON.stringify({directory:cluster.directory,socket:cluster.config.host,pid:Number.parseInt(fs.readFileSync(cluster.directory+'/db/postmaster.pid','utf8'),10)}));
 ${body}`);
 const env={...process.env};delete env.NODE_TEST_CONTEXT;
 const result=spawnSync(process.execPath,['--test','--test-concurrency=1','--test-reporter=tap',script],{env,encoding:'utf8',timeout:60000});
 assert.equal(result.error,undefined);assert.equal(result.signal,null);assert.equal(result.status,expected,result.stdout+result.stderr);
 const owned=JSON.parse(fs.readFileSync(record));assert(!fs.existsSync(owned.directory));assert(!fs.existsSync(owned.socket));
 assert.throws(()=>process.kill(owned.pid,0),e=>e.code==='ESRCH');
 if(expected!==0){assert.match(result.stdout,/intentional setup failure/);assert.match(result.stdout,/not ok/);assert.match(result.stdout,/# fail [1-9]/);}
 return result.stdout;
}
test('shared before cluster survives a pure first test and later real PostgreSQL query',t=>{
 const tap=child(t,`before(async()=>{cluster=await startCluster();remember();});test('pure first',()=>assert.equal(1,1));test('real query',async()=>assert.equal((await cluster.admin.query('SELECT 42 AS n')).rows[0].n,42));`);
 assert.match(tap,/# pass 2/);
});
test('per-case owner cleans up before the next case and explicit close remains idempotent',t=>{
 child(t,`test('owned case',async t=>{cluster=await startCluster({owner:t});remember();assert.equal((await cluster.admin.query('SELECT 7 AS n')).rows[0].n,7);});test('next case',async()=>{assert(!fs.existsSync(cluster.directory));const second=await startCluster();await second.close();await second.close();});`);
});
test('intentional failing setup exits nonzero and automatic cleanup removes the real cluster',t=>{
 child(t,`before(async()=>{cluster=await startCluster();remember();throw Error('intentional setup failure before caller finally');});test('must not run',()=>assert.fail('unexpected execution'));`,1);
});
