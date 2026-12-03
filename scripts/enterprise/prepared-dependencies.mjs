// Bind every dependency entry exposed to the prepared project, including tools
// outside TAKT's declared dependency graph. No directory contents are copied.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {runtimeTree, digest} from '../native-controls/runtime-tree.mjs';

function dependencyIdentity(name,path){
  const target=fs.realpathSync(path);
  const st=fs.statSync(target);
  assert(st.isDirectory()||st.isFile(),'unsupported prepared dependency '+name);
  const files=st.isDirectory()?runtimeTree(target).entries.map(e=>({...e,
   mode:fs.lstatSync(join(target,e.path)).mode&0o777})):
   [{path:'',type:'file',sha256:digest(fs.readFileSync(target)),bytes:st.size,mode:st.mode&0o777}];
  // Empty directories and traversal permissions also affect module loading.
  function directories(path=''){
   for(const name of fs.readdirSync(join(target,path)).sort()){
    const child=path?path+'/'+name:name,stat=fs.lstatSync(join(target,child));
    if(stat.isDirectory()){files.push({path:child,type:'directory',mode:stat.mode&0o777});directories(child);}
   }
  }
  if(st.isDirectory())directories();
  files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  return {name,target,type:st.isDirectory()?'directory':'file',mode:st.mode&0o777,files};
}
export function preparedDependencies(root, runtime) {
 const modules=join(root,'node_modules');
 const entries=fs.readdirSync(modules).filter(name=>name!=='.bin').sort().map(name=>
  dependencyIdentity(name,name==='takt'?runtime:join(modules,name)));
 assert(entries.some(e=>e.name==='takt'),'prepared dependency set must expose TAKT');
 return {schemaVersion:1,purpose:'FRESH_PREPARED_DEPENDENCIES',entries};
}

// Only TAKT may move. Other package targets must remain exactly those bound by
// independent review; this verifier never reads the detached source project.
// Verifying content here is not itself authentication of the supplied manifest.
export function verifyDependencyTargets(runtime,expected){
 assert.equal(expected?.schemaVersion,1);assert.equal(expected.purpose,'FRESH_PREPARED_DEPENDENCIES');
 assert(Array.isArray(expected.entries)&&expected.entries.length>0,'missing dependency targets');
 const names=new Set(),links=[];
 for(const entry of expected.entries){
  assert(typeof entry.name==='string'&&entry.name.length&&!['.','..','.bin'].includes(entry.name)&&!/[\\/\0]/.test(entry.name),'invalid dependency name');
  assert(!names.has(entry.name),'duplicate dependency target');names.add(entry.name);
  const target=entry.name==='takt'?fs.realpathSync(runtime):entry.target;
  assert.deepEqual(dependencyIdentity(entry.name,target),{...entry,target},'prepared dependency target changed: '+entry.name);
  links.push({name:entry.name,target});
 }
 assert(names.has('takt'),'prepared dependency set must expose TAKT');
 return links;
}

export function verifyPreparedDependencies(root,runtime,expected) {
 assert.deepEqual(preparedDependencies(root,runtime),expected,'prepared dependency contents or resolution changed');
 return expected.entries.map(({name,target})=>({name,target}));
}
