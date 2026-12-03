import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {prepareEngineeringExport,publishEngineeringExport,readEngineeringExport,reconstructHostHarness} from '../../scripts/enterprise/engineering-export.mjs';
import {hostRelocation} from '../../scripts/enterprise/host-relocation.mjs';
import {qualificationBinding,nativeFiles} from '../../scripts/enterprise/native-qualification.mjs';
import {coordinationSources} from '../native-controls/fixture-coordination.mjs';
import {capacityPolicyDigest} from '../../scripts/enterprise/capacity-policy.mjs';
import {resolve} from 'node:path';
import {readOperatorAuthority} from '../../scripts/enterprise/operator-authority.mjs';
import {encode} from '../../scripts/enterprise/product-transaction.mjs';
import {hash,snapshot} from '../../scripts/enterprise/evidence.mjs';

test('terminal export requires explicit run identity and cannot fall back to an active task',async()=>{
 for(const id of [undefined,'','../run','run/child'])await assert.rejects(()=>prepareEngineeringExport('/absent','/absent',{}, {},'/absent',id),/explicit original terminal run required/);
 assert.throws(()=>readOperatorAuthority('0'.repeat(64),'/caller/controlled'),/overrides forbidden/);
 assert.throws(()=>readOperatorAuthority('../foreign'),/input did not match/);
});
test('existing export is never replaced and readback failure is read-only',t=>{
 const root=fs.mkdtempSync(join(tmpdir(),'engineering-export-'));t.after(()=>fs.rmSync(root,{recursive:true}));
 const bytes=encode({schemaVersion:1,purpose:'FRESH_ENGINEERING_AUTHORITY_EXPORT',entries:[]});fs.writeFileSync(join(root,'export.json'),bytes);fs.writeFileSync(join(root,'unknown'),'keep');
 const before=snapshot(root,['export.json','unknown']);
 assert.throws(()=>publishEngineeringExport(root,{files:new Map()}),/already exists/);
 assert.throws(()=>readEngineeringExport(root,'0'.repeat(64)),/manifest changed/);
 assert.throws(()=>readEngineeringExport(root,hash(bytes)),/file set changed/);
 assert.deepEqual(snapshot(root,['export.json','unknown']),before);
});

test('authenticated coordinated harness roundtrip rejects missing, changed, duplicate and override requests; history stays explicit',()=>{
 const root=resolve(import.meta.dirname,'../..'),read=p=>fs.readFileSync(join(root,p));
 const manifest={schemaVersion:1,purpose:'FRESH_ENTRY_RELEASE_SOURCE',sourceProject:root,
  files:[...nativeFiles,...coordinationSources].map(path=>({path,bytes:read(path).length,sha256:hash(read(path))})),
  runtimeManifestSha256:'r',upstreamManifestSha256:'u',preparationRecipeSha256:'p',bootstrapExecutables:{node:{target:process.execPath}},
  gateToolchain:{},preparedDependencies:{},executingRuntime:{packageRoot:'/reviewed-runtime',managedCodex:{}},directoryRuntime:{purpose:'IMMUTABLE_SYSTEM_DIRECTORY_RUNTIME'}};
 const spec={schemaVersion:2,purpose:'OPERATOR_NATIVE_QUALIFICATION_REQUEST',caseId:'volume-cleanup',runtime:'/reviewed-runtime',capacityPolicySha256:capacityPolicyDigest(2),
  binding:qualificationBinding(manifest),exportReservation:{root:'/owned-proof',bytes:128*1024**2},retainedPaths:['/retained'],liveDomains:[{path:'/engineering',bytes:576*1024**2}]};
 const generated=hostRelocation(spec.caseId,root,'/owned-proof/case',read,{spec,manifest});
 const proof={caseId:spec.caseId,execution:{argv:[process.execPath,'--test',generated.path]},harness:[...generated.files].map(([path,raw])=>({path:'case/'+path,bytes:raw.length,sha256:hash(raw)}))};
 const proofs=new Map([...generated.files].map(([p,b])=>['case/'+p,b]));
 const reconstruct=(p=proof,m=manifest,store=proofs)=>reconstructHostHarness(p,m,read,path=>store.get(path));
 assert.deepEqual(reconstruct().files,generated.files);
 assert.equal(generated.files.get('volume-original.mjs').toString().replace("import { fixture } from './fixture-location.mjs';","import { fixture } from './helpers.mjs';"),read('tests/native-controls/volume.mjs').toString());
 assert.throws(()=>reconstruct({...proof,harness:proof.harness.filter(e=>!e.path.endsWith('request.json'))}),/request required/);
 const request=proof.harness.find(e=>e.path.endsWith('request.json'));
 assert.throws(()=>reconstruct({...proof,harness:[...proof.harness,request]}),/request required/);
 assert.throws(()=>reconstruct(proof,manifest,new Map([...proofs,[request.path,Buffer.from('changed')]])));
 for(const mutate of [s=>{s.binding.sourceManifestSha256='changed';},s=>{s.readerOverride=true;},s=>{s.runtime='/foreign';},
  s=>{s.exportReservation.root='/elsewhere';},s=>{s.schemaVersion=3;},s=>{s.exportReservation.bytes++;},s=>{s.liveDomains[0].bytes=20*1024**3;}]){
  const changed=structuredClone(spec);mutate(changed);const raw=encode(changed),store=new Map([...proofs,[request.path,raw]]);
  const changedProof={...proof,harness:proof.harness.map(e=>e===request?{...e,bytes:raw.length,sha256:hash(raw)}:e)};
  assert.throws(()=>reconstruct(changedProof,manifest,store));
 }
 const oldManifest={...manifest,files:manifest.files.filter(e=>!coordinationSources.includes(e.path))};
 const oldGenerated=hostRelocation(spec.caseId,root,'/owned-proof/case',read);
 const oldProof={...proof,harness:[...oldGenerated.files].map(([path,raw])=>({path:'case/'+path,bytes:raw.length,sha256:hash(raw)}))};
 assert.deepEqual(reconstruct(oldProof,oldManifest).files,oldGenerated.files);
 assert.throws(()=>reconstruct(oldProof,manifest),/request required/);
 const v1={...spec,schemaVersion:1,exportReservation:{root:'/owned-proof',bytes:80*1024**2}};delete v1.runtime;delete v1.capacityPolicySha256;
 assert(hostRelocation(spec.caseId,root,'/owned-proof/case',read,{spec:v1,manifest}).files.has('request.json'));
 v1.exportReservation.bytes=128*1024**2;assert.throws(()=>hostRelocation(spec.caseId,root,'/owned-proof/case',read,{spec:v1,manifest}),/reservation bound/);
 assert.throws(()=>readEngineeringExport('/absent','0'.repeat(64),{read:()=>null}),/overrides forbidden/);
});
