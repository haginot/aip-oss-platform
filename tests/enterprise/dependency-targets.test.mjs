import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {preparedDependencies,verifyPreparedDependencies,verifyDependencyTargets} from '../../scripts/enterprise/prepared-dependencies.mjs';
function fixture(t){
 const free=fs.statfsSync(tmpdir());assert(free.bavail*free.bsize>=128*1024**2+65536,'128 MiB reserve');
 const root=fs.mkdtempSync(join(tmpdir(),'dependency-targets-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const project=join(root,'original'),runtime=join(root,'runtime'),tool=join(root,'tool');
 for(const p of [join(project,'node_modules'),runtime,tool])fs.mkdirSync(p,{recursive:true});
 fs.writeFileSync(join(runtime,'index.js'),'export default 1;');
 fs.writeFileSync(join(tool,'index.js'),'export default 2;');
 fs.symlinkSync(runtime,join(project,'node_modules/takt'));fs.symlinkSync(tool,join(project,'node_modules/tool'));
 return {root,project,runtime,tool,expected:preparedDependencies(project,runtime)};
}
test('exact dependency targets verify after original source disappears and TAKT moves',t=>{
 const f=fixture(t),moved=join(f.root,'relocated-runtime');
 fs.renameSync(f.runtime,moved);fs.renameSync(f.project,join(f.root,'detached'));
 assert.throws(()=>verifyPreparedDependencies(f.project,moved,f.expected),/ENOENT/);
 assert.deepEqual(verifyDependencyTargets(moved,f.expected),[{name:'takt',target:moved},{name:'tool',target:f.tool}]);
});
test('changed runtime, dependency bytes, modes and new files remain rejected after source removal',t=>{
 for(const change of ['runtime','bytes','mode','added']){
  const f=fixture(t);fs.renameSync(f.project,join(f.root,'detached'));
  if(change==='runtime')fs.writeFileSync(join(f.runtime,'index.js'),'changed');
  if(change==='bytes')fs.writeFileSync(join(f.tool,'index.js'),'changed');
  if(change==='mode')fs.chmodSync(join(f.tool,'index.js'),0o700);
  if(change==='added')fs.writeFileSync(join(f.tool,'extra.js'),'new');
  assert.throws(()=>verifyDependencyTargets(f.runtime,f.expected),/dependency target changed/);
 }
});
test('ambiguous names, path escape and absent pinned target fail closed',t=>{
 const f=fixture(t);
 const duplicate=structuredClone(f.expected);duplicate.entries.push(duplicate.entries[0]);
 assert.throws(()=>verifyDependencyTargets(f.runtime,duplicate),/duplicate/);
 const escape=structuredClone(f.expected);escape.entries[0].name='../takt';
 assert.throws(()=>verifyDependencyTargets(f.runtime,escape),/invalid dependency name/);
 fs.renameSync(f.tool,join(f.root,'missing-tool'));
 assert.throws(()=>verifyDependencyTargets(f.runtime,f.expected),/ENOENT/);
});
