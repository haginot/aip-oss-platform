import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {collectNativeProof,retainNativeProof,readNativeProof,readProofEntry,nativeProofLimits} from '../../scripts/enterprise/native-proof-retention.mjs';
import {hash} from '../../scripts/enterprise/evidence.mjs';

function fixture(t){
 const base=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'native-proof-'))),root=join(base,'observations');fs.mkdirSync(root);
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const put=(path,raw='{}\n')=>{fs.mkdirSync(dirname(join(root,path)),{recursive:true});fs.writeFileSync(join(root,path),raw);return path;};
 return {base,root,put};
}
const limits=change=>({...nativeProofLimits,...change});
const snapshotNames=['ready.json','snapshot.json','admission.json','gate.json','gate.json.heartbeat','start','resume','done'];
const releaseNames=['gate.json','gate.json.heartbeat','released','release','done'];
for(const layout of ['snapshot-run','snapshot-watch','snapshot-inspect','release'])test(layout+' producer retains exact bytes with independent readback',t=>{
 const {base,root,put}=fixture(t),dir=fs.mkdtempSync(join(root,layout+'-')),name=dir.slice(root.length+1),originals=new Map();
 const names=layout==='release'?[...releaseNames,'result.json']:[...snapshotNames,'evidence.json'];
 for(const [i,file] of names.entries()){
  const raw=file.endsWith('.json')?Buffer.from(JSON.stringify({producer:layout,file,pid:123+i})+'\n'):
   Buffer.concat([Buffer.from(file==='gate.json.heartbeat'?'....\r\n':file+'\r\n'),Buffer.from([0,255,128,i,0,10])]);
  originals.set(put(name+'/'+file,raw),raw);
 }
 for(const excluded of ['credentials','sessions','takt-runtime','.takt','home','global','tmp'])put(name+'/'+excluded+'/private-token.json','secret');
 const destination=join(base,'retained'),manifest=retainNativeProof(root,[name],destination);
 assert.equal(manifest.files.length,names.length);assert.equal(manifest.bytes,[...originals.values()].reduce((n,b)=>n+b.length,0));
 assert.deepEqual(JSON.parse(fs.readFileSync(join(destination,'retention.json'))),manifest);
 assert.deepEqual(manifest.files.map(e=>e.path).sort(),[...originals.keys()].sort());
 for(const [path,raw] of originals){
  const entry=manifest.files.find(e=>e.path===path);assert.equal(entry.storedPath,path);
  assert.equal(entry.bytes,raw.length);assert.equal(entry.sha256,hash(raw));
  assert.deepEqual(manifest.inventory.filter(e=>e.path===path),[{path,type:'file'}]);
  assert.deepEqual(fs.readFileSync(join(destination,path)),raw);assert.deepEqual(readProofEntry(destination,entry),raw);
  assert.deepEqual(readNativeProof(root,path),raw);
 }
 for(const excluded of ['credentials','sessions','takt-runtime','.takt','home','global','tmp'])assert(!fs.existsSync(join(destination,name,excluded)));
});
test('snapshot and release permissions reject cross-root, nested, malformed and private paths',t=>{
 const paths=[];
 for(const file of new Set([...snapshotNames,...releaseNames])){
  for(const root of ['volume-Ab12Cd','http-native-Ab12Cd','gate-normal-Ab12Cd','snapshot-unknown-Ab12Cd',
   'snapshot-run-extra-Ab12Cd','snapshot-run-Ab12C','snapshot-watch-Ab12CdX','snapshot-inspect-Ab12-C',
   'fake-snapshot-run-Ab12Cd','release-extra-Ab12Cd','release-Ab12C','release-Ab12CdX','release-Ab12-C','fake-release-Ab12Cd'])paths.push(root+'/'+file);
  for(const root of ['snapshot-run-Ab12Cd','snapshot-watch-Ab12Cd','snapshot-inspect-Ab12Cd','release-Ab12Cd'])
   paths.push(root+'/logs/'+file,'volume-Ab12Cd/'+root+'/'+file,root+'/snapshot-run-Ef34Gh/'+file);
 }
 for(const file of ['ready.json','snapshot.json','admission.json','start','resume'])paths.push('release-Ab12Cd/'+file);
 for(const mode of ['run','watch','inspect'])for(const file of ['release','released'])paths.push('snapshot-'+mode+'-Ab12Cd/'+file);
 for(const root of ['snapshot-run-Ab12Cd','snapshot-watch-Ab12Cd','snapshot-inspect-Ab12Cd','release-Ab12Cd'])
  for(const file of ['private-token.json','gate.json.private','gate.json.heartbeat.bak','finish'])paths.push(root+'/'+file);
 for(const path of paths){const f=fixture(t);f.put(path);assert.throws(()=>collectNativeProof(f.root,[path.split('/')[0]]),/unknown observation file|approved native observation root/,path);}
});
test('seven original gate layouts retain exact marker bytes with inventory, hashes and independent readback',t=>{
 const {base,root,put}=fixture(t),markers=new Map(),roots=[];
 for(const [i,mode] of ['normal','verbose','failure','timeout','worker-term','worker-kill','guardian-kill'].entries()){
  const dir=fs.mkdtempSync(join(root,'gate-'+mode+'-')),name=dir.slice(root.length+1);roots.push(name);
  const raw=Buffer.from(JSON.stringify({pid:120+i,parent:220+i,descendant:320+i}));
  markers.set(put(name+'/marker.json',raw),raw);
  if(!mode.startsWith('worker-'))put(name+'/result.json');
 }
 const destination=join(base,'retained'),manifest=retainNativeProof(root,roots,destination);
 assert.equal(manifest.files.length,12);assert.equal(manifest.exactReadback,true);
 assert.deepEqual(JSON.parse(readNativeProof(destination,'retention.json')),manifest);
 for(const [path,raw] of markers){
  const entry=manifest.files.find(e=>e.path===path);assert(entry);
  assert.equal(entry.storedPath,path);assert.equal(entry.bytes,raw.length);assert.equal(entry.sha256,hash(raw));
  assert.deepEqual(manifest.inventory.filter(e=>e.path===path),[{path,type:'file'}]);
  assert.deepEqual(fs.readFileSync(join(destination,path)),raw);assert.deepEqual(readProofEntry(destination,entry),raw);
  assert.deepEqual(readNativeProof(root,path),raw);
 }
});
test('marker permission rejects unrelated roots, unknown modes, nesting and fake gate prefixes',t=>{
 const paths=[
  ...['volume','volume-unit','http-native','http-bounded','fresh-http','file-limit','snapshot-run','snapshot-watch','snapshot-inspect','release','not-a-mount'].map(n=>n+'-Ab12Cd/marker.json'),
  'gate-unknown-Ab12Cd/marker.json','gate-normal-Ab12Cd/logs/marker.json',
  'volume-Ab12Cd/gate-normal-Ab12Cd/marker.json','gate-normal-Ab12Cd/gate-normal-Ef34Gh/marker.json',
  'gate-normal-extra-Ab12Cd/marker.json','gate-normal-Ab12/marker.json',
  'gate-normal-Ab12CdX/marker.json','gate-normal-Ab12-C/marker.json',
  'fake-gate-normal-Ab12Cd/marker.json','gate-normal-/marker.json',
 ];
 for(const path of paths){const f=fixture(t);f.put(path);assert.throws(()=>collectNativeProof(f.root,[path.split('/')[0]]),/unknown observation file|approved native observation root/,path);}
});
test('actual helper layouts retain nested evidence, lifecycle, diagnoses, cleanup and exact ignored log bytes',t=>{
 const {base,root,put}=fixture(t),raw=Buffer.from([0,255,13,10,65,0,66]);
 const paths=[put('http-native-Ab12/evidence.json'),put('volume-unit-Ab12/volume-Cd34/volume-lifecycle.json'),
  put('volume-unit-Ab12/volume-Cd34/quota-diagnosis.json'),put('volume-unit-Ab12/volume-Cd34/readonly-replay-child.json'),
  put('volume-unit-Ab12/volume-Cd34/readonly-replay-diagnosis.json'),put('volume-unit-Ab12/volume-Cd34/quota-failure-diagnosis.json'),
  put('volume-unit-Ab12/volume-Cd34/gate-output-diagnosis.json'),put('cleanup-123-abcdef-1234.json'),
  put('output-123-abcdef-1234-456-stdout.log',raw),put('http-native-Ab12/logs/launch-123-456.log',raw)];
 for(const dir of ['home','global','tmp','project','old-project','one','two','.takt','node_modules','mount','credentials','sessions','takt-123-abc'])put('http-native-Ab12/'+dir+'/secret','excluded');
 put('volume-unit-Ab12/volume-Cd34/bounded.sparseimage','excluded filename fixture');
 put('http-native-Ab12/scenario.json','excluded');
 const roots=['http-native-Ab12','volume-unit-Ab12','cleanup-123-abcdef-1234.json','output-123-abcdef-1234-456-stdout.log'];
 const destination=join(base,'retained'),manifest=retainNativeProof(root,roots,destination);
 assert.equal(manifest.files.length,paths.length);assert.equal(manifest.exactReadback,true);assert.equal(manifest.formalEnterpriseAcceptance,false);
 assert.deepEqual(JSON.parse(fs.readFileSync(join(destination,'retention.json'))),manifest);
 for(const e of manifest.files){
  const original=fs.readFileSync(join(root,e.path));assert.deepEqual(readProofEntry(destination,e),original);
  assert.equal(e.sha256,hash(original));assert.equal(e.bytes,original.length);
  assert.equal(e.storedPath,e.path+(e.path.endsWith('.log')?'.evidence':''));
 }
 assert(!fs.existsSync(join(destination,'http-native-Ab12/home')));
 assert(!fs.existsSync(join(destination,'output-123-abcdef-1234-456-stdout.log')));
 const entry=manifest.files.find(e=>e.path===paths[8]);fs.writeFileSync(join(destination,entry.storedPath),'altered');assert.throws(()=>readProofEntry(destination,entry));
 assert.throws(()=>retainNativeProof(root,roots,destination));
});
test('unknown files/directories, excessive depth, size, aggregate, count and nodes fail closed',t=>{
 for(const [name,setup,policy] of [
  ['unknown file',f=>f.put('volume-Ab12/private-token.json'),limits({})],
  ['unknown directory',f=>f.put('volume-Ab12/arbitrary/evidence.json'),limits({})],
  ['depth',f=>f.put('volume-Ab12/volume-Cd34/evidence.json'),limits({depth:2})],
  ['file bytes',f=>f.put('volume-Ab12/evidence.json','12345'),limits({fileBytes:4})],
  ['aggregate',f=>{f.put('volume-Ab12/evidence.json','123');f.put('volume-Ab12/result.json','456');},limits({bytes:5})],
  ['count',f=>{f.put('volume-Ab12/evidence.json');f.put('volume-Ab12/result.json');},limits({files:1})],
  ['nodes',f=>f.put('volume-Ab12/evidence.json'),limits({nodes:1})],
 ]){const f=fixture(t);setup(f);assert.throws(()=>collectNativeProof(f.root,['volume-Ab12'],policy),undefined,name);}
 const f=fixture(t);f.put('volume-Ab12/evidence.json');
 for(const paths of [['volume-Ab12','volume-Ab12'],['../volume-Ab12'],['volume-Ab12/evidence.json'],['unknown']])assert.throws(()=>collectNativeProof(f.root,paths));
 for(const policy of [limits({depth:7}),limits({fileBytes:0}),limits({bytes:nativeProofLimits.bytes+1})])assert.throws(()=>collectNativeProof(f.root,['volume-Ab12'],policy));
});
test('symlinks, hardlinks and foreign ownership refuse',t=>{
 for(const type of ['symlink','hardlink','directory symlink']){
  const f=fixture(t);f.put('volume-Ab12/evidence.json');
  if(type==='symlink')fs.symlinkSync('evidence.json',join(f.root,'volume-Ab12/result.json'));
  if(type==='hardlink')fs.linkSync(join(f.root,'volume-Ab12/evidence.json'),join(f.root,'volume-Ab12/result.json'));
  if(type==='directory symlink')fs.symlinkSync('volume-Ab12',join(f.root,'volume-Cd34'));
  assert.throws(()=>collectNativeProof(f.root,[type==='directory symlink'?'volume-Cd34':'volume-Ab12']));
 }
 const f=fixture(t),path=f.put('volume-Ab12/evidence.json');
 const io={...fs,lstatSync:p=>{const st=fs.lstatSync(p);if(p===join(f.root,path))st.uid=process.getuid()+1;return st;}};
 assert.throws(()=>collectNativeProof(f.root,['volume-Ab12'],nativeProofLimits,io),/proof owner/);
 assert.throws(()=>readNativeProof(f.root,path,nativeProofLimits.fileBytes,io),/proof owner/);
});
test('simulated open/read/replacement and ancestor races refuse with descriptor closure',t=>{
 const f=fixture(t),path=f.put('volume-Ab12/evidence.json','abc');
 for(const phase of ['open','read','replacement','ancestor','growth','short read']){
  let stats=0,closed=0,lstats=0;
  const io={...fs,
   fstatSync:fd=>{const st=fs.fstatSync(fd);stats++;if(stats===(phase==='open'?1:phase==='read'?2:0))st.mtimeMs++;return st;},
   lstatSync:p=>{const st=fs.lstatSync(p);if(p===join(f.root,path)&&++lstats===3&&phase==='replacement')st.ino++;
    if(p===f.root&&stats>0&&phase==='ancestor')st.ino++;return st;},
   readSync:(fd,buffer,offset,length,position)=>{
    if(phase==='short read')return 0;
    if(phase==='growth'){buffer.fill(65,offset,offset+length);return length;}
    return fs.readSync(fd,buffer,offset,length,position);
   },
   closeSync:fd=>{closed++;fs.closeSync(fd);},
  };
  assert.throws(()=>readNativeProof(f.root,path,nativeProofLimits.fileBytes,io),undefined,phase);assert.equal(closed,1);
 }
});
