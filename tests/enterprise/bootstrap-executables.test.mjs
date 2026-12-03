import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {join,dirname} from 'node:path';
import {spawnSync} from 'node:child_process';
import {executableIdentity,resolveExecutable,resolveBootstrapPython,bootstrapExecutables,verifyBootstrapExecutables,preparationEnvironment,
 legacyBootstrapExecutables,verifyLegacyPinnedExecutables,verifyPinnedExecutables} from '../../scripts/enterprise/bootstrap-executables.mjs';
import {preparationStore} from '../../scripts/enterprise/preparation-store.mjs';
import {runSuiteProcess} from '../../scripts/enterprise/suite-process.mjs';

function fixture(t){const root=fs.mkdtempSync(join(os.tmpdir(),'bootstrap-executables-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;}
function setEnv(t,changes){
 const before={...process.env};
 for(const [k,v] of Object.entries(changes))if(v===undefined)delete process.env[k];else process.env[k]=v;
 t.after(()=>{for(const k of Object.keys(process.env))if(!(k in before))delete process.env[k];Object.assign(process.env,before);});
}
function executable(path,text='#!/bin/sh\nexit 77\n'){fs.writeFileSync(path,text,{mode:0o700});}

test('current writer binds actual library closure and refuses incomplete or altered manifests',()=>{
 const expected=bootstrapExecutables();assert.equal(expected.schemaVersion,3);
 assert(expected.dynamicLibraries.files.length>8);assert(expected.pythonLibrary.files.length>0);
 assert(expected.pythonLibrary.nativeExtensions.files.length>0);assert(expected.pathNode.sha256);
 verifyPinnedExecutables(expected);
 const library=structuredClone(expected);library.dynamicLibraries.files.at(-1).sha256='0'.repeat(64);
 assert.throws(()=>verifyPinnedExecutables(library),/dynamic library changed/);
 const python=structuredClone(expected);python.pythonLibrary.files.pop();
 assert.throws(()=>verifyPinnedExecutables(python),/standard library changed/);
 const missing=structuredClone(expected);delete missing.pathNode;
 assert.throws(()=>verifyPinnedExecutables(missing),/binding fields/);
 const legacy=legacyBootstrapExecutables();verifyLegacyPinnedExecutables(legacy);
 assert.throws(()=>verifyPinnedExecutables(legacy),/version-3/);
});

test('executable identities bind bytes, permissions and exact target without running them',t=>{
 const root=fixture(t),a=join(root,'a'),b=join(root,'b'),link=join(root,'python3');executable(a);executable(b);fs.symlinkSync(a,link);
 const before=executableIdentity(link);assert.equal(before.target,a);
 fs.unlinkSync(link);fs.symlinkSync(b,link);assert.notDeepEqual(executableIdentity(link),before);
 const next=executableIdentity(link);fs.chmodSync(b,0o500);assert.notDeepEqual(executableIdentity(link),next);
 fs.chmodSync(b,0o700);fs.writeFileSync(b,'#!/bin/sh\nexit 78\n');assert.notEqual(executableIdentity(link).sha256,before.sha256);
 fs.chmodSync(b,0o600);assert.throws(()=>executableIdentity(link),/executable/);
 assert.throws(()=>executableIdentity(root),/regular/);
 fs.unlinkSync(link);fs.symlinkSync(join(root,'missing'),link);assert.throws(()=>executableIdentity(link),/ENOENT/);
});

test('Python resolution rejects relative or empty PATH and follows executable precedence',t=>{
 const root=fixture(t),first=join(root,'first'),second=join(root,'second');fs.mkdirSync(first);fs.mkdirSync(second);
 executable(join(second,'python3'));
 assert.equal(resolveBootstrapPython(first+':'+second).target,join(second,'python3'));
 executable(join(first,'python3'));assert.equal(resolveBootstrapPython(first+':'+second).target,join(first,'python3'));
 for(const path of ['',':'+second,second+':','.:/'+second,'relative:'+second])assert.throws(()=>resolveBootstrapPython(path),/PATH/);
 fs.chmodSync(join(first,'python3'),0o600);assert.equal(resolveBootstrapPython(first+':'+second).target,join(second,'python3'));
 assert.throws(()=>resolveBootstrapPython(first),/missing/);
});

test('new PATH executable is refused before preparation writes or executing the replacement',async t=>{
 const root=fixture(t),bin=join(root,'bin');fs.mkdirSync(bin);setEnv(t,{PATH:bin+':'+process.env.PATH});
 const expected=bootstrapExecutables(),marker=join(root,'executed');
 executable(join(bin,'python3'),'#!/bin/sh\ntouch "'+marker+'"\n');
 const destination=join(root,'prepared'),before=fs.readdirSync(root);
 assert.throws(()=>verifyBootstrapExecutables(expected),/resolution changed/);
 await assert.rejects(preparationStore(destination,{},new Map(),[],()=>assert.fail('stale runtime admitted'),expected),/resolution changed/);
 assert.deepEqual(fs.readdirSync(root),before);assert(!fs.existsSync(marker));assert(!fs.existsSync(destination+'.preparing'));
});

test('missing or modified executable manifest refuses without writes',async t=>{
 const root=fixture(t),expected=bootstrapExecutables();
 for(const changed of [null,{}, {...expected,searchPath:expected.searchPath+':/bin'}, {...expected,node:{...expected.node,sha256:'0'.repeat(64)}}]){
  await assert.rejects(preparationStore(join(root,'prepared'),{},new Map(),[],()=>assert.fail('invalid binding'),changed),/resolution changed/);
  assert.deepEqual(fs.readdirSync(root),[]);
 }
});

test('preparation environment retains the real HOME registry and omits injection and owner variables',async t=>{
 const root=fixture(t),home=join(root,'home');fs.mkdirSync(join(home,'.takt'),{recursive:true});
 setEnv(t,{HOME:home,TMPDIR:root,NODE_OPTIONS:'--require=/must-not-load',PYTHONPATH:'/must-not-load',PYTHONHOME:'/must-not-load',ENV:'/must-not-load',BASH_ENV:'/must-not-load',TAKT_CONFIG_DIR:'/wrong-registry',TAKT_CENTRAL_OWNER_TOKEN:'private-fixture',DYLD_INSERT_LIBRARIES:'/must-not-load'});
 const expected=bootstrapExecutables(),env=preparationEnvironment(expected);
 assert.deepEqual(Object.keys(env).sort(),['HOME','LANG','LC_ALL','MISE_PYTHON_VERSION','PATH','TMPDIR','TZ']);assert.equal(env.HOME,home);
 assert.equal(env.MISE_PYTHON_VERSION,'system');
 const result=await runSuiteProcess({argv:[process.execPath,'-e','console.log(JSON.stringify({home:process.env.HOME,keys:Object.keys(process.env).filter(k=>/TAKT_|NODE_OPTIONS|PYTHON|DYLD_|BASH_ENV/.test(k))}))'],cwd:root,env,
  stdout:'pipe',stderr:'pipe',captureLimit:4096,timeoutMs:10000,recheck:async()=>verifyBootstrapExecutables(expected)});
 assert.equal(result.status,0,result.stderr);assert(result.supervision.cleanupConfirmed);
 assert.deepEqual(JSON.parse(result.stdout),{home,keys:['MISE_PYTHON_VERSION']});
 await preparationStore(join(root,'prepared'),{purpose:'ISOLATED_EXECUTABLE_TEST'},new Map(),[],async lease=>{await lease.check();},expected);
 assert(fs.existsSync(join(root,'prepared.preparing/evidence/fresh-release/preparation-intent.json')));
});

test('actual nested mise retains audited Python despite conflicting owned HOME selection',t=>{
 const root=fixture(t),home=join(root,'home'),project=join(root,'project');
 fs.mkdirSync(join(home,'.takt'),{recursive:true});fs.mkdirSync(join(home,'.config/mise'),{recursive:true});fs.mkdirSync(project);
 const homeConfig=join(home,'.config/mise/config.toml'),projectConfig=join(project,'mise.toml');
 fs.writeFileSync(homeConfig,'[tools]\npython = "3.12.12"\n');
 fs.writeFileSync(projectConfig,'[tools]\nnode = "22.23.3"\n');
 setEnv(t,{HOME:home,MISE_PYTHON_VERSION:'malicious-parent-selector'});
 const expected=bootstrapExecutables(),prepared=preparationEnvironment(expected);
 assert.equal(prepared.MISE_PYTHON_VERSION,'system');
 assert(expected.node.target.endsWith('/installs/node/22.23.3/bin/node'));
 const data=dirname(dirname(dirname(dirname(dirname(expected.node.target)))));
 const conflict=executableIdentity(join(data,'installs/python/3.12.12/bin/python3'));
 assert.notEqual(conflict.target,expected.python.target);
 const mise=resolveExecutable('mise',expected.searchPath);
 const env={...prepared,MISE_DATA_DIR:data,MISE_TRUSTED_CONFIG_PATHS:[homeConfig,projectConfig].join(':'),
  MISE_CACHE_DIR:join(home,'.cache/mise'),MISE_STATE_DIR:join(home,'.local/state/mise'),MISE_OFFLINE:'true',MISE_AUTO_INSTALL:'false'};
 const code=`const {spawnSync}=require('node:child_process');
 const p=spawnSync('python3',['-I','-S','-c','import os,sys,json; print(json.dumps(os.path.realpath(sys.executable)))'],{encoding:'utf8',timeout:5000});
 if(p.status!==0)throw Error(p.stderr||String(p.error));
 console.log(JSON.stringify({node:process.execPath,version:process.version,python:JSON.parse(p.stdout)}));`;
 const probe=environment=>{
  const child=spawnSync(mise.target,['exec','--','node','-e',code],{cwd:project,env:environment,encoding:'utf8',timeout:10000,maxBuffer:16384});
  assert.ifError(child.error);assert.equal(child.status,0,child.stderr);return JSON.parse(child.stdout);
 };
 const control={...env};delete control.MISE_PYTHON_VERSION;
 const old=probe(control),fixed=probe(env);
 assert.equal(old.python,conflict.target);
 assert.equal(fixed.python,expected.python.target);
 assert.deepEqual(executableIdentity(fixed.python),executableIdentity(expected.python.target));
 assert.equal(executableIdentity(fixed.python).sha256,expected.python.sha256);
 for(const result of [old,fixed]){assert.equal(result.node,expected.node.target);assert.equal(result.version,'v22.23.3');}
 verifyBootstrapExecutables(expected);
 t.diagnostic(JSON.stringify({control:old,prepared:fixed,pythonSha256:expected.python.sha256}));
});
