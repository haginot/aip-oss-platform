import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {prepareFreshRuntime,verifyFreshRuntime} from '../../scripts/native-controls/fresh-runtime.mjs';
import {fixture,isolatedEnv,launch,reserveRuntime,runtime,identifyCopies} from './helpers.mjs';
import {withVolume,VolumeAttachRefusal} from './volume.mjs';
test('fresh full runtime and actual central worker bind imported package and HOME registry (mock provider)',{timeout:120000},async()=>{
 if(!fs.existsSync(runtime)){try{prepareFreshRuntime(reserveRuntime(runtime));}finally{identifyCopies();}}const before=verifyFreshRuntime(runtime);
 const base=fixture('fresh-http'),child=launch(join(import.meta.dirname,'fresh-runtime-fixture.mjs'),[fs.realpathSync(runtime),base],isolatedEnv(base),base);
 const result=await child.done;fs.writeFileSync(join(base,'runner.json'),JSON.stringify(result,null,2));
 fs.writeFileSync(join(base,'runtime-identity.json'),JSON.stringify({purpose:'MOCK_ENGINEERING_RUNTIME_NOT_ACCEPTANCE',
  candidateDigest:before.digest,candidateEntries:before.entries.length,
  recipe:JSON.parse(fs.readFileSync(join(runtime,'fresh-runtime-receipt.json')))},null,2));
 assert.equal(result.code,0,result.output);
 const proof=JSON.parse(fs.readFileSync(join(base,'fresh-runtime-result.json')));assert.equal(proof.status,'PASS_MOCK_CONTROL_ONLY');
 assert.equal(verifyFreshRuntime(runtime).digest,before.digest);
 console.log('Fresh mock central proof: '+join(base,'fresh-runtime-result.json'));
});
test('fresh runtime retains full HTTP crash history and exceeds 16 MiB filler in a real 64 MiB filesystem',{timeout:120000,skip:process.platform!=='darwin'},async t=>{
 if(!fs.existsSync(runtime)){try{prepareFreshRuntime(reserveRuntime(runtime));}finally{identifyCopies();}}
 const before=verifyFreshRuntime(runtime);
 try{await withVolume(async({base,mount,capacityBytes})=>{
  const child=launch(join(import.meta.dirname,'http-fixture.mjs'),[runtime,mount,join(base,'must-not-exist'),'fill-only'],isolatedEnv(mount),mount);
  const exit=await child.done;
  const result=fs.existsSync(join(mount,'http-result.json'))?JSON.parse(fs.readFileSync(join(mount,'http-result.json'))):null;
  fs.writeFileSync(join(base,'fresh-capacity-evidence.json'),JSON.stringify({purpose:'FRESH_NATIVE_CAPACITY_NOT_ENTERPRISE_APPROVAL',runtimeDigest:before.digest,capacityBytes,exit,result},null,2));
  console.log('Fresh full capacity evidence: '+join(base,'fresh-capacity-evidence.json'));
  assert.equal(exit.code,0,JSON.stringify({result,output:exit.output}));assert.equal(result.ok,true);
  assert(result.capacity.bytes>16*1024**2);assert(result.checks.some(c=>c.name==='recovery-control'&&c.status==='completed'));
  assert.equal(verifyFreshRuntime(runtime).digest,before.digest);
 });}catch(error){if(error instanceof VolumeAttachRefusal){t.skip('Fresh full capacity remains UNPROVEN: '+error.message);return;}throw error;}
});
