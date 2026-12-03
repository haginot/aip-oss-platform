import assert from "node:assert/strict";
import fs from "node:fs";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {createHash} from "node:crypto";
import {runtimeTree} from './runtime-tree.mjs';
import {decodeSourceStorage} from './source-storage.mjs';
const hash=b=>createHash("sha256").update(b).digest("hex");
const anchorRoot="/Users/haginota/.local/state/aip-takt-recovery/fresh-enterprise-authority-v1";
function regular(p,limit=16*1024**2){
 const s=fs.lstatSync(p);assert(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size<=limit,'invalid admission file');
 assert.equal(fs.realpathSync(p),p,'admission file alias');
 return fs.readFileSync(p);
}
export async function verifyFreshAdmissionAuthority(project,request){
 const launch=JSON.parse(regular(join(project,'work/enterprise/fresh/launch.json')));
 assert.match(launch.sourceManifestSha256??'',/^[a-f0-9]{64}$/);
 const anchorPath=join(anchorRoot,launch.sourceManifestSha256+'.json'),s=fs.lstatSync(anchorPath);
 assert.equal(fs.realpathSync(anchorRoot),anchorRoot);assert.equal(s.uid,process.getuid());assert.equal(s.mode&0o777,0o400);
 const anchor=JSON.parse(regular(anchorPath));assert.equal(anchor.purpose,'INDEPENDENT_LIVE_CENTRAL_READBACK');
 assert.equal(anchor.sourceManifestSha256,launch.sourceManifestSha256);
 const sourceRaw=decodeSourceStorage(regular(join(project,'evidence/fresh-release/source.json')));assert.equal(hash(sourceRaw),launch.sourceManifestSha256);
 const manifest=JSON.parse(sourceRaw);assert.equal(manifest.purpose,'FRESH_ENTRY_RELEASE_SOURCE');
 const runtime=resolve(import.meta.dirname,'../../..');
 assert.equal(fs.realpathSync(join(project,'node_modules/takt')),runtime,'foreign imported engine');
 for(const k of Object.keys(process.env))assert(!['NODE_OPTIONS','NODE_PATH','LD_PRELOAD','LD_LIBRARY_PATH'].includes(k)&&!k.startsWith('DYLD_'),'unreviewed loader injection');
 assert.equal(manifest.preparedDependencies?.purpose,'FRESH_PREPARED_DEPENDENCIES');
 assert.deepEqual(fs.readdirSync(join(project,'node_modules')).sort(),manifest.preparedDependencies.entries.map(e=>e.name).sort());
 for(const e of manifest.preparedDependencies.entries){
  assert(!/[\\/]/.test(e.name)&&e.name!=='.'&&e.name!=='..');
  const target=fs.realpathSync(join(project,'node_modules',e.name));assert.equal(target,e.name==='takt'?runtime:e.target);
  const st=fs.statSync(target);assert.equal(st.mode&0o777,e.mode);
  const files=st.isFile()?[{path:'',type:'file',sha256:hash(regular(target,128*1024**2)),bytes:st.size,mode:st.mode&0o777}]:
   runtimeTree(target).entries.map(x=>({...x,mode:fs.lstatSync(join(target,x.path)).mode&0o777}));
  function dirs(path=''){for(const name of fs.readdirSync(join(target,path))){const child=path?path+'/'+name:name,s=fs.lstatSync(join(target,child));if(s.isDirectory()){files.push({path:child,type:'directory',mode:s.mode&0o777});dirs(child);}}}
  if(st.isDirectory())dirs();files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  assert.deepEqual(files,e.files,'admission dependency changed');
 }
 // Authenticate the complete executable source projection before importing
 // any project code into the server. The imported verifier then authenticates
 // the complete portable review/qualification and live capacity authority.
 for(const e of manifest.preparedProjection){
  assert(e.path.split('/').every(p=>p&&p!=='.'&&p!=='..')&&!e.path.includes('\\'));
  const path=join(project,e.path);assert.equal(fs.realpathSync(path),path,'admission source alias');
  const b=regular(path,32*1024**2);assert.equal(b.length,e.bytes);assert.equal(hash(b),e.sha256,'admission source changed');
 }
 const intentRaw=regular(join(project,'evidence/fresh-launch-intent.json'),64*1024);assert.deepEqual(JSON.parse(intentRaw),request);
 const {verifyPreparedForAdmission}=await import(pathToFileURL(join(project,'scripts/enterprise/fresh-bootstrap.mjs')));
 const result=await verifyPreparedForAdmission(project,intentRaw);
 assert.equal(fs.realpathSync(result.runtime),resolve(import.meta.dirname,'../../..'),'admission server is not target runtime');
 return result;
}
