// Read-only verification against the reviewed recipe's independently derived
// files. A self-consistent prepared.json/launch.json pair is not source authority.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {dirname,basename,join} from 'node:path';
import {hash,confined,snapshot} from './evidence.mjs';
const intentPath='evidence/fresh-release/preparation-intent.json';
const startPath='evidence/fresh-release/preparation-validation-started.json';
const resultPath='evidence/fresh-release/preparation-validation-result.json';
const preparedPath='evidence/fresh-release/prepared.json';
const launchPath='work/enterprise/fresh/launch.json';
const raw=(root,path)=>{const p=confined(root,path),st=fs.lstatSync(p);assert(st.isFile()&&st.nlink===1,'prepared regular file required');return fs.readFileSync(p);};
export function verifyPreparedProjection(root,files,prepared,launch,sourceManifestSha256,dependencyLinks,launchIntentRaw=null,launchRegistrationRaw=null){
 const stat=fs.statSync(root),parent=fs.statSync(dirname(root));
 const binding={sourceManifestSha256,review:launch.review,preparationRecipeSha256:prepared.preparationRecipeSha256,
  runtime:launch.runtime,runtimeDigest:prepared.runtimeDigest};
 const links=Object.fromEntries(dependencyLinks.map(e=>['node_modules/'+e.name,e.target]));
 const intent=raw(root,intentPath);
 assert.deepEqual(JSON.parse(intent),{schemaVersion:1,purpose:'FRESH_PREPARATION_FILES',destination:root,
  parent:{dev:parent.dev,ino:parent.ino},binding,files:Object.fromEntries([...files].map(([p,b])=>[p,hash(b)])),
  links,stage:{dev:stat.dev,ino:stat.ino}},'prepared intent differs from reviewed recipe');
 assert.deepEqual(JSON.parse(raw(root,startPath)),{purpose:'PREPARATION_VALIDATION_STARTED_NOT_APPROVAL',binding});
 const result=JSON.parse(raw(root,resultPath));
 assert.equal(result.status,0);assert.equal(result.signal,null);assert.equal(result.error,null);
 assert.equal(result.capture?.complete,true);assert.equal(result.supervision?.cleanupConfirmed,true);
 const expected=new Map(files);
 for(const path of [intentPath,startPath,resultPath]){assert(!expected.has(path),'recipe includes generated authority');expected.set(path,raw(root,path));}
 for(const [path,bytes] of expected)assert.deepEqual(raw(root,path),bytes,'prepared source differs: '+path);
 const entries=[...expected].map(([path,bytes])=>({path,sha256:hash(bytes),bytes:bytes.length})).sort((a,b)=>a.path.localeCompare(b.path,'en'));
 assert.deepEqual(prepared.files,entries,'prepared manifest differs from reviewed file set');
 assert.deepEqual(prepared.destination,{path:root,dev:stat.dev,ino:stat.ino});
 assert.deepEqual(prepared.dependencyLinks,dependencyLinks,'prepared dependency links differ');
 assert.deepEqual(fs.readdirSync(join(root,'node_modules')).sort(),dependencyLinks.map(e=>e.name).sort());
 for(const e of dependencyLinks){
  const path=join(root,'node_modules',e.name);assert(fs.lstatSync(path).isSymbolicLink(),'prepared dependency must remain a link');
  assert.equal(fs.readlinkSync(path),e.target);assert.equal(fs.realpathSync(path),e.target);
 }
 const generated=[preparedPath,launchPath];
 if(launchIntentRaw!==null){
  assert.deepEqual(raw(root,'evidence/fresh-launch-intent.json'),launchIntentRaw,'changed in-flight launch intent');
  generated.push('evidence/fresh-launch-intent.json');
 }
 if(launchRegistrationRaw!==null){
  assert(launchIntentRaw!==null,'registration requires an owned launch intent');
  assert.deepEqual(raw(root,'evidence/fresh-launch-registration.json'),launchRegistrationRaw,'changed in-flight launch registration');
  generated.push('evidence/fresh-launch-registration.json');
 }
 const observed=snapshot(root,fs.readdirSync(root).filter(p=>p!=='node_modules')).entries.filter(e=>!generated.includes(e.path));
 assert.deepEqual(observed,entries,'unexpected prepared project files');
 const preparedRaw=raw(root,preparedPath),launchRaw=raw(root,launchPath);
 assert.deepEqual(JSON.parse(preparedRaw),prepared);assert.deepEqual(JSON.parse(launchRaw),launch);
 assert.equal(hash(preparedRaw),launch.preparedManifestSha256);
 const seal=JSON.parse(raw(dirname(root),basename(root)+'.preparation-seal.json'));
 assert.deepEqual(seal,{purpose:'EXACT_PREPARATION_SEAL',intentSha256:hash(intent),files:{
  [preparedPath]:preparedRaw.toString('base64'),[launchPath]:launchRaw.toString('base64')}});
 return true;
}
