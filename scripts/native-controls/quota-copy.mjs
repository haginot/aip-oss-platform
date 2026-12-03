// Owner-only copy into an explicitly reserved archive mount. The original
// anchored journal accounts for both stores; no second spending authority is
// created. Completion is preservation evidence, never retirement authority.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,basename} from 'node:path';
import {createHash} from 'node:crypto';
import {createQuotaObjectStore,assertSealedQuotaObjects} from './quota-object.mjs';
import {captureQuotaArchive,readQuotaArchive} from '../enterprise/quota-archive.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const encode=v=>Buffer.from(JSON.stringify(v)+'\n');
const inside=(p,root)=>p.startsWith(root+'/');
export function createQuotaCopy({binding,sourceDirectory,target,read,reserve,verifyTarget}){
 assert.notEqual(sourceDirectory,target.directory,'copy destination is source');
 assert(Number.isSafeInteger(target.bytes)&&target.bytes>0,'copy reservation bytes');
 const isCopy=c=>c.object&&inside(c.object.path,target.directory);
 function view(){
  const state=read(),ids=new Set(state.claims.filter(isCopy).map(c=>c.id));
  for(const c of state.claims.filter(isCopy))assert(c.class==='diagnostic'&&c.kind==='bytes','foreign copy allocation');
  return {state,claims:state.claims.filter(c=>!ids.has(c.id)&&!ids.has(c.grantId))};
 }
 function check(){
  verifyTarget();
  const st=fs.lstatSync(target.directory);
  assert(st.isDirectory()&&!st.isSymbolicLink()&&fs.realpathSync(target.directory)===target.directory,'copy directory alias');
  assert(st.uid===process.getuid()&&(st.mode&0o077)===0,'copy directory must be owner-only');
  const claims=read().claims.filter(isCopy),names=new Set(claims.flatMap(c=>[basename(c.object.path),'.'+c.object.pathSha256+'.quota-writing']));
  assert(fs.readdirSync(target.directory).every(n=>names.has(n)),'unclaimed copy output');
 }
 let iteration;
 const store=createQuotaObjectStore({read,authorize:path=>{
  check();assert.equal(join(target.directory,basename(path)),path,'copy path escape');
  assert.match(basename(path),/^(?:quota-copy-[a-f0-9]{64}(?:-result)?\.json|quota-terminal-[a-f0-9]{64}-(?:intent|result)\.json|quota-archive-[a-f0-9]{64}\.blob)$/);
  return {class:'diagnostic',iteration};
 },reserve:c=>{
  check();
  if(c.object){
   const spent=read().claims.filter(isCopy).reduce((n,c)=>n+c.bytes,0);
   assert(spent+c.bytes<=target.bytes,'copy destination reservation exhausted');
  }
  return reserve(c);
 }});
 const destination={read:store.read,publish(path,raw){
  const prior=read().claims.find(c=>c.object?.path===path);
  if(prior){assert.deepEqual(store.read(path,{bytes:raw.length,sha256:hash(raw)}),raw);return;}
  return store.publish(path,raw);
 }};
 const source=createQuotaObjectStore({read,authorize:path=>{
  const c=read().claims.find(c=>c.object?.path===path);assert(c&&!isCopy(c),'source copy grant absent');
  return {class:c.class,...(c.parentId?{parentId:c.parentId}:{})};
 }});
 const retained=path=>{
  const c=read().claims.find(c=>c.object?.path===path);assert(c,'copy record absent');
  return destination.read(path,{bytes:c.object.contentBytes,sha256:c.object.contentSha256});
 };
 function copy(readonly=false){
  check();assertSealedQuotaObjects(read());const initial=view();
  iteration=Math.max(1,...initial.claims.map(c=>c.iteration));
  const selection=hash(encode({binding,claims:initial.claims}));
  const anchorPath=join(target.directory,'quota-copy-'+selection+'.json');
  let anchor;
  if(read().claims.some(c=>c.object?.path===anchorPath))anchor=JSON.parse(retained(anchorPath));
  else{
   assert(!readonly,'copy anchor absent; readonly verification cannot publish');
   anchor={purpose:'QUOTA_COPY_SOURCE_ANCHOR',binding,selection,sequence:initial.state.sequence,head:initial.state.previous};
   destination.publish(anchorPath,encode(anchor));
  }
  assert.deepEqual(anchor.binding,binding);assert.equal(anchor.selection,selection);
  const snapshot=()=>{
   const now=view();assert.deepEqual(now.claims,initial.claims,'source changed during reserved copy');
   // The immutable source anchor fixes the original journal head. Only this
   // destination's own claims may be appended during an identical replay.
   assert.equal(hash(encode({binding,claims:now.claims})),anchor.selection);
   return {claims:now.claims,sequence:anchor.sequence,previous:anchor.head};
  };
  const resultPath=join(target.directory,'quota-copy-'+selection+'-result.json');
  let result;
  if(read().claims.some(c=>c.object?.path===resultPath))result=JSON.parse(retained(resultPath));
  else{
   assert(!readonly,'copy result absent; readonly verification cannot publish');
   const manifest=captureQuotaArchive({binding,sourceDirectory,destinationDirectory:target.directory,
    sourceRead:snapshot,sourceStore:source,destinationStore:destination,chunkedManifest:true});
   result={purpose:'QUOTA_COPY_COMPLETE_NOT_RETIREMENT',binding,selection,anchorSha256:hash(encode(anchor)),manifest};
   destination.publish(resultPath,encode(result));
  }
  assert.equal(result.purpose,'QUOTA_COPY_COMPLETE_NOT_RETIREMENT');assert.deepEqual(result.binding,binding);
  assert.equal(result.selection,selection);assert.equal(result.anchorSha256,hash(encode(anchor)));
  const ref=result.manifest,manifestRaw=destination.read(join(target.directory,ref.path),ref);
  const archive=readQuotaArchive(manifestRaw,ref.sha256,binding,(p,e)=>destination.read(join(target.directory,p),e));
  assert.equal(archive.manifest.source.sequence,anchor.sequence);assert.equal(archive.manifest.source.head,anchor.head);
  for(const e of archive.manifest.entries)archive.read(e.original,e);
  snapshot();check();return result;
 }
 const terminalPath=kind=>join(target.directory,'quota-terminal-'+hash(encode(binding))+'-'+kind+'.json');
 const intent={purpose:'QUOTA_TERMINAL_INTENT',binding};
 function readTerminal(){
  check();assert.deepEqual(JSON.parse(retained(terminalPath('intent'))),intent);
  const result=JSON.parse(retained(terminalPath('result')));
  assert.equal(result.purpose,'QUOTA_TERMINAL_PRESERVED_NOT_RELEASE');
  assert.deepEqual(result.binding,binding);assert.deepEqual(result.record.binding,binding);
  assert.equal(result.recordSha256,hash(encode(result.record)));
  assert.deepEqual(result.copy,copy(true),'terminal copy no longer covers current inputs');
  return result.record;
 }
 return {verify(){check();assertSealedQuotaObjects(read());},copy:()=>copy(),read:()=>copy(true),readTerminal,
  terminalReference(){
   // Derive this reference only after live authority and complete preservation
   // are verified. Independent readback must bind its exact bytes separately.
   readTerminal();
   const path=terminalPath('result'),raw=retained(path);
   return {schemaVersion:1,purpose:'QUOTA_TERMINAL_READBACK_REFERENCE_NOT_RELEASE',binding,
    terminal:{path:basename(path),bytes:raw.length,sha256:hash(raw)}};
  },
  beginTerminal(){
   check();assertSealedQuotaObjects(read());
   assert(!read().claims.some(c=>c.object?.path===terminalPath('intent')),'terminal preservation already started');
   iteration=Math.max(1,...view().claims.map(c=>c.iteration));
   destination.publish(terminalPath('intent'),encode(intent));
  },
  finishTerminal(record){
   assert.deepEqual(JSON.parse(retained(terminalPath('intent'))),intent);
   assert.deepEqual(record.binding,binding);
   assert(!read().claims.some(c=>c.object?.path===terminalPath('result')),'terminal preservation already completed');
   const result={purpose:'QUOTA_TERMINAL_PRESERVED_NOT_RELEASE',binding,record,recordSha256:hash(encode(record)),copy:copy()};
   destination.publish(terminalPath('result'),encode(result));
   assert.deepEqual(readTerminal(),record);
  },
 };
}
