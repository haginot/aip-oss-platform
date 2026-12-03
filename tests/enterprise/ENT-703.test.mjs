import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {performance} from 'node:perf_hooks';
import pg from 'pg';
import {admissionLimiter} from '../../src/enterprise/admission.mjs';
import {localEnvironment} from '../../scripts/enterprise/local.mjs';
import {login} from './http-helper.mjs';
import {definitionFor,lifecycleEnvironment,attributes,create,read,perform,rejects,PERFORMERS,CREATOR} from './lifecycle-harness.mjs';

// ENT-703: measured latency, limit refusals and backpressure under a declared load, and
// measured recovery with erasures and revocations kept. All numbers are for one local
// node with synthetic data (config/enterprise/capacity.json); they are not production SLOs.
const capacity=JSON.parse(readFileSync(new URL('../../config/enterprise/capacity.json',import.meta.url),'utf8'));
const {profile,limits,objectives}=capacity,d=definitionFor(profile.definition);
const percentile=(xs,p)=>{const s=[...xs].sort((a,b)=>a-b);return s[Math.min(s.length-1,Math.max(0,Math.ceil(p/100*s.length)-1))];};
const summary=xs=>({n:xs.length,p50:Math.round(percentile(xs,50)),p95:Math.round(percentile(xs,95)),max:Math.round(Math.max(...xs))});
async function timed(fn){const start=performance.now();try{const value=await fn();return {ms:performance.now()-start,value};}catch(error){return {ms:performance.now()-start,error};}}
// Holds the kernel admission lock from a separate connection, as a long-running command would.
async function holdAdmission(cluster){const client=new pg.Client(cluster.config);await client.connect();await client.query('SELECT pg_advisory_lock(772341)');return async()=>{try{await client.query('SELECT pg_advisory_unlock(772341)');}finally{await client.end();}};}
const createBody=id=>({id,definition:d.id,scope:null,title:`負荷検証（合成案件 ${id.slice(0,8)}）`,content:'負荷検証用の合成データです。',attributes:attributes(d,id)});
const countCases=async env=>(await env.f.owner.query('SELECT count(*)::int AS n FROM enterprise_lifecycle')).rows[0].n;
// Idle connections are terminated by the stop; record those errors instead of crashing.
function databaseRestart(cluster,f,errors=[]){
 for(const c of [f.owner,f.state.pool,cluster.admin].filter(Boolean))c.on('error',e=>errors.push(e.code??e.message));
 const data=join(cluster.directory,'db');execFileSync('pg_ctl',['-D',data,'-m','immediate','-w','stop']);
 return ()=>execFileSync('pg_ctl',['-D',data,'-l',join(cluster.directory,'postgres.log'),'-o',`-k ${cluster.config.host} -p ${cluster.config.port} -c listen_addresses=''`,'-w','start']);
}

test('ENT-703 capacity, backpressure and recovery under a declared load',async t=>{
 const env=await lifecycleEnvironment(d),measured={profile};const owned=new Map();
 try{
  await t.test('ENT-703 AC-01 latency, limit refusals and backpressure are measured at the declared concurrency and volume',async t=>{
   await t.test('the declared concurrent load stays within the declared latency objectives without errors',async()=>{
    const lat={lifecycleCreate:[],lifecycleRead:[],lifecycleList:[],lifecycleAdvance:[]},errors=[];
    for(let s=0;s<profile.concurrentSessions;s++)owned.set(s,[]);
    for(let i=0;i<profile.cases;i+=profile.concurrentSessions)await Promise.all(Array.from({length:Math.min(profile.concurrentSessions,profile.cases-i)},async(_,s)=>{
     const r=await timed(()=>create(env));lat.lifecycleCreate.push(r.ms);if(r.error)errors.push(r.error.code);else owned.get(s).push(r.value);}));
    await Promise.all([...owned.keys()].map(async s=>{
     const mine=owned.get(s);
     for(let i=0;i<profile.operationsPerSession;i++){
      const id=mine[i%mine.length],kind=['lifecycleRead','lifecycleList','lifecycleAdvance'][i%3];
      const r=await timed(()=>kind==='lifecycleRead'?read(env,id):kind==='lifecycleList'?env.f.call('manager','lifecycleList',{definition:d.id,purpose:d.governance.purpose}):perform(env,id));
      lat[kind].push(r.ms);if(r.error)errors.push(`${kind}:${r.error.code??r.error.message}`);
     }
    }));
    measured.latency=Object.fromEntries(Object.entries(lat).map(([k,v])=>[k,summary(v)]));measured.errors=errors.length;
    t.diagnostic('latency '+JSON.stringify(measured.latency));
    assert.ok(errors.length<=objectives.maxErrorsUnderProfile,`errors under the declared profile: ${errors.slice(0,5).join(',')}`);
    for(const [k,v] of Object.entries(measured.latency))assert.ok(v.p95<=objectives.p95Ms[k],`${k} p95 ${v.p95}ms exceeds ${objectives.p95Ms[k]}ms`);
   });
   await t.test('commands beyond the admission deadline are refused with DEADLINE_EXCEEDED and leave nothing behind',async()=>{
    const before=await countCases(env),release=await holdAdmission(env.cluster),attempts=Array.from({length:4},()=>({id:randomUUID(),key:randomUUID()}));
    let results;try{results=await Promise.all(attempts.map(a=>timed(()=>env.f.call(CREATOR,'lifecycleCreate',{...createBody(a.id),scope:env.scope},a.key))));}finally{await release();}
    measured.deadlineRefusalMs=summary(results.map(r=>r.ms));t.diagnostic('deadline refusal '+JSON.stringify(measured.deadlineRefusalMs));
    for(const r of results){assert.equal(r.error?.code,'DEADLINE_EXCEEDED');assert.ok(Math.abs(r.ms-limits.kernel.admissionDeadlineMs)<=objectives.deadlineToleranceMs,`refused after ${Math.round(r.ms)}ms`);}
    assert.equal(await countCases(env),before,'a refused command left a case behind');
    for(const a of attempts)await env.f.call(CREATOR,'lifecycleCreate',{...createBody(a.id),scope:env.scope},a.key);
    assert.equal(await countCases(env),before+attempts.length);
   });
   await t.test('the gateway refuses requests beyond the per-session and global in-flight limits at once',async()=>{
    const local=await localEnvironment({gatewayLimits:{maxInFlight:6,maxInFlightPerSession:2}});
    try{
     // Commands queue behind the kernel admission lock (reads do not), so they stay in flight while it is held.
     const users=await Promise.all(['manager','reviewer','publisher','agent'].map(who=>login(local,who)));
     const call=user=>timed(async()=>{const subject='load-'+randomUUID().slice(0,8);const r=await user.api('lifecycleRegister',{kind:'consent',key:subject+':capacity',data:{subject,purpose:'capacity',state:'GRANTED'}});return {status:r.status,body:await r.json()};});
     const release=await holdAdmission(local.cluster);let admitted,perSession,global;
     try{
      admitted=[call(users[0]),call(users[0])];await new Promise(r=>setTimeout(r,200));
      perSession=await call(users[0]);
      admitted.push(call(users[1]),call(users[1]),call(users[2]),call(users[2]));await new Promise(r=>setTimeout(r,200));
      global=await call(users[3]);
     }finally{await release();}
     const done=await Promise.all(admitted);
     for(const r of [perSession,global]){assert.equal(r.value.status,429);assert.deepEqual(r.value.body,{error:{code:'RATE_LIMITED'}});assert.ok(r.ms<=objectives.rejectionMs,`refusal took ${Math.round(r.ms)}ms`);}
     for(const r of done)assert.equal(r.value.status,200);
     measured.rateLimitRefusalMs=[perSession,global].map(r=>Math.round(r.ms));t.diagnostic('rate-limit refusal ms '+measured.rateLimitRefusalMs.join(','));
     assert.equal((await call(users[3])).value.status,200,'slots are released after completion');
    }finally{await local.close();}
   });
   await t.test('the declared data volume is listed within the objective and oversized requests are refused',async()=>{
    const r=await timed(()=>env.f.call('manager','lifecycleList',{definition:d.id,purpose:d.governance.purpose}));
    assert.ok(r.value.items.length>=profile.cases);measured.list={items:r.value.items.length,bytes:Buffer.byteLength(JSON.stringify(r.value)),ms:Math.round(r.ms)};t.diagnostic('list '+JSON.stringify(measured.list));
    assert.ok(r.ms<=objectives.p95Ms.lifecycleList);
    const local=await localEnvironment();
    try{const user=await login(local,'manager'),big='合'.repeat(Math.ceil(limits.gateway.maxBodyBytes/3)+10);
     const response=await user.api('lifecycleCreate',{...createBody(randomUUID()),content:big});assert.equal(response.status,400);assert.deepEqual(await response.json(),{error:{code:'INVALID_ARGUMENT'}});}
    finally{await local.close();}
   });
  });
  await t.test('ENT-703 AC-02 recovery is measured and erasures and revocations survive restart and restore',async t=>{
   await t.test('a database stop under load loses no acknowledged command and service resumes within the declared time',async()=>{
    const acknowledged=[],ids=[...owned.values()].map(v=>v[0]);let stopped=false;
    const workers=ids.slice(0,8).map(async id=>{for(let i=0;i<6&&!stopped;i++){try{const x=await perform(env,id);acknowledged.push({id,revision:x.revision});}catch{return;}}});
    await new Promise(r=>setTimeout(r,300));stopped=true;const start=performance.now(),restart=databaseRestart(env.cluster,env.f);
    await workers;restart();
    let recovered=null;for(let i=0;i<300&&recovered===null;i++){try{await read(env,ids[0]);recovered=performance.now()-start;}catch{await new Promise(r=>setTimeout(r,50));}}
    assert.ok(recovered!==null,'service did not resume');measured.databaseRestartRecoveryMs=Math.round(recovered);t.diagnostic(`database restart recovery ${measured.databaseRestartRecoveryMs}ms acknowledged=${acknowledged.length}`);
    assert.ok(recovered<=objectives.databaseRestartRecoveryMs);
    for(const a of acknowledged){const x=await read(env,a.id);assert.ok(x.revision>=a.revision,`acknowledged revision ${a.revision} of ${a.id} was lost`);assert.equal(x.history.length,x.revision,'history and revision disagree');}
   });
   await t.test('erasures and revocations stay in force after a kernel restart and after restoring an earlier backup',async()=>{
    env.f.kernel.documentScanner=async()=>true;
    const id=await create(env),ref={id,documentId:'erasable',version:1};
    await env.f.call(CREATOR,'documentUpload',{id,documentId:'erasable',name:'synthetic.txt',mime:'text/plain',classification:'CONFIDENTIAL',content:'消去対象の合成データ',retainUntil:new Date(Date.now()+60000).toISOString()});
    const {cluster}=env,schema=(await env.f.owner.query('SELECT current_schema() AS name')).rows[0].name,args=['-h',cluster.config.host,'-p',String(cluster.config.port),'-U',cluster.config.user,'-d',cluster.config.database],dump=join(cluster.directory,`ent703-${randomUUID().slice(0,8)}.sql`);
    execFileSync('pg_dump',[...args,'--schema='+schema,'--file='+dump]);
    await env.f.call('publisher','grant',{principal:'operator',scopes:[env.scope],operations:[],fields:[]});
    const clock=env.f.kernel.clock;env.f.kernel.clock=()=>Date.now()+120000;await env.f.call('manager','documentDelete',ref);env.f.kernel.clock=clock;
    await rejects(env.f.call('operator','lifecycleRead',{id,purpose:d.governance.purpose}),['PERMISSION_DENIED','NOT_FOUND']);
    env.restart();await rejects(env.f.call('operator','lifecycleRead',{id,purpose:d.governance.purpose}),['PERMISSION_DENIED','NOT_FOUND']);
    const start=performance.now();await env.f.owner.query(`DROP SCHEMA ${schema} CASCADE`);execFileSync('psql',[...args,'--single-transaction','--set=ON_ERROR_STOP=1','--file='+dump],{stdio:'pipe'});env.restart();
    await rejects(env.f.call('operator','lifecycleRead',{id,purpose:d.governance.purpose}),['PERMISSION_DENIED','NOT_FOUND']);
    await rejects(env.f.call('manager','documentRead',ref),'RECOVERING');await env.f.call('manager','documentRestore',{});await rejects(env.f.call('manager','documentRead',ref),'NOT_FOUND');
    measured.restoreMs=Math.round(performance.now()-start);t.diagnostic(`restore with erasure and revocation replay ${measured.restoreMs}ms`);
   });
  });
  await t.test('positive ENT-703 every case advanced under load is complete and consistent',async()=>{
   for(const ids of owned.values())for(const id of ids){const x=await read(env,id);assert.equal(x.history.length,x.revision,id);assert.ok(['ACTIVE','COMPLETED'].includes(x.status));}
   assert.equal(measured.errors,0);
  });
  await t.test('negative-authorization ENT-703 limits apply per session and refused or unauthenticated requests reveal nothing',()=>{
   const limiter=admissionLimiter({maxInFlight:3,maxInFlightPerSession:2}),a1=limiter.enter('a'),a2=limiter.enter('a');
   assert.equal(limiter.enter('a'),null,'a third request of one session is refused');const b1=limiter.enter('b');assert.ok(b1,'another session keeps its share');
   assert.equal(limiter.enter('c'),null,'the global bound holds');a1();a1();assert.ok(limiter.enter('c'),'a released slot is reusable once');a2();b1();
   assert.deepEqual(limiter.stats().limits,{maxInFlight:3,maxInFlightPerSession:2});assert.throws(()=>admissionLimiter({maxInFlight:0,maxInFlightPerSession:1}),TypeError);
  });
  await t.test('persistence ENT-703 measured cases keep their history across a kernel restart',async()=>{
   const sample=[...owned.values()].map(v=>v.at(-1)),before=await Promise.all(sample.map(id=>read(env,id)));env.restart();
   const after=await Promise.all(sample.map(id=>read(env,id)));for(let i=0;i<sample.length;i++){assert.equal(after[i].revision,before[i].revision);assert.deepEqual(after[i].history,before[i].history);}
  });
  await t.test('failure-recovery ENT-703 a command aborted mid-flight under load is retried by key exactly once',async()=>{
   const id=await create(env),x=await read(env,id),stage=d.stages.find(s=>s.id===x.stage.id),key=randomUUID();
   const body={id,revision:x.revision,stage:stage.id,note:'負荷中の中断後に再試行'},who=PERFORMERS.find(w=>w!==CREATOR);
   env.inject('enterprise-before-audit');await rejects(env.f.kernel.enterprise(env.f.credentials[who],{operation:'lifecycleAdvance',body,key}),'UNAVAILABLE');
   assert.equal((await read(env,id)).revision,x.revision);
   await env.f.kernel.enterprise(env.f.credentials[who],{operation:'lifecycleAdvance',body,key});await env.f.kernel.enterprise(env.f.credentials[who],{operation:'lifecycleAdvance',body,key});
   assert.equal((await read(env,id)).revision,x.revision+1);
   t.diagnostic('measurements '+JSON.stringify(measured));
  });
 }finally{await env.close();}
});
