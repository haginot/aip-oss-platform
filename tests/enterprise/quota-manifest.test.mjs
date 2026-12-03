import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {publishQuotaManifest,decodeQuotaManifest,quotaManifestLimits} from '../../scripts/enterprise/quota-manifest.mjs';
import {captureQuotaArchive,readQuotaArchive} from '../../scripts/enterprise/quota-archive.mjs';
import {createQuotaObjectStore} from '../../scripts/native-controls/quota-object.mjs';
import {provisionQuotaHeadAt,readAnchoredQuotaAt,reserveAnchoredQuotaAt} from '../../scripts/native-controls/quota-head.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex'),encode=v=>Buffer.from(JSON.stringify(v)+'\n');
function fixture(t){
 const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'quota-manifest-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const directory=join(root,'objects');fs.mkdirSync(directory);let writes=0;
 // Filesystem codec adapter. Production supplies the reserved immutable store.
 const store={publish(path,raw){if(fs.existsSync(path))assert.deepEqual(fs.readFileSync(path),raw);else {fs.writeFileSync(path,raw,{flag:'wx'});writes++;}},read(path,r){const raw=fs.readFileSync(path);assert.equal(raw.length,r.bytes);assert.equal(hash(raw),r.sha256);return raw;}};
 const read=(p,r)=>store.read(join(directory,p),r);
 const manifest={schemaVersion:1,purpose:'PUBLIC_QUOTA_COPY_NOT_RETIREMENT',binding:{executionId:'test'},source:{directory:'/source',sequence:1,head:null},claims:[],entries:[]};
 const seed=()=>{for(let n=0;n<1600;n++)manifest.claims.push({id:'claim-'+n,value:hash(String(n)).repeat(3)});};
 return {root,directory,store,read,manifest,seed,writes:()=>writes};
}
test('appended manifests reuse exact bounded parts and retain every old root without a root chain',t=>{
 const f=fixture(t);f.seed();const versions=[];let flatBytes=0;
 for(let n=0;n<12;n++){
  f.manifest.source.sequence=n+1;f.manifest.claims.push({id:'next-'+n,value:hash('next'+n)});
  const raw=encode(f.manifest),ref=publishQuotaManifest(f.manifest,f.directory,f.store,{chunked:true});
  flatBytes+=raw.length;fs.writeFileSync(join(f.root,'flat-'+n),raw);
  const root=JSON.parse(f.read(ref.path,ref));assert.equal(root.schemaVersion,2);assert(!('previous' in root));
  for(const refs of Object.values(root.parts))for(const r of refs)assert(r.bytes<=quotaManifestLimits.partBytes);
  versions.push({raw,ref,root});
 }
 for(const {raw,ref} of versions)assert.deepEqual(decodeQuotaManifest(f.read(ref.path,ref),f.read),raw);
 const firstParts=new Set(versions[0].root.parts.claims.map(r=>r.path));
 assert(versions.at(-1).root.parts.claims.filter(r=>firstParts.has(r.path)).length>=4);
 const storedBytes=fs.readdirSync(f.directory).reduce((n,p)=>n+fs.statSync(join(f.directory,p)).size,0);
 const allocatedBytes=fs.readdirSync(f.directory).reduce((n,p)=>n+fs.statSync(join(f.directory,p)).blocks*512,0);
 const flatAllocated=versions.reduce((n,_,i)=>n+fs.statSync(join(f.root,'flat-'+i)).blocks*512,0);
 assert(storedBytes<flatBytes/2);assert(allocatedBytes<flatAllocated/2);
 const before=f.writes();assert.deepEqual(publishQuotaManifest(f.manifest,f.directory,f.store,{chunked:true}),versions.at(-1).ref);assert.equal(f.writes(),before);
 t.diagnostic(JSON.stringify({snapshots:versions.length,flatBytes,storedBytes,flatAllocated,allocatedBytes,uniqueObjects:before,scope:'manifest transport only, not whole-run forecast'}));
});
test('missing, corrupt or misdescribed parts refuse without writing or live fallback',t=>{
 const f=fixture(t);f.seed();const ref=publishQuotaManifest(f.manifest,f.directory,f.store,{chunked:true}),raw=f.read(ref.path,ref),original=JSON.parse(raw),before=f.writes();
 for(const mutate of [r=>r.parts.claims[0].path='../escape',r=>r.parts.claims[0].items++,r=>r.flat.sha256='0'.repeat(64),r=>r.flat.bytes=quotaManifestLimits.flatBytes+1,r=>r.parts.claims[0].bytes=quotaManifestLimits.partBytes+1,r=>r.header.schemaVersion=2,r=>r.parts.claims.reverse(),r=>r.parts.entries.push(...r.parts.claims)]){
  const root=structuredClone(original);mutate(root);assert.throws(()=>decodeQuotaManifest(encode(root),f.read));
 }
 for(const read of [()=>{throw Error('missing exact part');},()=>Buffer.from('corrupt')])assert.throws(()=>decodeQuotaManifest(raw,read));
 assert.equal(f.writes(),before);
});
test('legacy and small manifests retain flat bytes and existing size bound',t=>{
 const f=fixture(t),raw=encode(f.manifest);
 const small=publishQuotaManifest(f.manifest,f.directory,f.store,{chunked:true});assert.deepEqual(f.read(small.path,small),raw);
 f.seed();const legacy=publishQuotaManifest(f.manifest,f.directory,f.store);assert.deepEqual(f.read(legacy.path,legacy),encode(f.manifest));
 f.manifest.claims.push({value:'x'.repeat(quotaManifestLimits.flatBytes)});const before=f.writes();
 assert.throws(()=>publishQuotaManifest(f.manifest,f.directory,f.store,{chunked:true}),/extent/);assert.equal(f.writes(),before);
});
test('runtime-aware logical v3 uses v4 transport and cannot masquerade as historical v2',t=>{
 const f=fixture(t);f.seed();f.manifest.schemaVersion=3;
 const ref=publishQuotaManifest(f.manifest,f.directory,f.store,{chunked:true}),raw=f.read(ref.path,ref),root=JSON.parse(raw);
 assert.equal(root.schemaVersion,4);assert.equal(root.header.schemaVersion,3);
 assert.deepEqual(decodeQuotaManifest(raw,f.read),encode(f.manifest));
 root.schemaVersion=2;assert.throws(()=>decodeQuotaManifest(encode(root),f.read));
});
test('archive transport dispatch preserves exact object lookup and binding checks',t=>{
 const f=fixture(t),sourceDirectory=join(f.root,'source');fs.mkdirSync(sourceDirectory);
 const raw=Buffer.from('shared payload'),claims=[];
 // Explicit source-authority adapter; the archive performs actual byte reads.
 for(let n=0;n<400;n++){
  const path=join(sourceDirectory,'payload-'+n+'.json'),id='object-'+n;fs.writeFileSync(path,raw);
  claims.push({id,kind:'bytes',class:'provider',scope:'public',iteration:1,phase:1,object:{path,pathSha256:hash(path),contentBytes:raw.length,contentSha256:hash(raw)}});
  claims.push({id:id+':SEALED',kind:'object-state',grantId:id,state:'SEALED'});
 }
 const binding={executionId:'test'},state={sequence:800,previous:null,claims};
 const ref=captureQuotaArchive({binding,sourceDirectory,destinationDirectory:f.directory,sourceRead:()=>state,sourceStore:f.store,destinationStore:f.store,chunkedManifest:true});
 const root=f.read(ref.path,ref);assert.equal(JSON.parse(root).schemaVersion,2);
 const reader=readQuotaArchive(root,ref.sha256,binding,f.read);assert.equal(reader.manifest.entries.length,400);
 for(const e of reader.manifest.entries)assert.deepEqual(reader.read(e.original,e),raw);
 assert.throws(()=>readQuotaArchive(root,ref.sha256,{executionId:'foreign'},()=>assert.fail('wrong binding read a part')),/binding/);
 assert.throws(()=>readQuotaArchive(root,'0'.repeat(64),binding,f.read),/manifest changed/);
 fs.renameSync(sourceDirectory,sourceDirectory+'.unavailable');
 assert.deepEqual(readQuotaArchive(root,ref.sha256,binding,f.read).read(reader.manifest.entries[0].original,reader.manifest.entries[0]),raw);
});
test('manifest parts use real anchored reservations and interrupted publication stays charged',t=>{
 for(const fail of [false,true]){
  const f=fixture(t);f.seed();
  for(const n of ['claims','head'])fs.mkdirSync(join(f.root,n),{mode:0o700});
  const external=join(f.root,'external'),genesis={profileSha256:'a'.repeat(64)};
  provisionQuotaHeadAt(external,genesis);
  const args=[external,genesis,join(f.root,'claims'),join(f.root,'head'),{executionId:'manifest-test',...genesis}];
  const read=()=>readAnchoredQuotaAt(...args);let written=0;
  const store=createQuotaObjectStore({read,authorize:()=>({class:'diagnostic',iteration:1}),reserve:c=>{
   if(c.object)assert(!fs.existsSync(c.object.path),'reservation precedes object write');
   const result=reserveAnchoredQuotaAt(...args,c);
   if(c.state==='WRITING'&&++written===2&&fail)throw Error('interrupted part publication');
   return result;
  }});
  if(fail){
   assert.throws(()=>publishQuotaManifest(f.manifest,f.directory,store,{chunked:true}),/interrupted/);
   const before=read();assert.equal(before.claims.at(-1).state,'WRITING');
   assert(before.claims.filter(c=>c.object).reduce((n,c)=>n+c.bytes,0)>0);
   assert.throws(()=>publishQuotaManifest(f.manifest,f.directory,store,{chunked:true}),/incomplete or failed/);
   assert.deepEqual(read(),before);
   for(const n of fs.readdirSync(f.directory))assert(Array.isArray(JSON.parse(fs.readFileSync(join(f.directory,n)))),'no completed root published');
  }else{
   const ref=publishQuotaManifest(f.manifest,f.directory,store,{chunked:true}),before=read();
   assert.deepEqual(decodeQuotaManifest(store.read(join(f.directory,ref.path),ref),(p,r)=>store.read(join(f.directory,p),r)),encode(f.manifest));
   assert.deepEqual(publishQuotaManifest(f.manifest,f.directory,store,{chunked:true}),ref);assert.deepEqual(read(),before);
   assert.equal(before.claims.filter(c=>c.state==='SEALED').length,fs.readdirSync(f.directory).length);
  }
 }
});
