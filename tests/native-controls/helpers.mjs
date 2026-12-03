import assert from 'node:assert/strict';
import { after } from 'node:test';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { root, prepare, manifest, patchSources, hashFile, sha256, verifyUpstream, originalUpstream } from '../../scripts/native-controls/patch.mjs';
import {getProcessIdentity,isProcessAlive} from '../../node_modules/takt/dist/infra/task/process.js';

export const cache = join(root, '.native-controls-runtime');
const owner = `${process.pid}-${randomUUID()}`;
export const runtime = join(cache, `takt-${owner}`);
const ownedCopies = new Set(), children = new Set();
const copyIdentities=new Map();
export function identifyCopies(){for(const path of ownedCopies)if(fs.existsSync(path)&&!copyIdentities.has(path)){const st=fs.lstatSync(path);assert(st.isDirectory()&&!st.isSymbolicLink());copyIdentities.set(path,{dev:st.dev,ino:st.ino});}}
const lease = join(cache, 'runtime-fixture.lease');
let leased = false;
let leaseInode;
const ownerIdentity=getProcessIdentity(process.pid),observed=new Map();
function processTable(){
 return execFileSync('/bin/ps',['-axo','pid=,ppid=,pgid='],{encoding:'utf8'}).trim().split('\n')
  .map(line=>line.trim().split(/\s+/).map(Number)).map(([pid,parent,group])=>({pid,parent,group}));
}
function observeChildren(){
 const table=processTable(),owned=new Set([...children].map(c=>c.pid));
 for(let changed=true;changed;){changed=false;for(const p of table)if(owned.has(p.parent)&&!owned.has(p.pid)){owned.add(p.pid);changed=true;}}
 for(const p of table)if(owned.has(p.pid)){
  const identity=getProcessIdentity(p.pid);if(identity)observed.set(p.pid,{...p,identity});
 }
}
export function reserveRuntime(path) {
  fs.mkdirSync(cache, { recursive: true });
  if (!leased) {
    fs.mkdirSync(lease); // Unknown/stale owner is a fence, never silently reclaimed.
    assert(ownerIdentity,'fixture owner identity unavailable');
    leaseInode=fs.statSync(lease);
    put(join(lease, 'owner.json'), { pid: process.pid, owner, identity:ownerIdentity, dev:leaseInode.dev,ino:leaseInode.ino });
    leased = true;
  }
  const stat = fs.statfsSync(cache);
  assert(stat.bavail * stat.bsize >= (128 + 100) * 1024 ** 2,
    'runtime fixture requires 128 MiB free reserve plus 100 MiB clone forecast');
  assert(!fs.existsSync(path), 'fixture copy must be newly owned');
  ownedCopies.add(path);
  return path;
}
after(async () => {
  if (!leased) return;
  assert([...children].every(c => c.exitCode !== null || c.signalCode !== null),
    'fixture child not quiescent; retain copies and lease for diagnosis');
  observeChildren();
  for(const c of children){
    assert(c.outputClosed&&c.outputComplete,'complete fixture output must be durable before cleanup');
    try{process.kill(-c.pid,0);assert.fail('fixture process group still alive or reused');}catch(e){if(e.code!=='ESRCH')throw e;}
  }
  for(const p of observed.values())assert(!isProcessAlive(p.pid),'observed descendant alive or PID reused; retain runtime');
  const processes = execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });
  for (const path of ownedCopies) {
    assert(!processes.split('\n').some(line => Number(line.trim().split(/\s+/)[0]) !== process.pid && line.includes(path)),
      'runtime still referenced by a process; retain copies and lease');
  }
  const ls=fs.lstatSync(lease);assert.equal(ls.dev,leaseInode.dev);assert.equal(ls.ino,leaseInode.ino);assert(!ls.isSymbolicLink());
  assert.deepEqual(JSON.parse(fs.readFileSync(join(lease, 'owner.json'))),{pid:process.pid,owner,identity:ownerIdentity,dev:leaseInode.dev,ino:leaseInode.ino});
  for(const path of ownedCopies){assert(path.startsWith(cache+'/'),'copy escaped cache');if(fs.existsSync(path)){const st=fs.lstatSync(path);assert(!st.isSymbolicLink(),'replaced copy');assert.deepEqual({dev:st.dev,ino:st.ino},copyIdentities.get(path),'copy inode not owned');}}
  put(join(cache, `cleanup-${owner}.json`), { owner, identity:ownerIdentity, observed:[...observed.values()],
   children: [...children].map(c => ({ pid:c.pid, identity:c.identity, code:c.exitCode, signal:c.signalCode,outputs:c.outputs })), copies:[...ownedCopies], quiescent:true });
  for (const path of ownedCopies) fs.rmSync(path, { recursive:true, force:true });
  fs.rmSync(lease, { recursive:true });
});
export const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
export const put = (p, x) => {
  fs.mkdirSync(join(p, '..'), { recursive: true });
  fs.writeFileSync(p, typeof x === 'string' ? x : JSON.stringify(x, null, 2) + '\n');
};
export function verifyRuntime() {
  const source = originalUpstream();
  if (!fs.existsSync(runtime)) prepare(source, reserveRuntime(runtime));
  const originals = Object.fromEntries(['dist/features/web-ui/central-worker.js', 'dist/core/workflow/quality-gates/commandGateRunner.js', 'dist/infra/task/project-execution-lock.js']
    .map(name => [name, fs.readFileSync(join(source, name), 'utf8')]));
  const expected = { ...manifest.files, ...Object.fromEntries(Object.entries(patchSources(originals)).map(([k, v]) => [k, sha256(v)])) };
  for (const [file, hash] of Object.entries(expected)) assert.equal(hashFile(join(runtime, file)), hash, `Stale copied runtime: ${file}; remove disposable copy and prepare again`);
  identifyCopies();
  return expected;
}
export function fixture(name) {
  fs.mkdirSync(cache, { recursive: true });
  return fs.mkdtempSync(join(cache, name + '-'));
}
export async function until(label, inspect, ms = 12000) {
  const deadline = Date.now() + ms;
  do { const value = await inspect(); if (value) return value; await sleep(25); } while (Date.now() < deadline);
  throw new Error(label + ' timed out');
}
export function alive(pid) {
  try { return !execFileSync('/bin/ps', ['-p', String(pid), '-o', 'stat='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().startsWith('Z'); }
  catch (e) { if (e.status === 1) return false; throw e; }
}
export function isolatedEnv(base) {
  for (const p of ['home', 'global', 'tmp']) fs.mkdirSync(join(base, p), { recursive: true });
  return { PATH: process.env.PATH, HOME: join(base, 'home'), CFFIXED_USER_HOME: join(base, 'home'),
    TAKT_CONFIG_DIR: join(base, 'global'), TMPDIR: join(base, 'tmp'), TMP: join(base, 'tmp'), TEMP: join(base, 'tmp'),
    LANG: 'en_US.UTF-8', SHELL: '/bin/sh', TAKT_MOCK_SCENARIO: join(base, 'scenario.json') };
}
export function launch(file, args, env, cwd, nodeArgs = []) {
  identifyCopies();
  const outputRoot = env.TMPDIR ?? cache;
  assert.equal(fs.realpathSync(outputRoot), outputRoot, 'canonical fixture output directory required');
  const fds = {}, outputs = {};
  try {
    for (const name of ['stdout', 'stderr']) {
      const path = join(outputRoot, `output-${owner}-${randomUUID()}-${name}.log`);
      fds[name] = fs.openSync(path, 'wx', 0o600); outputs[name] = path;
    }
  } catch (error) {
    for (const fd of Object.values(fds)) { try { fs.closeSync(fd); } catch {} }
    for (const path of Object.values(outputs)) { try { fs.unlinkSync(path); } catch {} }
    throw error;
  }
  const child = spawn(process.execPath, [...nodeArgs, file, ...args], { env, cwd, detached:true, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child);
  child.identity=getProcessIdentity(child.pid);
  child.outputs=outputs;child.outputComplete=true;child.outputClosed=false;
  let bytes=0;
  observeChildren();
  const monitor=setInterval(observeChildren,40);monitor.unref();
  let output = '';
  for (const name of ['stdout','stderr']) child[name].on('data', x => {
   output = (output + x).slice(-131072);bytes+=x.length;
   if(bytes<=16*1024**2)fs.writeSync(fds[name],x);
   else {child.outputComplete=false;child.kill('SIGTERM');}
  });
  child.done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => {
     clearInterval(monitor);observeChildren();
     for(const fd of Object.values(fds)){fs.fsyncSync(fd);fs.closeSync(fd);}child.outputClosed=true;
     resolve({ code, signal, output,outputs:child.outputs,outputComplete:child.outputComplete });
    });
  });
  return child;
}
