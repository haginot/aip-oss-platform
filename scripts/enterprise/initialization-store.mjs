// Storage protocol only. The public initializer supplies freshly authenticated
// values; this module never supplies or creates orchestrator authority.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,dirname,relative} from 'node:path';
import {hash,confined} from './evidence.mjs';
import {encode,present,productTransaction,readCommit} from './product-transaction.mjs';
const intentPath='evidence/enterprise/fresh-intent.json';
const commitPath='evidence/enterprise/fresh-commit.json';
const progressPath='work/enterprise/progress.json';
const indexPath='evidence/enterprise/runs/index.json';

export function initializationBytes({binding,runBinding,inputs,architecture,planText}){
 const attemptId=hash(encode(binding)),directory=`evidence/enterprise/fresh-attempts/${attemptId}`;
 const selection={schemaVersion:2,entryMode:'fresh-project',batchId:'B00',runBinding,inputs,inputsDigest:inputs.digest,planText,
  architectureSha256:architecture.reportSha256,predecessors:[],closure:['B00'],decisionVector:[]};
 const progress={schemaVersion:2,entryMode:'fresh-project',runBinding,initializationCommit:commitPath,activeBatchId:'B00',issues:{},approvals:{},
  entrySelection:directory+'/selection.json',entrySelectionHash:hash(encode(selection)),entryInputs:inputs.digest,entryApprovals:hash(JSON.stringify({}))};
 const files=new Map(),components=[];
 for(const [role,value] of Object.entries({authority:{architecture,inputs},selection,progress,index:{schemaVersion:1,runs:[]}})){
  const path=directory+'/'+role+'.json',raw=encode(value);files.set(path,raw);components.push({role,path,sha256:hash(raw),bytes:raw.length});
 }
 const commit={schemaVersion:1,kind:'fresh-initialization',attemptId,runBinding,initialBatchId:'B00',inputsDigest:inputs.digest,
  architectureSha256:architecture.reportSha256,lockBinding:binding,components};
 files.set(commitPath,encode(commit));
 files.set(progressPath,encode({...progress,initializationCommitSha256:hash(encode(commit))}));
 files.set(indexPath,encode({schemaVersion:1,runs:[]}));
 const intent=encode({schemaVersion:1,purpose:'FRESH_INITIALIZATION_INTENT',attemptId,binding,
  files:[...files].map(([path,raw])=>({path,sha256:hash(raw),bytes:raw.length}))});
 return {binding,attemptId,commit,files:new Map([[intentPath,intent],...files])};
}

export function inspectInitialization(root,expected,{locked=false}={}){
 const files=expected.files,dirs=new Set();
 for(const path of files.keys()){let p=dirname(path);while(p!=='.'){dirs.add(p);p=dirname(p);}}
 const intent=present(confined(root,intentPath)),committed=present(confined(root,commitPath));
 const inspect=path=>{
  const absolute=confined(root,path),st=fs.lstatSync(absolute);
  assert(!st.isSymbolicLink(),'foreign initialization symlink');
  if(st.isDirectory()){
   assert(dirs.has(path),'foreign initialization directory '+path);
   for(const name of fs.readdirSync(absolute))inspect(path+'/'+name);
   return;
  }
  assert(st.isFile(),'foreign initialization file type');
  if(path==='evidence/enterprise/gate.lock'||/^evidence\/enterprise\/recovered-lock-[a-f0-9]{64}\.json$/.test(path)){
   const fence=JSON.parse(fs.readFileSync(absolute));assert.equal(fence.kind,'fresh-product-writer');assert.deepEqual(fence.binding,expected.binding,'foreign writer fence');
   // A kill after lock admission but before intent publication leaves only this
   // exact fence. The helper must prove owner/group death before any recovery.
   return;
  }
  const staging=path.endsWith('.staging'),key=staging?path.slice(0,-8):path,raw=files.get(key);
  assert(raw,'foreign initialization history '+path);
  assert(key===intentPath||intent,'component without durable intent');
  assert(![progressPath,indexPath].includes(key)||committed,'projection before commit');
  const actual=fs.readFileSync(absolute);
  assert(st.nlink===1||(st.nlink===2&&present(confined(root,key+(staging?'':'.staging')))&&
   fs.statSync(confined(root,key+(staging?'':'.staging'))).ino===st.ino),'foreign initialization hardlink');
  if(staging)assert(raw.subarray(0,actual.length).equals(actual),'foreign staging bytes');
  else assert(raw.equals(actual),'changed initialization bytes '+path);
 };
 const base=join(root,'evidence/enterprise');if(present(base))inspect('evidence/enterprise');
 for(const path of [progressPath,progressPath+'.staging'])if(present(confined(root,path)))inspect(path);
 return committed?'COMMITTED':intent?'OWNED_INTERRUPTED_ATTEMPT':'EMPTY';
}

export async function initializeStore(root,expected,recheck){
 await recheck();inspectInitialization(root,expected);
 if(present(confined(root,progressPath))&&present(confined(root,indexPath))){
  readCommit(root,commitPath);return {status:'ALREADY_INITIALIZED',commitSha256:hash(expected.files.get(commitPath))};
 }
 return productTransaction(root,expected.binding,async lease=>{
  await recheck();inspectInitialization(root,expected,{locked:true});
  for(const [path,raw] of expected.files){
   await recheck();inspectInitialization(root,expected,{locked:true});
   await lease.publish(path,raw);
   await recheck();
  }
  readCommit(root,commitPath);
  return {status:'FRESH_PROJECT_INITIALIZED_REQUIRES_B00',commitSha256:hash(expected.files.get(commitPath))};
 });
}
