import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {preparationStore} from '../../scripts/enterprise/preparation-store.mjs';
import {verifyPreparedProjection} from '../../scripts/enterprise/prepared-projection.mjs';
import {hash} from '../../scripts/enterprise/evidence.mjs';
import {encode} from '../../scripts/enterprise/product-transaction.mjs';

async function fixture(t){
 const parent=fs.mkdtempSync(join(tmpdir(),'prepared-projection-'));
 t.after(()=>fs.rmSync(parent,{recursive:true,force:true}));
 const root=join(parent,'new-project'),runtime=join(parent,'runtime');fs.mkdirSync(runtime);
 const files=new Map([['src/app.txt',Buffer.from('reviewed source\n')]]),dependencyLinks=[{name:'takt',target:runtime}];
 const sourceSha=hash('fixture source manifest'),review={purpose:'ISOLATED_FIXTURE_NOT_APPROVAL'};
 const binding={sourceManifestSha256:sourceSha,review,preparationRecipeSha256:hash('recipe'),runtime,runtimeDigest:hash('runtime')};
 let prepared,launch;
 await preparationStore(root,binding,files,dependencyLinks,async lease=>{
  await lease.validate();
  // Storage-contract fixture only. This is not an actual reviewer or compiler.
  await lease.recordValidation({status:0,signal:null,error:null,stdout:'fixture',stderr:'',capture:{complete:true},supervision:{cleanupConfirmed:true}});
  const state=await lease.check(),st=fs.statSync(lease.stage);
  prepared={schemaVersion:2,purpose:'FRESH_PREPARED_NOT_REGISTERED',releaseSourceManifestSha256:sourceSha,review,
   preparationRecipeSha256:binding.preparationRecipeSha256,runtime,runtimeDigest:binding.runtimeDigest,
   destination:{path:root,dev:st.dev,ino:st.ino},dependencyLinks,files:state.files.sort((a,b)=>a.path.localeCompare(b.path,'en'))};
  launch={schemaVersion:2,purpose:'FRESH_REGULAR_ENTERPRISE_LAUNCH',review,runtime,preparedManifestSha256:hash(encode(prepared))};
  await lease.commit(new Map([['evidence/fresh-release/prepared.json',encode(prepared)],['work/enterprise/fresh/launch.json',encode(launch)]]));
 });
 return {root,files,prepared,launch,sourceSha,dependencyLinks};
}
const verify=f=>verifyPreparedProjection(f.root,f.files,f.prepared,f.launch,f.sourceSha,f.dependencyLinks);
test('prepared projection verifies reviewed files, exact links and seal without changing them',async t=>{
 const f=await fixture(t),file=join(f.root,'evidence/fresh-release/prepared.json'),before=fs.statSync(file);
 assert(verify(f));const after=fs.statSync(file);assert.equal(before.mtimeMs,after.mtimeMs);assert.equal(before.ino,after.ino);
});
test('self-consistent replacement of source and all local manifests cannot replace reviewed source authority',async t=>{
 const f=await fixture(t),changed=Buffer.from('unreviewed source\n');
 fs.writeFileSync(join(f.root,'src/app.txt'),changed);
 const intentPath='evidence/fresh-release/preparation-intent.json',intent=JSON.parse(fs.readFileSync(join(f.root,intentPath)));
 intent.files['src/app.txt']=hash(changed);const intentRaw=encode(intent);fs.writeFileSync(join(f.root,intentPath),intentRaw);
 for(const entry of f.prepared.files){
  const bytes=entry.path==='src/app.txt'?changed:entry.path===intentPath?intentRaw:null;
  if(bytes){entry.sha256=hash(bytes);entry.bytes=bytes.length;}
 }
 const preparedRaw=encode(f.prepared);f.launch.preparedManifestSha256=hash(preparedRaw);const launchRaw=encode(f.launch);
 fs.writeFileSync(join(f.root,'evidence/fresh-release/prepared.json'),preparedRaw);
 fs.writeFileSync(join(f.root,'work/enterprise/fresh/launch.json'),launchRaw);
 fs.writeFileSync(f.root+'.preparation-seal.json',encode({purpose:'EXACT_PREPARATION_SEAL',intentSha256:hash(intentRaw),files:{
  'evidence/fresh-release/prepared.json':preparedRaw.toString('base64'),'work/enterprise/fresh/launch.json':launchRaw.toString('base64')}}));
 assert.throws(()=>verify(f),/reviewed recipe/);
});
test('unknown project files and altered external seal are rejected',async t=>{
 const f=await fixture(t);fs.writeFileSync(join(f.root,'unknown.js'),'unreviewed');assert.throws(()=>verify(f),/unexpected prepared/);
 fs.unlinkSync(join(f.root,'unknown.js'));fs.writeFileSync(f.root+'.preparation-seal.json','{}');assert.throws(()=>verify(f));
});
test('in-flight verification permits only the exact owned launch intent',async t=>{
 const f=await fixture(t),path=join(f.root,'evidence/fresh-launch-intent.json'),raw=Buffer.from('isolated owned intent');
 fs.writeFileSync(path,raw);
 assert.throws(()=>verify(f),/unexpected prepared/);
 const check=value=>verifyPreparedProjection(f.root,f.files,f.prepared,f.launch,f.sourceSha,f.dependencyLinks,value);
 assert(check(raw));
 assert.throws(()=>check(Buffer.from('other intent')),/changed in-flight/);
 fs.writeFileSync(join(f.root,'evidence/other.json'),'extra');assert.throws(()=>check(raw),/unexpected prepared/);
 fs.unlinkSync(join(f.root,'evidence/other.json'));fs.writeFileSync(path,'replacement');
 assert.throws(()=>check(raw),/changed in-flight/);
});
test('in-flight registration is excluded only with exact owned bytes and a launch intent',async t=>{
 const f=await fixture(t),intent=Buffer.from('isolated intent'),registration=Buffer.from('isolated registration');
 const path=join(f.root,'evidence/fresh-launch-registration.json');
 fs.writeFileSync(join(f.root,'evidence/fresh-launch-intent.json'),intent);fs.writeFileSync(path,registration);
 const check=(i,r)=>verifyPreparedProjection(f.root,f.files,f.prepared,f.launch,f.sourceSha,f.dependencyLinks,i,r);
 assert.throws(()=>check(intent,null),/unexpected prepared/);
 assert.throws(()=>check(null,registration),/registration requires/);
 assert(check(intent,registration));
 assert.throws(()=>check(intent,Buffer.from('foreign')),/changed in-flight launch registration/);
 fs.linkSync(path,join(f.root,'alias'));assert.throws(()=>check(intent,registration),/regular file/);
});
