import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {preparedDependencies,verifyPreparedDependencies} from '../../scripts/enterprise/prepared-dependencies.mjs';
import {preparationStore} from '../../scripts/enterprise/preparation-store.mjs';

function fixture(t){
 const root=fs.mkdtempSync(join(tmpdir(),'prepared-deps-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const project=join(root,'source'),runtime=join(root,'runtime'),tool=join(root,'tool');
 fs.mkdirSync(join(project,'node_modules'),{recursive:true});fs.mkdirSync(runtime);fs.mkdirSync(tool);
 fs.writeFileSync(join(runtime,'package.json'),'{"name":"takt","dependencies":{}}');
 fs.writeFileSync(join(tool,'exec.js'),'process.stdout.write("reviewed");\n');
 fs.symlinkSync(runtime,join(project,'node_modules/takt'));
 fs.symlinkSync(tool,join(project,'node_modules/undeclared-tool'));
 fs.writeFileSync(join(project,'node_modules/.package-lock.json'),'{}');
 return {root,project,runtime,tool};
}

test('all exposed dependencies survive preparation as reviewed links without copying target bytes',async t=>{
 const f=fixture(t),expected=preparedDependencies(f.project,f.runtime);
 const links=verifyPreparedDependencies(f.project,f.runtime,expected);
 const before=fs.statSync(join(f.tool,'exec.js'));
 await preparationStore(join(f.root,'prepared'),{purpose:'ISOLATED_DEPENDENCY_FIXTURE'},new Map(),links,async lease=>{
  assert.deepEqual(preparedDependencies(lease.stage,f.runtime),expected);
  assert(fs.lstatSync(join(lease.stage,'node_modules/undeclared-tool')).isSymbolicLink());
 });
 const after=fs.statSync(join(f.tool,'exec.js'));
 assert.equal(after.ino,before.ino);assert.equal(after.mtimeMs,before.mtimeMs);
 assert(expected.entries.some(e=>e.name==='.package-lock.json'));
});

test('undeclared executable changes, added packages and mode changes invalidate reviewed dependencies',async t=>{
 for(const change of ['bytes','mode','directory-mode','empty-directory','added','removed','resolution'])await t.test(change,t=>{
  const f=fixture(t);fs.mkdirSync(join(f.tool,'nested'));
  if(change==='directory-mode')fs.chmodSync(join(f.tool,'nested'),0o755);
  const expected=preparedDependencies(f.project,f.runtime);
  if(change==='bytes')fs.writeFileSync(join(f.tool,'exec.js'),'process.stdout.write("changed");');
  if(change==='mode')fs.chmodSync(join(f.tool,'exec.js'),0o700);
  if(change==='directory-mode')fs.chmodSync(join(f.tool,'nested'),0o700);
  if(change==='empty-directory')fs.mkdirSync(join(f.tool,'added'));
  if(change==='added')fs.mkdirSync(join(f.project,'node_modules/new-tool'));
  if(change==='removed')fs.unlinkSync(join(f.project,'node_modules/undeclared-tool'));
  if(change==='resolution'){
   const other=join(f.root,'replacement');fs.cpSync(f.tool,other,{recursive:true});
   fs.unlinkSync(join(f.project,'node_modules/undeclared-tool'));fs.symlinkSync(other,join(f.project,'node_modules/undeclared-tool'));
  }
  assert.throws(()=>verifyPreparedDependencies(f.project,f.runtime,expected),/prepared dependency/);
 });
});

test('scoped packages and internal links are bound; escaping and broken nested links fail closed',t=>{
 const f=fixture(t),scope=join(f.project,'node_modules/@scope');fs.mkdirSync(join(scope,'pkg'),{recursive:true});
 fs.writeFileSync(join(scope,'pkg/main.js'),'scoped');fs.symlinkSync('main.js',join(scope,'pkg/alias.js'));
 const expected=preparedDependencies(f.project,f.runtime);
 assert(verifyPreparedDependencies(f.project,f.runtime,expected));
 fs.writeFileSync(join(scope,'pkg/main.js'),'changed');
 assert.throws(()=>verifyPreparedDependencies(f.project,f.runtime,expected),/prepared dependency/);
 fs.symlinkSync(f.tool,join(scope,'outside'));
 assert.throws(()=>preparedDependencies(f.project,f.runtime),/escapes package/);
 fs.unlinkSync(join(scope,'outside'));fs.symlinkSync('missing',join(scope,'missing-link'));
 assert.throws(()=>preparedDependencies(f.project,f.runtime),/ENOENT/);
});

test('old release data without the full prepared dependency inventory cannot pass verification',t=>{
 const f=fixture(t);
 assert.throws(()=>verifyPreparedDependencies(f.project,f.runtime,undefined),/prepared dependency/);
});
