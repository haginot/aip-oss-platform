import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import cp from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import pg from 'pg';
import {startCluster} from '../../scripts/foundation/runtime.mjs';

test('real owned cluster closes once after successful initialization',async()=>{
 const cluster=await startCluster();
 try{assert.equal((await cluster.admin.query('SELECT 1 AS value')).rows[0].value,1);}
 finally{const closing=cluster.close();assert.equal(cluster.close(),closing);await closing;}
 assert(!fs.existsSync(cluster.directory));assert(!fs.existsSync(cluster.config.host));
});

test('initial SQL failure stops the real postmaster and retains startup diagnosis',async t=>{
 const query=pg.Pool.prototype.query;
 const fault=Error('injected initial SQL failure');
 const mock=t.mock.method(pg.Pool.prototype,'query',function(sql,...args){
  if(sql==='CREATE ROLE foundation_app LOGIN')throw fault;
  return query.call(this,sql,...args);
 });
 try{
  await assert.rejects(startCluster(),error=>{
   assert.equal(error,fault);const info=error.foundationStartup;
   assert(info.cleanupConfirmed);assert(!fs.existsSync(info.directory));assert(!fs.existsSync(info.socket));
   assert.match(info.log,/database system is ready to accept connections/);
   console.log(JSON.stringify({purpose:'REAL_CLUSTER_STARTUP_FAILURE_NOT_ACCEPTANCE',...info}));return true;
  });
 }finally{mock.mock.restore();}
});

test('unconfirmed shutdown preserves owned files and the original SQL failure',async t=>{
 const query=pg.Pool.prototype.query,execute=cp.execFileSync;
 const fault=Error('injected initial SQL failure with refused stop');
 let info,pid,identity;
 const q=t.mock.method(pg.Pool.prototype,'query',function(sql,...args){
  if(sql==='CREATE ROLE foundation_app LOGIN')throw fault;
  return query.call(this,sql,...args);
 });
 const stop=t.mock.method(cp,'execFileSync',function(name,args,options){
  if(name==='pg_ctl'&&args.includes('stop'))throw Object.assign(Error('injected stop refusal'),{status:42});
  return execute(name,args,options);
 });
 syncBuiltinESMExports();
 try{
  await assert.rejects(startCluster(),error=>{
   assert(error instanceof AggregateError);assert.equal(error.errors[0],fault);
   assert.match(error.errors[1].message,/stop refusal/);info=error.foundationStartup;
   assert.equal(info.cleanupConfirmed,false);assert(fs.existsSync(info.socket));identity=fs.lstatSync(info.directory);
   pid=Number(fs.readFileSync(join(info.directory,'db/postmaster.pid'),'utf8').split('\n')[0]);
   process.kill(pid,0);assert.match(info.log,/ready to accept connections/);
   console.log(JSON.stringify({purpose:'REAL_CLUSTER_PRESERVED_AFTER_STOP_REFUSAL',pid,...info}));return true;
  });
 }finally{
  q.mock.restore();stop.mock.restore();syncBuiltinESMExports();
  // Only this test's positively identified live fixture is cleaned after the
  // preservation assertions. Existing database directories are never selected.
  if(info){
   assert.equal(fs.lstatSync(info.directory).ino,identity.ino);
   execute('pg_ctl',['-D',join(info.directory,'db'),'-m','immediate','-w','stop'],{encoding:'utf8',timeout:30000});
   assert.throws(()=>process.kill(pid,0),e=>e.code==='ESRCH');
   fs.rmSync(info.socket,{recursive:true});fs.rmSync(info.directory,{recursive:true});
  }
 }
});

test('a start command that fails after spawning the real server still stops it before deletion',async t=>{
 const execute=cp.execFileSync,fault=Error('injected pg_ctl failure after real start');
 const mock=t.mock.method(cp,'execFileSync',function(name,args,options){
  const result=execute(name,args,options);
  if(name==='pg_ctl'&&args.includes('start'))throw fault;
  return result;
 });
 syncBuiltinESMExports();
 try{
  await assert.rejects(startCluster(),error=>{
   assert.equal(error,fault);const info=error.foundationStartup;
   assert(info.cleanupConfirmed);assert(!fs.existsSync(info.directory));assert(!fs.existsSync(info.socket));
   assert.match(info.log,/ready to accept connections/);
   console.log(JSON.stringify({purpose:'REAL_SERVER_STARTED_BEFORE_COMMAND_FAILURE',...info}));return true;
  });
 }finally{mock.mock.restore();syncBuiltinESMExports();}
});

test('failed start without a postmaster identity does not authorize deletion',async t=>{
 const execute=cp.execFileSync,fault=Error('injected start failure before spawn');
 let info;
 const mock=t.mock.method(cp,'execFileSync',function(name,args,options){
  if(name==='pg_ctl'&&args.includes('start'))throw fault;
  return execute(name,args,options);
 });
 syncBuiltinESMExports();
 try{
  await assert.rejects(startCluster(),error=>{
   assert(error instanceof AggregateError);assert.equal(error.errors[0],fault);
   assert.match(error.errors[1].message,/identity unavailable/);
   info=error.foundationStartup;assert.equal(info.cleanupConfirmed,false);
   assert(fs.existsSync(info.directory));assert(fs.existsSync(info.socket));
   console.log(JSON.stringify({purpose:'MISSING_START_IDENTITY_RETAINS_DATA',...info}));return true;
  });
 }finally{
  mock.mock.restore();syncBuiltinESMExports();
  // This injected command never spawned a process; only its new fixture is ours.
  if(info){fs.rmSync(info.socket,{recursive:true});fs.rmSync(info.directory,{recursive:true});}
 }
});
