// TEST ONLY. objects/<sha256> contains exact regular-file bytes shared by all
// labels. <label>/manifest.json retains every source-relative path (including
// empty directories), lstat attributes and content lengths/hashes. Link targets
// are raw readlink bytes encoded as base64 with their own hash: inert data only.
// execution-context.json preserves real execution traces and synthetic status.
// Readers verify persisted objects; no extraction or link reconstruction exists.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve,dirname,sep} from 'node:path';
import {createHash} from 'node:crypto';

const sha=b=>createHash('sha256').update(b).digest('hex');
const stat=p=>fs.lstatSync(p,{bigint:true});
const attrs=s=>Object.fromEntries(['dev','ino','mode','nlink','uid','gid','rdev','size','blksize','blocks','atimeNs','mtimeNs','ctimeNs','birthtimeNs'].map(k=>[k,String(s[k])]));
function stable(a,b){
 const clean=s=>{const v=attrs(s);delete v.atimeNs;return v;};
 assert.deepEqual(clean(a),clean(b),'changed evidence file');
}
function directory(p){
 const absolute=resolve(p),parent=dirname(absolute);
 if(parent!==absolute)directory(parent);
 try{fs.mkdirSync(absolute);}catch(e){if(e.code!=='EEXIST')throw e;}
 assert(stat(absolute).isDirectory(),'ambiguous evidence destination');
}
function regularBytes(p){
 const before=stat(p);assert(before.isFile()&&before.nlink===1n,'ambiguous evidence object');
 const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  stable(before,fs.fstatSync(fd,{bigint:true}));
  const bytes=fs.readFileSync(fd);stable(before,fs.fstatSync(fd,{bigint:true}));stable(before,stat(p));
  assert.equal(BigInt(bytes.length),before.size,'changed evidence length');return bytes;
 }finally{fs.closeSync(fd);}
}
function object(root,hash,bytes){
 assert.match(hash,/^[a-f0-9]{64}$/);
 const p=join(root,'objects',hash);
 const raw=regularBytes(p);assert.equal(raw.length,bytes,'evidence object length');assert.equal(sha(raw),hash,'evidence object hash');return raw;
}
export function readFixtureEvidence(root,label){
 assert.match(label,/^[a-zA-Z0-9_-]+$/);
 const manifest=JSON.parse(regularBytes(join(root,label,'manifest.json')));
 assert.equal(manifest.schemaVersion,1);assert.equal(manifest.synthetic,true);assert.equal(manifest.productVerified,false);
 const paths=new Set();
 for(const e of manifest.entries){
  assert(typeof e.path==='string'&&(e.path===''||e.path.split('/').every(p=>p&&p!=='.'&&p!=='..')),'invalid evidence path');
  assert(!paths.has(e.path),'duplicate evidence path');paths.add(e.path);
  if(e.type==='file')object(root,e.sha256,e.bytes);
  else if(e.type==='symlink'){
   const raw=Buffer.from(e.targetBase64,'base64');assert.equal(raw.toString('base64'),e.targetBase64);assert.equal(raw.length,e.bytes);assert.equal(sha(raw),e.sha256);
  }else assert.equal(e.type,'directory','unsupported evidence type');
 }
 return {manifest,context:JSON.parse(regularBytes(join(root,label,'execution-context.json'))),read:e=>{assert.equal(e.type,'file');return object(root,e.sha256,e.bytes);}};
}
export function saveFixtureEvidence(source,root,label,context={}){
 assert.match(label,/^[a-zA-Z0-9_-]+$/);
 source=resolve(source);root=resolve(root);
 assert(source!==root&&!root.startsWith(source+sep)&&!source.startsWith(root+sep),'ambiguous evidence destination');
 // Reject symlink ancestors on both sides, without resolving any link target.
 for(let p=source;;p=dirname(p)){assert(stat(p).isDirectory(),'ambiguous evidence source');if(dirname(p)===p)break;}
 directory(root);directory(join(root,'objects'));
 const destination=join(root,label);fs.mkdirSync(destination); // exclusive label
 const entries=[],observed=[];
 function walk(p,path){
  const s=stat(p),e={path,lstat:attrs(s)};observed.push([p,s]);
  if(s.isDirectory()){
   e.type='directory';entries.push(e);
   for(const name of fs.readdirSync(p).sort())walk(join(p,name),path?path+'/'+name:name);
  }else if(s.isSymbolicLink()){
   const raw=fs.readlinkSync(p,{encoding:'buffer'});stable(s,stat(p));
   entries.push({...e,type:'symlink',bytes:raw.length,sha256:sha(raw),targetBase64:raw.toString('base64')});
  }else{
   assert(s.isFile(),'unsupported evidence type');
   const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let raw;
   try{stable(s,fs.fstatSync(fd,{bigint:true}));raw=fs.readFileSync(fd);stable(s,fs.fstatSync(fd,{bigint:true}));}finally{fs.closeSync(fd);}
   stable(s,stat(p));assert.equal(BigInt(raw.length),s.size,'changed evidence length');
   const hash=sha(raw),target=join(root,'objects',hash);
   try{fs.writeFileSync(target,raw,{flag:'wx'});}catch(err){if(err.code!=='EEXIST')throw err;}
   assert.deepEqual(object(root,hash,raw.length),raw,'evidence object collision');
   entries.push({...e,type:'file',bytes:raw.length,sha256:hash});
  }
 }
 walk(source,'');for(const [p,s] of observed)stable(s,stat(p));
 const manifest={schemaVersion:1,synthetic:true,productVerified:false,entries};
 const execution={...context,synthetic:true,productVerified:false};
 fs.writeFileSync(join(destination,'manifest.json'),JSON.stringify(manifest)+'\n',{flag:'wx'});
 fs.writeFileSync(join(destination,'execution-context.json'),JSON.stringify(execution)+'\n',{flag:'wx'});
 const persisted=readFixtureEvidence(root,label);assert.deepEqual(persisted.manifest,manifest);assert.deepEqual(persisted.context,execution);
 return persisted;
}
