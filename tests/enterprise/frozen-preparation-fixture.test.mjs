import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {hash} from '../../scripts/enterprise/evidence.mjs';
import {preparationSourcePlan} from './evidence-fixture.mjs';

const source=resolve(import.meta.dirname,'../..');
const currentPath='work/enterprise/plan.json';
const manifestPath='work/enterprise/fresh-entry-design/historical/manifest.json';
const historyPath='work/enterprise/fresh-entry-design/historical/work/enterprise/plan.json';
const realManifest=fs.readFileSync(join(source,manifestPath));
const realHistory=fs.readFileSync(join(source,historyPath));
function put(root,path,raw){fs.mkdirSync(dirname(join(root,path)),{recursive:true});fs.writeFileSync(join(root,path),raw);}
function owned(t){
 const root=fs.mkdtempSync(join(tmpdir(),'frozen-plan-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 put(root,currentPath,JSON.stringify({entryMode:'fresh-project',historicalContracts:{path:manifestPath,sha256:hash(realManifest)}}));
 put(root,manifestPath,realManifest);put(root,historyPath,realHistory);return root;
}
function repin(root,mutate){
 const manifest=JSON.parse(realManifest);mutate(manifest.entries.find(e=>e.path===currentPath));
 const raw=JSON.stringify(manifest);put(root,manifestPath,raw);
 const current=JSON.parse(fs.readFileSync(join(root,currentPath)));current.historicalContracts.sha256=hash(raw);put(root,currentPath,JSON.stringify(current));
}
test('frozen fixture reader selects authenticated historical routing diagnosis without changing fresh current bytes',t=>{
 const root=owned(t),before=fs.readFileSync(join(root,currentPath));
 assert.equal(JSON.parse(before).preparationReview,undefined);
 const plan=preparationSourcePlan(root);
 assert.deepEqual(plan.preparationReview.routingDiagnosis,JSON.parse(realHistory).preparationReview.routingDiagnosis);
 assert.equal(hash(realHistory),'9f3efe7efab7d1ad1658ba4856ea74f80b373e911cf0029725009088f1ac18b4');
 assert.deepEqual(fs.readFileSync(join(root,currentPath)),before);
});
test('fresh misleading preparationReview cannot override authenticated history',t=>{
 const root=owned(t),current=JSON.parse(fs.readFileSync(join(root,currentPath)));
 current.preparationReview={routingDiagnosis:{sha256:'fabricated'}};put(root,currentPath,JSON.stringify(current));
 const before=fs.readFileSync(join(root,currentPath));
 assert.deepEqual(preparationSourcePlan(root).preparationReview,JSON.parse(realHistory).preparationReview);
 assert.deepEqual(fs.readFileSync(join(root,currentPath)),before);
});
for(const path of [manifestPath,historyPath])test('missing authenticated fixture file refuses: '+path,t=>{
 const root=owned(t);fs.unlinkSync(join(root,path));assert.throws(()=>preparationSourcePlan(root),/ENOENT/);
});
test('manifest hash mismatch refuses',t=>{
 const root=owned(t);fs.appendFileSync(join(root,manifestPath),' ');assert.throws(()=>preparationSourcePlan(root),/historical manifest hash/);
});
test('same-length historical byte tamper refuses',t=>{
 const root=owned(t),raw=Buffer.from(realHistory);raw[0]^=1;put(root,historyPath,raw);assert.throws(()=>preparationSourcePlan(root),/historical plan hash/);
});
test('historical truncation refuses',t=>{
 const root=owned(t);put(root,historyPath,realHistory.subarray(0,-1));assert.throws(()=>preparationSourcePlan(root),/historical plan length/);
});
test('repinned manifest cannot substitute original historical hash',t=>{
 const root=owned(t);repin(root,e=>{e.sha256='0'.repeat(64)});assert.throws(()=>preparationSourcePlan(root),/original historical plan hash/);
});
test('authenticated manifest length must match exact historical bytes',t=>{
 const root=owned(t);repin(root,e=>{e.bytes++});assert.throws(()=>preparationSourcePlan(root),/historical plan length/);
});
test('history with preparationReview removed cannot be substituted even with repinned manifest',t=>{
 const root=owned(t),plan=JSON.parse(realHistory);delete plan.preparationReview;const raw=JSON.stringify(plan);put(root,historyPath,raw);
 repin(root,e=>{e.sha256=hash(raw);e.bytes=Buffer.byteLength(raw)});assert.throws(()=>preparationSourcePlan(root),/original historical plan hash/);
});
test('legacy source remains supported and missing preparationReview fails closed',t=>{
 const root=owned(t);put(root,currentPath,realHistory);assert.deepEqual(preparationSourcePlan(root),JSON.parse(realHistory));
 put(root,currentPath,'{}');assert.throws(()=>preparationSourcePlan(root),/source preparationReview required/);
});
test('manifest path substitution and historical symlink escape refuse',t=>{
 const root=owned(t),current=JSON.parse(fs.readFileSync(join(root,currentPath)));
 current.historicalContracts.path='../manifest.json';put(root,currentPath,JSON.stringify(current));assert.throws(()=>preparationSourcePlan(root),/historical manifest path/);
 current.historicalContracts.path=manifestPath;put(root,currentPath,JSON.stringify(current));
 fs.unlinkSync(join(root,historyPath));fs.symlinkSync(join(source,historyPath),join(root,historyPath));assert.throws(()=>preparationSourcePlan(root),/symlink path escape/);
});
