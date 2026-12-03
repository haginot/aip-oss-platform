import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {after,test} from 'node:test';
import {originalUpstream,verifyUpstream} from '../../scripts/native-controls/patch.mjs';
import {freshRuntimeSources} from '../../scripts/native-controls/fresh-runtime.mjs';
import {ownedRunner} from '../../scripts/native-controls/command-gate-runner.mjs';

const source=originalUpstream();
verifyUpstream(source);
const emitted=freshRuntimeSources(source);
const root=fs.mkdtempSync(join(tmpdir(),'takt-writer-upgrade-'));
after(()=>fs.rmSync(root,{recursive:true,force:true}));
function put(name,content){
 const path=join(root,name);fs.mkdirSync(dirname(path),{recursive:true});fs.writeFileSync(path,content);return path;
}
put('package.json',JSON.stringify({type:'module'}));
const privatePath='dist/shared/utils/private-file.js',atomicPath='dist/shared/utils/atomic-file.js';
for(const name of [privatePath,atomicPath,ownedRunner])put(name,emitted[name]);
put('dist/shared/utils/private-path-identity.js',fs.readFileSync(join(source,'dist/shared/utils/private-path-identity.js')));
put('dist/shared/utils/utf8.js',fs.readFileSync(join(source,'dist/shared/utils/utf8.js')));
put('dist/shared/utils/spawn.js',`export async function forceTerminateWindowsProcess(){throw Error('POSIX fixture only');}`);
// Deterministic fixture ports only; the actual emitted writer/runner code is
// imported unchanged. Writer tests delegate to the genuine owner write port.
put('dist/features/web-ui/occurrence-quota.mjs',`
export const quotaOwnerPerform=(p,c,o,a)=>globalThis.writerPort?globalThis.writerPort.perform(p,c,o,a):a();
export const quotaOwnerCreation=(p,o,a)=>globalThis.writerPort?globalThis.writerPort.create(p,o,a):a();
export function quotaRetainPreparationFailure(e){if(!globalThis.writerPort)return false;globalThis.writerPort.poison(e);return true;}
export function quotaGateCommand(c){globalThis.gate.events.push('charge');return c;}
export function quotaGateOutputStream(s){return s;}
export async function quotaGateFinished(r){
 globalThis.gate.events.push('finish-start');
 await new Promise(r=>setTimeout(r,30));
 globalThis.gate.events.push('finish-end');
 if(globalThis.gate.failFinish)throw Error('finish denied');
}
`);
put('dist/infra/task/native-gate-groups.mjs',`
import fs from 'node:fs';
export function registerProjectExecutionGate(pid){
 globalThis.gate.events.push('register');
 if(globalThis.gate.failRegister)throw Error('register denied');
 fs.writeFileSync(globalThis.gate.marker,String(pid),{flag:'wx'});
}
export async function waitForProjectExecutionGate(pid){
 globalThis.gate.events.push('wait-start');
 await new Promise(r=>setTimeout(r,30));
 globalThis.gate.events.push('wait-end');
 if(globalThis.gate.failWait)throw Error('wait denied');
}
`);
put('dist/core/workflow/quality-gates/native-gate-supervisor.mjs',`
import fs from 'node:fs';
const marker=process.env.GATE_MARKER;
const deadline=setTimeout(()=>process.exit(9),1500);
process.stdin.resume();
process.stdin.on('end',()=>process.exit(1));
process.on('disconnect',()=>process.exit(1));
process.on('message',m=>{
 if(m.type!=='start')return;
 if(!fs.existsSync(marker))process.exit(8);
 fs.writeFileSync(marker+'.started','yes');
 process.stdout.write('owned output');
 process.send({type:'gate-exit',code:0},()=>{clearTimeout(deadline);process.exit(0);});
});
process.send({type:'gate-ready'});
`);

const ownerURL=pathToFileURL(join(process.cwd(),'scripts/native-controls/owner-write.mjs')).href;
const prelude=`
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import * as privateFile from './${privatePath}';
import * as atomic from './${atomicPath}';
import {createOwnerWritePort} from ${JSON.stringify(ownerURL)};
const base=fs.mkdtempSync(join(${JSON.stringify(root)},'case-'));
const digest=s=>createHash('sha256').update(s).digest('hex');
const events=[],claims=[];
let deniedContent,denySeal=false;
const refusal=Error('quota denied');
const port=createOwnerWritePort({
 domains:{metadata:{path:base,device:fs.statSync(base).dev}},publicRoots:[],
 occurrence:()=>({iteration:1,phase:1}),read:()=>({claims,sequence:claims.length}),
 reserve:claim=>{
  if(claim.write&&claim.contentSha256===digest(deniedContent??'never denied'))throw refusal;
  if(denySeal&&claim.state==='SEALED')throw refusal;
  claims.push(claim);return {replayed:false};
 }
});
globalThis.writerPort={...port,
 perform(p,c,o,a){events.push({p,c,o,before:fs.existsSync(p)?(o==='directory'?'directory':fs.readFileSync(p,'utf8')):null});return port.perform(p,c,o,a);},
 create(p,o,a){events.push({p,c:'',o,creation:true,before:fs.existsSync(p)});return port.create(p,o,a);}
};
const leftovers=()=>fs.readdirSync(base).filter(n=>n.endsWith('.tmp'));
`;
let sequence=0;
function run(body){
 const script=put(`case-${++sequence}.mjs`,prelude+body);
 const result=spawnSync(process.execPath,[script],{encoding:'utf8',timeout:7000,maxBuffer:64*1024});
 assert.ifError(result.error);assert.equal(result.status,0,result.stderr||result.stdout);
}

test('every emitted JS parses without loading runtime dependencies',()=>{
 for(const [name,content] of Object.entries(emitted)){
  if(!/\.(mjs|js)$/.test(name))continue;
  const result=spawnSync(process.execPath,['--check','--input-type=module'],{input:content,encoding:'utf8',timeout:3000,maxBuffer:8192});
  assert.ifError(result.error);assert.equal(result.status,0,`${name}: ${result.stderr}`);
 }
});

test('recursive directories, temporary creation, initial and guarded replacement writes seal actual receipts',()=>run(`
 const dir=join(base,'nested','child');privateFile.ensurePrivateDirectory(dir);
 assert(fs.statSync(dir).isDirectory());
 const target=join(base,'target');
 assert.equal(privateFile.writePrivateFileWithModeGuarded(target,'initial',0o600,()=>{
  assert.equal(events.length,3);assert.equal(fs.readFileSync(events[1].p,'utf8'),'initial');
  port.healthy();return {publish:true,content:'replacement'};
 }),true);
 assert.equal(fs.readFileSync(target,'utf8'),'replacement');
 assert.deepEqual(events.slice(1).map(e=>[e.c,e.before]),[['',false],['initial',''],['replacement','initial']]);
 assert(events.slice(1).every(e=>e.p!==target&&e.p.endsWith('.tmp')));
 assert.equal(claims.filter(c=>c.write).length,4);
 assert.equal(claims.filter(c=>c.state==='SEALED').length,4);port.healthy();
 privateFile.writePrivateFileWithMode(target,'readonly',0o400);
 assert.equal(fs.readFileSync(target,'utf8'),'readonly');
 assert.equal(fs.statSync(target).mode&0o777,0o400);port.healthy();
 assert.deepEqual(leftovers(),[]);
 privateFile.appendPrivateFile(join(base,'append'),'one');privateFile.appendPrivateFile(join(base,'append'),'two');
 assert.equal(fs.readFileSync(join(base,'append'),'utf8'),'onetwo');port.healthy();
`));

test('guard replacement denial precedes truncation, retains forensic content and poisons owner',()=>run(`
 deniedContent='replacement';const target=join(base,'target');
 fs.writeFileSync(target,'old');
 assert.throws(()=>privateFile.writePrivateFileWithModeGuarded(target,'initial',0o600,()=>({publish:true,content:'replacement'})),e=>e===refusal);
 assert.equal(fs.readFileSync(target,'utf8'),'old');
 assert.equal(leftovers().length,1);assert.equal(fs.readFileSync(join(base,leftovers()[0]),'utf8'),'initial');
 assert.throws(()=>port.healthy(),e=>e===refusal);
 assert.throws(()=>privateFile.appendPrivateFile(join(base,'other'),'x'),e=>e===refusal);
 assert(!fs.existsSync(join(base,'other')));
`));

test('creation receipt failure retains empty temporary evidence; initial denial writes no content',()=>{
 run(`
  denySeal=true;
  assert.throws(()=>privateFile.writePrivateFile(join(base,'target'),'initial'),e=>e===refusal);
  assert.equal(leftovers().length,1);assert.equal(fs.statSync(join(base,leftovers()[0])).size,0);
  assert(!fs.existsSync(join(base,'target')));assert.throws(()=>port.healthy(),e=>e===refusal);
 `);
 run(`
  deniedContent='initial';
  assert.throws(()=>privateFile.writePrivateFile(join(base,'target'),'initial'),e=>e===refusal);
  assert.equal(leftovers().length,1);assert.equal(fs.statSync(join(base,leftovers()[0])).size,0);
  assert(!fs.existsSync(join(base,'target')));
 `);
});

test('guard veto cleans up; expected state and exclusive publication still prevent overwrites',()=>run(`
 const target=join(base,'target');fs.writeFileSync(target,'old');
 assert.equal(privateFile.writePrivateFileWithModeGuarded(target,'initial',0o600,()=>false),false);
 assert.equal(fs.readFileSync(target,'utf8'),'old');assert.deepEqual(leftovers(),[]);port.healthy();
 const expected=privateFile.readPrivateFileState(target).state;fs.writeFileSync(target,'changed');
 assert.throws(()=>privateFile.writePrivateFileWithModeExpected(target,'new',0o600,expected),/changed before publication/);
 assert.throws(()=>privateFile.writeNewPrivateFileWithMode(target,'new',0o600),/already exists/);
 assert.equal(fs.readFileSync(target,'utf8'),'changed');assert.equal(leftovers().length,1);
`));

test('unowned upstream failures still clean temporary files; no-follow append rejects symlinks',()=>run(`
 globalThis.writerPort=undefined;
 fs.mkdirSync(join(base,'directory'));
 assert.throws(()=>atomic.writeFileAtomic(join(base,'directory'),'content'));
 assert.deepEqual(leftovers(),[]);
 const target=join(base,'target');fs.writeFileSync(target,'old');
 assert.throws(()=>privateFile.writePrivateFileWithModeGuarded(target,'initial',0o600,()=>{throw Error('guard failed');}),/guard failed/);
 assert.deepEqual(leftovers(),[]);assert.equal(fs.readFileSync(target,'utf8'),'old');
 fs.symlinkSync(target,join(base,'alias'));
 assert.throws(()=>privateFile.appendPrivateFile(join(base,'alias'),'bad'));
 assert.equal(fs.readFileSync(target,'utf8'),'old');
`));

test('shared atomic writer charges the actual exclusive temporary write and retains failed publication',()=>{
 run(`
  const target=join(base,'target');atomic.writeFileAtomic(target,'content',0o400);
  assert.equal(events[0].before,null);assert.notEqual(events[0].p,target);
  assert.equal(events[0].c,'content');assert.equal(fs.readFileSync(target,'utf8'),'content');
  assert.equal(claims.filter(c=>c.state==='SEALED').length,1);port.healthy();assert.deepEqual(leftovers(),[]);
 `);
 run(`
  fs.mkdirSync(join(base,'directory'));
  assert.throws(()=>atomic.writeFileAtomic(join(base,'directory'),'content'));
  assert.equal(leftovers().length,1);assert.equal(fs.readFileSync(join(base,leftovers()[0]),'utf8'),'content');
  assert.throws(()=>port.healthy());
 `);
 run(`
  deniedContent='content';assert.throws(()=>atomic.writeFileAtomic(join(base,'target'),'content'),e=>e===refusal);
  assert.deepEqual(leftovers(),[]);assert(!fs.existsSync(join(base,'target')));
 `);
});

test('owned runner registers before start and awaits ownership and quota finalization, including failures',()=>{
 for(const failure of [undefined,'failRegister','failWait','failFinish'])run(`
  const {runBoundedCommand}=await import('./${ownedRunner}');
  const marker=join(base,'registered');globalThis.gate={marker,events:[],${failure?`${failure}:true`:''}};
  const result=await runBoundedCommand({command:'fixture',cwd:base,env:{...process.env,GATE_MARKER:marker},timeoutMs:2000});
  const e=globalThis.gate.events;
  assert.deepEqual(e,['charge','register','wait-start','wait-end','finish-start','finish-end']);
  assert.equal(fs.existsSync(marker+'.started'),${failure!=='failRegister'});
  assert.equal(result.exitCode,${failure?1:0});
  ${failure?'assert(result.error);':"assert.equal(result.stdout,'owned output');assert.equal(result.error,undefined);"}
 `);
});
