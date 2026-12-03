import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {ownedSuiteOutput,validateOwnedSuiteOutput} from '../../scripts/enterprise/gate-execution.mjs';
import {calibrationSuiteOutput} from '../../scripts/enterprise/retention-calibration.mjs';
const support=new URL('./ENT-201-public-read-support.mjs',import.meta.url).href;
function fixture(t){const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'ent201-owned-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;}
function importSupport(root,env){
 const script=join(root,'import.mjs');fs.writeFileSync(script,`import {output} from ${JSON.stringify(support)};console.log('OWNED_OUTPUT='+output);`);
 const childEnv={...process.env,...env};delete childEnv.NODE_TEST_CONTEXT;
 if(!env.ENTERPRISE_SUITE_OUTPUT){delete childEnv.ENTERPRISE_SUITE_OUTPUT;delete childEnv.ENTERPRISE_SUITE_OWNER;}
 return spawnSync(process.execPath,['--test','--test-concurrency=1','--test-reporter=tap',script],{cwd:root,env:childEnv,encoding:'utf8',timeout:30000});
}
test('both current supervising producers admit ENT-201 from a nested release cwd with isolated output',t=>{
 const root=fixture(t),outputs=[];
 for(const [n,producer] of [ownedSuiteOutput,calibrationSuiteOutput].entries()){
  const unit=join(root,'suite-'+n);fs.mkdirSync(unit);const env=producer(unit);outputs.push(env.ENTERPRISE_SUITE_OUTPUT);
  const nested=join(env.ENTERPRISE_SUITE_OUTPUT,'working');fs.mkdirSync(nested);
  const result=importSupport(nested,env);assert.equal(result.error,undefined);assert.equal(result.status,0,result.stdout+result.stderr);
  assert(fs.statSync(join(env.ENTERPRISE_SUITE_OUTPUT,'profiles')).isDirectory());assert.equal(validateOwnedSuiteOutput(env),env.ENTERPRISE_SUITE_OUTPUT);
 }
 assert.notEqual(outputs[0],outputs[1]);
});
test('arbitrary absolute, historical, traversal, cross-suite and symlink outputs refuse',t=>{
 const root=fixture(t),unit=join(root,'suite');fs.mkdirSync(unit);const env=ownedSuiteOutput(unit);
 for(const path of [root,'/Users/haginota/.takt/state/projects/old/supervision/20261027-takeover/artifacts',env.ENTERPRISE_SUITE_OUTPUT+'/../artifacts','relative/artifacts']){
  assert.throws(()=>validateOwnedSuiteOutput({...env,ENTERPRISE_SUITE_OUTPUT:path}));
 }
 assert.throws(()=>validateOwnedSuiteOutput({ENTERPRISE_SUITE_OUTPUT:root}),/contract/);
 const other=join(root,'other');fs.mkdirSync(other);const second=ownedSuiteOutput(other);
 assert.throws(()=>validateOwnedSuiteOutput({...env,ENTERPRISE_SUITE_OUTPUT:second.ENTERPRISE_SUITE_OUTPUT}),/differs/);
 const result=importSupport(root,{ENTERPRISE_SUITE_OUTPUT:root,ENTERPRISE_SUITE_OWNER:''});assert.equal(result.status,1);assert(!fs.existsSync(join(root,'profiles')));
 const real=join(unit,'retained');fs.renameSync(env.ENTERPRISE_SUITE_OUTPUT,real);fs.symlinkSync(real,env.ENTERPRISE_SUITE_OUTPUT);
 assert.throws(()=>validateOwnedSuiteOutput(env),/symlink/);
 const alias=join(root,'alias');fs.symlinkSync(unit,alias);assert.throws(()=>ownedSuiteOutput(alias),/symlink/);
});
test('standalone ENT-201 uses owned temporary output and removes it automatically',t=>{
 const result=importSupport(fixture(t),{});assert.equal(result.status,0,result.stdout+result.stderr);
 const output=result.stdout.match(/OWNED_OUTPUT=([^\r\n]+)/)?.[1];assert(output);assert(!fs.existsSync(output));
});
