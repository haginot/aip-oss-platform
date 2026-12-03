// Explicit pre-write port for the trusted engine. Kernel mounts still contain
// direct SDK/model/child writes; this port does not pretend to intercept those.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {dirname,resolve} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {AsyncLocalStorage} from 'node:async_hooks';
const hash=b=>createHash('sha256').update(b).digest('hex');
const inside=(p,root)=>p===root||p.startsWith(root+'/');
const identity=s=>({device:s.dev,inode:s.ino,bytes:s.size,mtime:s.mtimeMs,ctime:s.ctimeMs,links:s.nlink});
// Stream old prefixes rather than buffering a growing session log. This is a
// point-in-time write receipt, not archival or permission to discard the file.
function inspect(path,digest,{directory=false,sync=false}={}){
 const named=fs.lstatSync(path);
 assert(directory?named.isDirectory():named.isFile()&&named.nlink===1,'owner write target type');
 assert.equal(fs.realpathSync(path),path,'owner write target alias');
 const fd=fs.openSync(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{
  assert.deepEqual(identity(fs.fstatSync(fd)),identity(named),'owner write opened identity');
  if(sync)fs.fsyncSync(fd);
  if(!directory){
   const buffer=Buffer.alloc(Math.min(named.size+1,1024**2));let offset=0;
   while(offset<named.size){const n=fs.readSync(fd,buffer,0,Math.min(buffer.length,named.size-offset),offset);assert(n>0,'owner write truncated');digest.update(buffer.subarray(0,n));offset+=n;}
   assert.equal(fs.readSync(fd,buffer,0,1,offset),0,'owner write grew');
  }
  assert.deepEqual(identity(fs.fstatSync(fd)),identity(named),'owner write changed during readback');
  assert.deepEqual(identity(fs.lstatSync(path)),identity(named),'owner write replaced during readback');
  return {device:named.dev,inode:named.ino,bytes:directory?0:named.size,allocatedBytes:named.blocks*512};
 }finally{fs.closeSync(fd);}
}
export function createOwnerWritePort({domains,publicRoots,occurrence,read,reserve,history}){
 let failure;const active=new Map(),scope=new AsyncLocalStorage();
 const settled=(allowActive=false)=>{
  if(failure)throw failure;
  const state=read();
  for(const grant of state.claims.filter(c=>c.write)){
   if(allowActive&&scope.getStore()?.has(grant.id))continue;
   assert.equal(state.claims.find(c=>c.kind==='write-state'&&c.grantId===grant.id)?.state,'SEALED','owner write incomplete or failed');
  }
 };
 const healthy=()=>settled();
 const before=(file,content,operation='replace',treePaths)=>{
  settled(true);
  try{
   const path=resolve(file);let parent=path;const missing=[];
   while(!fs.existsSync(parent)){missing.push(parent);assert(dirname(parent)!==parent,'write ancestor missing');parent=dirname(parent);}
   assert.equal(fs.realpathSync(parent),parent,'owner write alias');
   const roles=Object.keys(domains).filter(role=>inside(path,domains[role].path)).sort((a,b)=>domains[b].path.length-domains[a].path.length);
   assert(roles.length,'unclassified owner write');const role=roles[0];
   assert.equal(fs.statSync(parent).dev,domains[role].device,'owner write outside assigned mount');
   assert(['append','replace','directory'].includes(operation),'unknown owner write operation');
   let directories=missing.filter(p=>p!==path||operation==='directory');
   const existing=[];let tree;
   if(treePaths!==undefined){
    assert(operation==='directory'&&Array.isArray(treePaths)&&treePaths.length>0&&treePaths.length<=256,'owner directory tree bound');
    const declared=new Set([path]);
    for(const value of treePaths){
     assert(typeof value==='string'&&value===resolve(value)&&inside(value,path),'owner directory outside tree');
     for(let p=value;;p=dirname(p)){declared.add(p);if(p===path)break;}
    }
    assert(declared.size<=256,'owner directory tree bound');tree=[...declared].sort();
    const absent=new Set(directories);
    for(const p of tree){
     const assigned=Object.keys(domains).filter(r=>inside(p,domains[r].path)).sort((a,b)=>domains[b].path.length-domains[a].path.length)[0];
     assert.equal(assigned,role,'owner directory crosses assigned domain');
     assert.equal(publicRoots.some(root=>inside(p,root)),publicRoots.some(root=>inside(path,root)),'owner directory crosses public boundary');
     try{fs.lstatSync(p);}catch(error){if(error.code==='ENOENT'){absent.add(p);continue;}throw error;}
     const receipt=inspect(p,createHash('sha256'),{directory:true});
     assert.equal(receipt.device,domains[role].device,'owner directory device changed');existing.push({path:p,...receipt});
    }
    directories=[...absent];
    // An already complete tree has no mkdir action and spends no new grant.
    if(!directories.length)return null;
   }
   const ancestor=fs.statSync(parent),anchor={path:parent,device:ancestor.dev,inode:ancestor.ino};
   const data=Buffer.isBuffer(content)?content:Buffer.from(content??'');
   // Charge each write, including failed/replaced content, block rounding and
   // the completion record's framing/inodes. The hard metadata domain remains final
   // containment for platform allocation costs exceeding this forecast.
   const bytes=Math.ceil(data.length/4096)*4096+65536+directories.length*16384;
   const expected=createHash('sha256'),priorDigest=operation==='append'?expected:createHash('sha256');
   let prior={bytes:0,allocatedBytes:0};
   if(fs.existsSync(path))prior=inspect(path,priorDigest,{directory:operation==='directory'});
   prior.sha256=priorDigest.copy().digest('hex');
   if(operation!=='directory')expected.update(data);
   const write={expectedBytes:(operation==='append'?prior.bytes:0)+(operation==='directory'?0:data.length),expectedSha256:expected.digest('hex'),priorAllocatedBytes:prior.allocatedBytes};
   const context=occurrence(path,data),state=read();
   const claim={id:'write:'+String(state.sequence+1),kind:'bytes',iteration:context.iteration,
    class:role==='output'?'payload':role==='scratch'?'diagnostic':role,bytes,objects:12+directories.length,
    operation,pathSha256:hash(path),contentSha256:hash(data),write};
   if(tree)claim.directoryTree={pathsSha256:hash(JSON.stringify(tree)),count:tree.length,newCount:directories.length};
   assert(role!=='output'&&role!=='scratch','owner proof must use its declared metadata/source port');
   if(publicRoots.some(root=>inside(path,root)))Object.assign(claim,{class:'provider',scope:'public',phase:context.phase,
    ...(context.publicBudgetVersion===undefined?{}:{publicBudgetVersion:context.publicBudgetVersion})});
   const retained=history&&claim.scope==='public'&&operation!=='directory'?history.prepare(path,data,operation,prior):null;
   if(retained){claim.history=retained.history;claim.bytes+=retained.bytes;}
   const result=reserve(claim);assert(!result.replayed,'owner write competing producer');active.set(claim.id,{path,claim,prior,directories,anchor,existing});
   retained?.capture(claim);
   return claim;
  }catch(error){failure=error;throw error;}
 };
 const failed=(claim,error)=>{
  failure=error;
  try{reserve({id:claim.id+':FAILED',kind:'write-state',grantId:claim.id,iteration:claim.iteration,objects:0,state:'FAILED',errorSha256:hash(String(error))});}catch{}
  active.delete(claim.id);throw error;
 };
 const complete=claim=>{
  try{
   if(failure)throw failure;
   const item=active.get(claim.id);assert(item&&item.claim===claim,'unknown owner write completion');
   // Recursive mkdir and atomic-file helpers may create several parents. Each
   // was charged before the action; verify and sync all of them before sealing.
   // An existing target file may legitimately be atomically replaced, whereas
   // an existing directory ancestor must keep its identity.
   if(item.anchor.path!==item.path||claim.operation==='directory'){
    const anchor=fs.lstatSync(item.anchor.path);
    assert(!anchor.isSymbolicLink()&&anchor.dev===item.anchor.device&&anchor.ino===item.anchor.inode,'owner write ancestor replaced');
   }
   let directoryBytes=0;
   for(const old of item.existing){
    const now=inspect(old.path,createHash('sha256'),{directory:true,sync:true});
    assert(now.device===old.device&&now.inode===old.inode,'owner directory identity replaced');
   }
   for(const path of item.directories){
    const receipt=inspect(path,createHash('sha256'),{directory:true,sync:true});
    assert.equal(receipt.device,item.anchor.device,'owner write directory device changed');
    if(path!==item.path)directoryBytes+=receipt.allocatedBytes;
   }
   const digest=createHash('sha256'),receipt={...inspect(item.path,digest,{directory:claim.operation==='directory',sync:true}),sha256:digest.digest('hex')};
   if(item.created){
    assert.equal(receipt.device,item.created.device,'created append device replaced');
    assert.equal(receipt.inode,item.created.inode,'created append inode replaced');
   }
   receipt.allocatedBytes+=directoryBytes;
   if(claim.operation==='append'&&item.prior.inode!==undefined){
    assert.equal(receipt.device,item.prior.device,'append device replaced');assert.equal(receipt.inode,item.prior.inode,'append inode replaced');
   }
   assert.equal(receipt.bytes,claim.write.expectedBytes,'owner write size differs');
   assert.equal(receipt.sha256,claim.write.expectedSha256,'owner write bytes differ');
   const fd=fs.openSync(dirname(item.path),'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
   reserve({id:claim.id+':SEALED',kind:'write-state',grantId:claim.id,iteration:claim.iteration,objects:0,state:'SEALED',receipt});
   active.delete(claim.id);return receipt;
  }catch(error){return failed(claim,error);}
 };
 const perform=(file,content,operation,action,treePaths)=>{
  const claim=before(file,content,operation,treePaths);if(claim===null)return;let result;
  try{result=scope.run(new Set([...(scope.getStore()??[]),claim.id]),action);}catch(error){return failed(claim,error);}
  if(result&&typeof result.then==='function')return Promise.resolve(result).then(value=>{complete(claim);return value;},error=>failed(claim,error));
  complete(claim);return result;
 };
 return {before,complete,healthy,poison(error){failure??=error;},perform,
  create(file,operation,action){
   // The private append helper creates its absent file before appending. That
   // file and its parents are already reserved by the enclosing append. Only
   // this typed, empty creation can share the grant; other writes reserve anew.
   const enclosing=[...(scope.getStore()??[])].at(-1),item=active.get(enclosing);
   if(operation!=='replace'||!item||item.path!==resolve(file)||item.claim.operation!=='append'||item.prior.inode!==undefined)
    return perform(file,'',operation,action);
   try{
    settled(true);
    assert(!item.created&&!fs.existsSync(item.path),'covered append creation already exists');
    const value=action(),digest=createHash('sha256');
    assert(!value||typeof value.then!=='function','covered creation must be synchronous');
    const receipt=inspect(item.path,digest,{sync:true});
    assert.equal(receipt.bytes,0,'covered creation must be empty');
    assert.equal(receipt.device,item.anchor.device,'covered creation device changed');
    assert(receipt.allocatedBytes<=item.claim.bytes,'covered creation allocation exceeded');
    item.created=receipt;return value;
   }catch(error){failure=error;throw error;}
  },
  temporaryTree(parent,prefix,children){
   try{
    assert.equal(fs.realpathSync(parent),parent,'temporary tree parent alias');
    assert(typeof prefix==='string'&&/^[a-z.-]{1,64}$/.test(prefix),'temporary tree prefix');
    assert(Array.isArray(children)&&children.length<=32&&new Set(children).size===children.length,'temporary tree children');
    for(const child of children)assert(typeof child==='string'&&/^[a-z][a-z0-9-]{0,63}$/.test(child),'temporary tree child name');
    const root=resolve(parent,prefix+randomUUID()),paths=children.map(c=>resolve(root,c));
    assert(!fs.existsSync(root),'temporary tree collision');
    let created=false;
    perform(root,'','directory',()=>{
     fs.mkdirSync(root,{mode:0o700});
     created=true;
     for(const path of paths)fs.mkdirSync(path,{mode:0o700});
    },[root,...paths]);
    assert(created,'temporary tree collision during reservation');
    return root;
   }catch(error){failure=error;throw error;}
  },
  ensureDirectories(root,paths){
   return perform(root,'','directory',()=>{
    fs.mkdirSync(root,{recursive:true});
    for(const path of paths)fs.mkdirSync(path,{recursive:true});
   },paths);
  },
  performDirectories(root,paths,action){return perform(root,'','directory',action,paths);}};
}
