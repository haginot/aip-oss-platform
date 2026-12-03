import test from 'node:test';
import assert from 'node:assert/strict';
import {compareRuntimeRelocation} from '../../scripts/enterprise/runtime-relocation.mjs';
const fixture=()=>({packageRoot:'/old/takt',node:{path:'/pinned/node',sha256:'node'},dependencies:[{root:'/old/takt',name:'takt',manifest:{digest:'package'}},{root:'/shared/library',name:'library',manifest:{digest:'library'}}],managedCodex:{directory:'/old/sdk',manifest:{digest:'sdk'}}});
test('relocated runtime keeps original authority and allows only exact package and SDK movement',()=>{
 const old=fixture(),next=structuredClone(old);next.packageRoot='/new/takt';next.dependencies[0].root='/new/takt';next.managedCodex.directory='/new/sdk';
 const result=compareRuntimeRelocation(old,next);assert.equal(old.packageRoot,'/old/takt');assert.equal(result.package.to,'/new/takt');assert.notEqual(result.originalRuntimeSha256,result.executingRuntimeSha256);
});
test('node, dependency location/content, SDK content and missing executing package cannot be normalized away',()=>{
 for(const mutate of [x=>x.node.sha256='changed',x=>x.dependencies[1].root='/unreviewed/library',x=>x.dependencies[0].manifest.digest='changed',x=>x.managedCodex.manifest.digest='changed',x=>x.dependencies.shift(),x=>x.dependencies.push(structuredClone(x.dependencies[0]))]){
  const actual=fixture();mutate(actual);assert.throws(()=>compareRuntimeRelocation(fixture(),actual));
 }
});
