import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {providerToolchain,verifyProviderToolchain} from '../../scripts/enterprise/provider-toolchain.mjs';
import {releaseSource} from '../../scripts/enterprise/release-source.mjs';
import {runtimeTree} from '../../scripts/native-controls/runtime-tree.mjs';
import {envVarNameFromPath} from '../../node_modules/takt/dist/infra/config/env/config-env-overrides.js';
import {runSuiteProcess} from '../../scripts/enterprise/suite-process.mjs';
import {prepareFreshRuntime} from '../../scripts/native-controls/fresh-runtime.mjs';
import {runtime as candidateRuntime,reserveRuntime,identifyCopies} from '../native-controls/helpers.mjs';
const root=resolve(import.meta.dirname,'../..'),key=envVarNameFromPath('codex_cli_path');
const managed=()=>{const directory=fs.realpathSync(join(process.env.HOME,'.takt/codex/sdk'));return {managedCodex:{directory,manifest:runtimeTree(directory)}};};
function override(t,path){const previous=process.env[key];process.env[key]=path;t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;});}
test('release source binds the actual selected provider executable separately from the managed SDK',()=>{
 try{prepareFreshRuntime(reserveRuntime(candidateRuntime));}finally{identifyCopies();}
 const manifest=releaseSource(root,fs.realpathSync(candidateRuntime));
 assert.deepEqual(manifest.providerToolchain,providerToolchain(manifest.executingRuntime));
});
test('actual SDK resolution and selected CLI version command use the bound executable',async t=>{
 const runtime=managed(),expected=providerToolchain(runtime);
 assert.equal(expected.sdk.version,'0.162.1');assert.equal(expected.executable.sha256.length,64);
 assert.deepEqual(verifyProviderToolchain(expected,runtime),expected);
 const directory=fs.mkdtempSync(join(tmpdir(),'provider-version-'));let quiescent=false;
 t.after(()=>{if(quiescent)fs.rmSync(directory,{recursive:true,force:true});});
 const result=await runSuiteProcess({argv:[expected.executable.target,'--version'],cwd:directory,
  env:{HOME:directory,TMPDIR:directory,PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8'},
  stdout:'pipe',stderr:'pipe',captureLimit:65536,timeoutMs:10000,recheck:async()=>{verifyProviderToolchain(expected,runtime);}});
 quiescent=result.supervision.cleanupConfirmed;
 assert.equal(result.status,0,result.stderr);assert.equal(result.error,null);assert(quiescent);
 assert.match(result.stdout,/codex/i);
});
test('changed actual CLI override and missing or changed SDK binding are refused',t=>{
 const runtime=managed(),expected=providerToolchain(runtime);override(t,'/usr/bin/true');
 assert.throws(()=>verifyProviderToolchain(expected,runtime),/provider executable/);
 assert.throws(()=>verifyProviderToolchain(undefined,runtime),/binding missing/);
 const changed=structuredClone(runtime);changed.managedCodex.manifest.digest='0'.repeat(64);
 assert.throws(()=>providerToolchain(changed),/SDK changed before/);
});
test('configured executable content, permissions and disappearance are rechecked without execution',t=>{
 const directory=fs.mkdtempSync(join(tmpdir(),'provider-binding-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const path=join(directory,'selected');fs.copyFileSync('/usr/bin/true',path);fs.chmodSync(path,0o700);override(t,path);
 const runtime=managed(),expected=providerToolchain(runtime),raw=fs.readFileSync(path);
 fs.appendFileSync(path,'changed');assert.throws(()=>verifyProviderToolchain(expected,runtime),/provider executable/);
 fs.writeFileSync(path,raw);fs.chmodSync(path,0o600);assert.throws(()=>verifyProviderToolchain(expected,runtime),/executable/);
 fs.unlinkSync(path);assert.throws(()=>verifyProviderToolchain(expected,runtime),/exist/);
});
test('actual managed-default resolution in an isolated HOME binds SDK PATH helpers',async t=>{
 const directory=fs.mkdtempSync(join(tmpdir(),'provider-default-'));let quiescent=false;
 t.after(()=>{if(quiescent)fs.rmSync(directory,{recursive:true,force:true});});
 fs.mkdirSync(join(directory,'.takt'));
 const runtime=managed();
 const code=`import {providerToolchain} from './scripts/enterprise/provider-toolchain.mjs';
 import {runtimeTree} from './scripts/native-controls/runtime-tree.mjs';
 const directory=process.argv[1],p=providerToolchain({managedCodex:{directory,manifest:runtimeTree(directory)}});
 console.log(JSON.stringify({selection:p.selection,executable:p.executable,pathDirectories:p.pathDirectories.map(p=>p.target)}));`;
 const result=await runSuiteProcess({argv:[process.execPath,'--input-type=module','-e',code,runtime.managedCodex.directory],cwd:root,
  env:{HOME:directory,TMPDIR:directory,PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8'},
  stdout:'pipe',stderr:'pipe',captureLimit:65536,timeoutMs:15000,recheck:async()=>{}});
 quiescent=result.supervision.cleanupConfirmed;
 assert.equal(result.status,0,result.stderr);assert.equal(result.error,null);assert(quiescent);
 const selected=JSON.parse(result.stdout);assert.equal(selected.selection,'managed-default');
 assert(selected.executable.target.startsWith(runtime.managedCodex.directory+'/'));
 assert(selected.pathDirectories.length>0);assert(selected.pathDirectories.every(p=>p.startsWith(runtime.managedCodex.directory+'/')));
});
test('CLI selection changed during resolution is refused',t=>{
 const runtime=managed();override(t,'/usr/bin/true');
 const access=fs.accessSync;let reads=0;
 fs.accessSync=function(path,...args){
  const result=access.call(fs,path,...args);
  if(path==='/usr/bin/true'&&++reads===1)process.env[key]='/usr/bin/false';
  return result;
 };
 try{assert.throws(()=>providerToolchain(runtime),/selection changed during/);assert.equal(reads,1);}
 finally{fs.accessSync=access;}
});

// Every oracle and readonly run gets a new process and an empty trace cache.
// No source resolver, SDK, fs operation or runtime module is replaced by a seam.
test('fresh readonly selected config agrees with the actual runtime',async t=>{
 const directory=fs.mkdtempSync(join(tmpdir(),'readonly-config-')),owner=fs.lstatSync(directory);
 t.after(()=>{assert.equal(fs.lstatSync(directory).ino,owner.ino);fs.rmSync(directory,{recursive:true});});
 const configured='/usr/bin/true',sdk=managed().managedCodex.directory;
 const cases=[
  ['missing',undefined,{}],['empty','',{}],['null','null',{}],['default','language: en\nconcurrency: 1',{}],
  ['configured',`codex_cli_path: ${configured}`,{}],['trimmed',`codex_cli_path: "  ${configured}  "`,{}],
  ['home','codex_cli_path: ~/selected',{}],['home-only','codex_cli_path: ~',{}],
  ['missing-cli','codex_cli_path: /not-present-selected-codex',{}],['relative','codex_cli_path: codex',{}],
  ['empty-cli','codex_cli_path: ""',{}],['null-cli','codex_cli_path: null',{}],['numeric-cli','codex_cli_path: 42',{}],
  ['control-cli','codex_cli_path: "a\\u0001b"',{}],['directory-cli','codex_cli_path: /usr/bin',{}],
  ['not-executable','codex_cli_path: ~/plain',{}],['array','[]',{}],['scalar','string',{}],['malformed','x: [',{}],
  ['duplicate','language: en\nlanguage: ja',{}],['unknown','unexpected_key: true',{}],['forbidden','constructor: {}',{}],
  ['invalid-other','concurrency: -1',{}],['invalid-model','provider: opencode',{}],
  ['env-priority','codex_cli_path: /absent',{TAKT_CODEX_CLI_PATH:configured}],
  ['env-bypass-invalid','x: [',{TAKT_CODEX_CLI_PATH:configured}],['env-empty',undefined,{TAKT_CODEX_CLI_PATH:''}],
  ['env-home',undefined,{TAKT_CODEX_CLI_PATH:'~/selected'}],['env-relative',undefined,{TAKT_CODEX_CLI_PATH:'codex'}],
  ['env-missing',undefined,{TAKT_CODEX_CLI_PATH:'/not-present-selected-codex'}],
  ['env-number',undefined,{TAKT_CONCURRENCY:'2'}],['env-invalid-number',undefined,{TAKT_CONCURRENCY:'invalid'}],
  ['env-json',undefined,{TAKT_PROVIDER_OPTIONS:'{"codex":{"fast_mode":false}}'}],
  ['env-invalid-json',undefined,{TAKT_PROVIDER_OPTIONS:'{'}],
  ['env-parent','provider_options:\n  codex:\n    fast_mode: true',{TAKT_PROVIDER_OPTIONS:'{"codex":{"network_access":false}}'}],
  ['env-leaf','provider_options:\n  codex:\n    fast_mode: true',{TAKT_PROVIDER_OPTIONS_CODEX_FAST_MODE:'false'}],
  ['env-boolean-invalid',undefined,{TAKT_PROVIDER_OPTIONS_CODEX_FAST_MODE:'FALSE'}],
  ['removed',undefined,{TAKT_PROVIDER_OPTIONS_DEEPSEEK_HARNESS_PYTHON_PATH:'/unused'}],
  ['deprecated','assistant:\n  gherkin: true',{}],
  ['nested-unknown','logging:\n  invented: true',{}],
  ['explicit-config-directory',`codex_cli_path: ${configured}`,{}],
  ['scoped-config-directory',`codex_cli_path: ${configured}`,{}],
  ['snapshot', 'x: [',{}],['snapshot-default','x: [',{}],
  ['snapshot-env', 'x: [',{TAKT_CODEX_CLI_PATH:configured}],
  ['file-preferred','provider_options:\n  codex:\n    base_url: https://api.openai.com',{TAKT_PROVIDER_OPTIONS_CODEX_BASE_URL:'http://untrusted.example'}],
  ['forbidden-root-effort','provider_options:\n  deepseek_harness:\n    reasoning_effort: high',{}],
  ['nested-invalid-model','rate_limit_fallback:\n  switch_chain:\n    - provider: opencode',{}],
  ['nested-scalar','provider_options: invalid',{}],
  ['cached-selection',`codex_cli_path: ${configured}`,{}],
  ['cached-env',`codex_cli_path: ${configured}`,{TAKT_CODEX_CLI_PATH:'/usr/bin/false'}],
  ['sdk-default',undefined,{},true],['sdk-configured',`codex_cli_path: ${configured}`,{},true],
  ['sdk-env',undefined,{TAKT_CODEX_CLI_PATH:configured},true],
 ];
 const code=String.raw`
import fs from 'node:fs';import assert from 'node:assert/strict';import {join,dirname} from 'node:path';import {createRequire,syncBuiltinESMExports} from 'node:module';import {createHash} from 'node:crypto';
const [mode,sdk,toolchain,scenario]=process.argv.slice(1),root=process.cwd();
if(scenario.startsWith('cached')){
 // Explicit oracle preparation in admitted fixture scratch, not product
 // prewarming. Both processes load the real manager then change the file.
 const path=join(process.env.HOME,'.takt/config.yaml');fs.writeFileSync(path,'codex_cli_path: /usr/bin/true');
 const {GlobalConfigManager}=await import(root+'/node_modules/takt/dist/infra/config/global/globalConfigCore.js');GlobalConfigManager.getInstance().load();
 fs.writeFileSync(path,'codex_cli_path: /absent-after-cached-selection');
}
const snapshot=path=>fs.readdirSync(path).sort().map(name=>{const p=join(path,name),s=fs.lstatSync(p);return {name,dev:s.dev,ino:s.ino,mode:s.mode,bytes:s.size,mtimeMs:s.mtimeMs,ctimeMs:s.ctimeMs,sha256:s.isFile()?createHash('sha256').update(fs.readFileSync(p)).digest('hex'):null,children:s.isDirectory()?snapshot(p):undefined};});
const configBefore=snapshot(process.env.HOME),tmpBefore=snapshot(process.env.TMPDIR),methods={...fs},promises={...fs.promises};
const identity=p=>{const s=fs.lstatSync(p);return {dev:s.dev,ino:s.ino,bytes:s.size,blocks:s.blocks,mode:s.mode,mtimeMs:s.mtimeMs,ctimeMs:s.ctimeMs};};
const tempIdentityBefore=identity(process.env.TMPDIR);
let selected,error,binding;
const action=async()=>{
 if(mode==='oracle'){
  const {resolveCodexCliPath}=await import(root+'/node_modules/takt/dist/infra/config/global/globalConfigResolvers.js');selected=await scoped(resolveCodexCliPath);
  if(toolchain==='true'){
   const {runtimeTree}=await import(root+'/scripts/native-controls/runtime-tree.mjs');
   const {executableIdentity}=await import(root+'/scripts/enterprise/bootstrap-executables.mjs');
   const manifest=JSON.parse(fs.readFileSync(join(sdk,'node_modules/@openai/codex-sdk/package.json')));
   const entry=fs.realpathSync(join(sdk,'node_modules/@openai/codex-sdk',manifest.exports['.'].import));
   const {Codex}=createRequire(entry)(entry),exec=new Codex(selected?{codexPathOverride:selected}:{}).exec;
   binding={selection:selected?'configured-override':'managed-default',executable:executableIdentity(exec.executablePath),pathDirectories:exec.pathDirs.map(p=>({path:p,target:fs.realpathSync(p),mode:fs.statSync(p).mode&0o7777,manifest:runtimeTree(p)}))};
  }
 }else{
  const m=await import(root+'/scripts/enterprise/provider-toolchain.mjs');selected=await scoped(m.resolveReadonlyCodexCliPath);
  if(toolchain==='true'){const {runtimeTree}=await import(root+'/scripts/native-controls/runtime-tree.mjs');const p=m.providerToolchain({managedCodex:{directory:sdk,manifest:runtimeTree(sdk)}});binding={selection:p.selection,executable:p.executable,pathDirectories:p.pathDirectories};}
 }
};
async function scoped(resolve){
 if(scenario.startsWith('snapshot')){const {withConfigSnapshot}=await import(root+'/node_modules/takt/dist/infra/config/configSnapshot.js');return withConfigSnapshot({projectDir:root,global:scenario==='snapshot-default'?{}:{codexCliPath:'/usr/bin/false'}},resolve);}
 if(scenario==='scoped-config-directory'){const {withGlobalConfigDirOverride}=await import(root+'/node_modules/takt/dist/infra/config/paths.js');return withGlobalConfigDirOverride(join(process.env.HOME,'alternate'),resolve);}
 return resolve();
}
try{if(mode==='oracle')await action();else{
 const {captureStartupDiagnostic}=await import(root+'/scripts/enterprise/operator-calibration.mjs');
 // Unlike the V239 facade alone, this also refuses captured ESM mutators.
 const guarded=await captureStartupDiagnostic(join(process.env.TMPDIR,'never-published'),async()=>{syncBuiltinESMExports();await action();});if(guarded.error)throw guarded.error;
}}catch(e){error={name:e.name,message:e.message};}finally{syncBuiltinESMExports();}
assert.deepEqual(snapshot(process.env.HOME),configBefore);assert.deepEqual(snapshot(process.env.TMPDIR),tmpBefore);
assert(Object.entries(methods).every(([k,v])=>fs[k]===v));assert(Object.entries(promises).every(([k,v])=>fs.promises[k]===v));
if(mode==='readonly')assert.deepEqual(identity(process.env.TMPDIR),tempIdentityBefore);
console.log(JSON.stringify({selected:selected??null,error:error??null,binding:binding??null,configBefore,configAfter:snapshot(process.env.HOME),tmpBefore,tmpAfter:snapshot(process.env.TMPDIR),tempIdentity:{before:tempIdentityBefore,after:identity(process.env.TMPDIR)},fsRestored:true}));
`;
 for(const [name,yaml,overrides,toolchain=false]of cases)await t.test(name,()=>{
  const home=join(directory,name),tmp=join(directory,name+'-tmp');fs.mkdirSync(home);fs.mkdirSync(tmp);fs.mkdirSync(join(home,'.takt'));
  fs.symlinkSync(configured,join(home,'selected'));fs.writeFileSync(join(home,'plain'),'not executable');
  if(yaml!==undefined)fs.writeFileSync(join(home,'.takt/config.yaml'),yaml);
  const env={HOME:home,TMPDIR:tmp,PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8',...overrides};
  if(name==='explicit-config-directory'||name==='scoped-config-directory'){
   fs.mkdirSync(join(home,'alternate'));fs.writeFileSync(join(home,'alternate/config.yaml'),'codex_cli_path: /usr/bin/false');
   if(name==='explicit-config-directory')env.TAKT_CONFIG_DIR=join(home,'alternate');
  }
  const results=[];
  for(const mode of ['oracle','readonly']){
   const argv=[process.execPath,'--input-type=module','-e',code,mode,sdk,String(toolchain),name],startedAt=new Date().toISOString();
   const r=spawnSync(argv[0],argv.slice(1),{cwd:root,env,timeout:30000,maxBuffer:2*1024**2}),finishedAt=new Date().toISOString();
   t.diagnostic(JSON.stringify({name,mode,argv,env,startedAt,finishedAt,status:r.status,signal:r.signal,error:r.error?.message??null,stdoutBase64:r.stdout?.toString('base64'),stderrBase64:r.stderr?.toString('base64')}));
   assert.equal(r.status,0,r.stderr?.toString());results.push(JSON.parse(r.stdout));
  }
  const comparable=results.map(({tempIdentity,...semantic})=>semantic);
  if(name.startsWith('cached')){
   assert.equal(comparable[1].selected,name==='cached-env'?'/usr/bin/false':'/usr/bin/true');
   for(const r of comparable){delete r.configBefore;delete r.configAfter;}
  }
  assert.deepEqual(comparable[1],comparable[0]);
 });
});
