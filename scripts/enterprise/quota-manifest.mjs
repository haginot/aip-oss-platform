// Bounded transport: v2 carries historical v1; v4 carries runtime-aware v3.
// Every root is self-contained: no prior root, mutable index or live fallback.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
const hash=b=>createHash('sha256').update(b).digest('hex');
const encode=v=>Buffer.from(JSON.stringify(v)+'\n');
export const quotaManifestLimits=Object.freeze({flatBytes:4*1024**2,partBytes:64*1024,rootBytes:64*1024,parts:256,thresholdBytes:256*1024});
const exact=(v,keys)=>assert.deepEqual(Object.keys(v).sort(),keys.sort(),'quota manifest fields');
const extent=(n,max,min=0)=>assert(Number.isSafeInteger(n)&&n>=min&&n<=max,'quota manifest extent');
const name=sha=>{assert.match(sha,/^[a-f0-9]{64}$/);return 'quota-archive-'+sha+'.blob';};
const ref=raw=>({path:name(hash(raw)),bytes:raw.length,sha256:hash(raw)});
export function publishQuotaManifest(manifest,directory,store,{chunked=false}={}){
 const raw=encode(manifest);extent(raw.length,quotaManifestLimits.flatBytes);
 const publish=bytes=>{const r=ref(bytes),path=join(directory,r.path);store.publish(path,bytes);assert.deepEqual(store.read(path,r),bytes,'manifest object readback');return r;};
 if(!chunked||raw.length<=quotaManifestLimits.thresholdBytes)return publish(raw);
 exact(manifest,['schemaVersion','purpose','binding','source','claims','entries']);assert([1,3].includes(manifest.schemaVersion));
 const {claims,entries,...header}=manifest,parts={claims:[],entries:[]};let partCount=0;
 for(const [key,items] of Object.entries({claims,entries})){
  assert(Array.isArray(items));let group=[],bytes=3;
  const flush=()=>{if(!group.length)return;extent(++partCount,quotaManifestLimits.parts);const encoded=encode(group);extent(encoded.length,quotaManifestLimits.partBytes);parts[key].push({...publish(encoded),items:group.length});group=[];bytes=3;};
  for(const item of items){
   const size=Buffer.byteLength(JSON.stringify(item));extent(size+3,quotaManifestLimits.partBytes);
   if(bytes+size+(group.length?1:0)>quotaManifestLimits.partBytes)flush();
   bytes+=size+(group.length?1:0);group.push(item);
  }
  flush();
 }
 const root=encode({schemaVersion:manifest.schemaVersion+1,purpose:'CHUNKED_PUBLIC_QUOTA_MANIFEST',header,flat:{bytes:raw.length,sha256:hash(raw)},parts});
 extent(root.length,quotaManifestLimits.rootBytes);
 // Check all references through the same reader used offline before publishing.
 assert.deepEqual(decodeQuotaManifest(root,(p,r)=>store.read(join(directory,p),r)),raw);
 return publish(root);
}
export function decodeQuotaManifest(raw,readStored){
 extent(raw.length,quotaManifestLimits.rootBytes);
 const root=JSON.parse(raw);exact(root,['schemaVersion','purpose','header','flat','parts']);
 assert([2,4].includes(root.schemaVersion));assert.equal(root.purpose,'CHUNKED_PUBLIC_QUOTA_MANIFEST');
 exact(root.header,['schemaVersion','purpose','binding','source']);assert.equal(root.header.schemaVersion,root.schemaVersion-1);assert.equal(root.header.purpose,'PUBLIC_QUOTA_COPY_NOT_RETIREMENT');
 exact(root.flat,['bytes','sha256']);extent(root.flat.bytes,quotaManifestLimits.flatBytes);name(root.flat.sha256);
 exact(root.parts,['claims','entries']);
 const values={claims:[],entries:[]};let count=0,storedBytes=0;
 for(const key of ['claims','entries']){
  assert(Array.isArray(root.parts[key]));
  for(const r of root.parts[key]){
   extent(++count,quotaManifestLimits.parts);exact(r,['path','bytes','sha256','items']);
   assert.equal(r.path,name(r.sha256),'manifest part path');extent(r.bytes,quotaManifestLimits.partBytes,1);extent(r.items,quotaManifestLimits.partBytes,1);
   storedBytes+=r.bytes;extent(storedBytes,quotaManifestLimits.flatBytes+quotaManifestLimits.parts*4);
   const bytes=readStored(r.path,r);assert.equal(bytes.length,r.bytes,'manifest part length');assert.equal(hash(bytes),r.sha256,'manifest part hash');
   const items=JSON.parse(bytes);assert(Array.isArray(items));assert.equal(items.length,r.items,'manifest part count');assert.deepEqual(encode(items),bytes,'noncanonical manifest part');
   for(const item of items)values[key].push(item);
  }
 }
 const flat=encode({...root.header,...values});assert.equal(flat.length,root.flat.bytes,'manifest reconstructed length');assert.equal(hash(flat),root.flat.sha256,'manifest reconstructed hash');
 return flat;
}
