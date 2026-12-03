// Exact executable resolution for preparation, not a claim that all dynamic
// libraries or arbitrary future product commands have been authenticated.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {isAbsolute,join,normalize} from 'node:path';
import {hash} from './evidence.mjs';
import {dynamicLibraryClosure,pythonStandardLibrary} from './executable-closure.mjs';

export function executableIdentity(path){
 assert(typeof path==='string'&&isAbsolute(path)&&normalize(path)===path&&!path.includes('\0'),'noncanonical executable path');
 const target=fs.realpathSync(path),fd=fs.openSync(target,'r');
 try{
  const before=fs.fstatSync(fd);
  assert(before.isFile()&&(before.mode&0o111),'executable must be a regular executable file');
  fs.accessSync(path,fs.constants.X_OK);
  const raw=fs.readFileSync(fd),after=fs.fstatSync(fd),current=fs.statSync(path);
  for(const key of ['dev','ino','size','mode','mtimeMs','ctimeMs']){
   assert.equal(before[key],after[key],'executable changed while reading');
   assert.equal(before[key],current[key],'executable replaced while reading');
  }
  assert.equal(fs.realpathSync(path),target,'executable resolution changed while reading');
  return {path,target,bytes:raw.length,mode:before.mode&0o7777,sha256:hash(raw)};
 }finally{fs.closeSync(fd);}
}

export function resolveExecutable(name,searchPath){
 assert(/^[a-zA-Z0-9._-]+$/.test(name),'invalid executable name');
 assert(typeof searchPath==='string'&&searchPath.length,'executable PATH missing');
 const directories=searchPath.split(':');
 for(const path of directories)assert(isAbsolute(path)&&normalize(path)===path&&!path.includes('\0'),'relative or empty executable PATH entry');
 for(const directory of directories){
  const path=join(directory,name);
  try{fs.accessSync(path,fs.constants.X_OK);}catch(e){if(['ENOENT','EACCES','ENOTDIR'].includes(e.code))continue;throw e;}
  return executableIdentity(path);
 }
 throw Error('bootstrap '+name+' executable missing');
}
export const resolveBootstrapPython=searchPath=>resolveExecutable('python3',searchPath);

export function legacyBootstrapExecutables(){
 const searchPath=process.env.PATH;
 return {schemaVersion:2,purpose:'FRESH_BOOTSTRAP_EXECUTABLES',searchPath,
  node:executableIdentity(process.execPath),python:resolveBootstrapPython(searchPath),shell:executableIdentity('/bin/sh'),
  bash:resolveExecutable('bash',searchPath),ps:executableIdentity('/bin/ps'),
  ...(process.platform==='darwin'?{sysctl:executableIdentity('/usr/sbin/sysctl'),sandbox:executableIdentity('/usr/bin/sandbox-exec')}:{})};
}

// Version 2 remains readable as a historical binding, but does not authorize
// current writers. Current manifests include the actual PATH Node and loaders.
export function bootstrapExecutables(){
 assert.equal(process.platform,'darwin','reviewed executable closure requires Darwin');
 const legacy=legacyBootstrapExecutables();
 const pathNode=resolveExecutable('node',legacy.searchPath);
 const entries={node:legacy.node,pathNode,python:legacy.python,shell:legacy.shell,bash:legacy.bash,
  ps:legacy.ps,sysctl:legacy.sysctl,sandbox:legacy.sandbox};
 return {...legacy,schemaVersion:3,pathNode,
  dynamicLibraries:dynamicLibraryClosure(Object.values(entries).map(e=>e.path)),
  pythonLibrary:pythonStandardLibrary(legacy.python.target)};
}

export function verifyBootstrapExecutables(expected){
 let actual;
 try{actual=bootstrapExecutables();}
 catch(error){throw new Error('bootstrap executable contents, permissions or resolution changed',{cause:error});}
 assert.deepEqual(actual,expected,'bootstrap executable contents, permissions or resolution changed');
 return expected;
}
export function verifyLegacyPinnedExecutables(expected){
 assert.equal(expected?.schemaVersion,2);assert.equal(expected.purpose,'FRESH_BOOTSTRAP_EXECUTABLES');
 for(const [key,value] of Object.entries(expected)){
  if(['schemaVersion','purpose','searchPath'].includes(key))continue;
  assert.deepEqual(executableIdentity(value.path),value,'pinned executable changed: '+key);
 }
 assert.equal(fs.realpathSync(process.execPath),expected.node.target,'executing Node differs from reviewed Node');
 return expected;
}

export function verifyPinnedExecutables(expected){
 assert.equal(expected?.schemaVersion,3,'current writer requires version-3 executable closure');
 assert.equal(expected.purpose,'FRESH_BOOTSTRAP_EXECUTABLES');
 const keys=['node','pathNode','python','shell','bash','ps','sysctl','sandbox'];
 assert.deepEqual(Object.keys(expected).sort(),['schemaVersion','purpose','searchPath','dynamicLibraries','pythonLibrary',...keys].sort(),'unknown executable binding fields');
 for(const key of keys)assert.deepEqual(executableIdentity(expected[key].path),expected[key],'pinned executable changed: '+key);
 assert.deepEqual(resolveExecutable('node',expected.searchPath),expected.pathNode,'reviewed PATH Node changed');
 assert.deepEqual(resolveExecutable('python3',expected.searchPath),expected.python,'reviewed PATH Python changed');
 assert.deepEqual(resolveExecutable('bash',expected.searchPath),expected.bash,'reviewed PATH Bash changed');
 assert.deepEqual(dynamicLibraryClosure(keys.map(k=>expected[k].path)),expected.dynamicLibraries,'pinned dynamic library changed');
 assert.deepEqual(pythonStandardLibrary(expected.python.target),expected.pythonLibrary,'pinned Python standard library changed');
 assert.equal(fs.realpathSync(process.execPath),expected.node.target,'executing Node differs from reviewed Node');
 return expected;
}

// The compiler needs the genuine HOME registry, not central writer ownership or
// preload/search-path variables inherited from an arbitrary parent process.
export function preparationEnvironment(expected){
 verifyBootstrapExecutables(expected);
 const home=process.env.HOME;
 assert(home&&isAbsolute(home),'owned HOME required for preparation');
 assert(fs.statSync(join(home,'.takt')).isDirectory(),'owned HOME registry missing');
 // Nested mise must retain the verified PATH Python. Never inherit this selector.
 const env={PATH:expected.searchPath,HOME:home,LANG:'en_US.UTF-8',LC_ALL:'C',TZ:'UTC',MISE_PYTHON_VERSION:'system'};
 if(process.env.TMPDIR){assert(isAbsolute(process.env.TMPDIR),'absolute preparation TMPDIR required');env.TMPDIR=process.env.TMPDIR;}
 return env;
}
