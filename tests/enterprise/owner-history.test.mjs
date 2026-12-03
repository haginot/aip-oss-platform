import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash,randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createOwnerHistory,createOwnerHistoryReader,validateWriteHistory} from '../../scripts/native-controls/owner-history.mjs';
import {createQuotaCopy} from '../../scripts/native-controls/quota-copy.mjs';
import {readQuotaArchive} from '../../scripts/enterprise/quota-archive.mjs';
import {createOwnerWritePort} from '../../scripts/native-controls/owner-write.mjs';
import {provisionQuotaHeadAt,readAnchoredQuotaAt,reserveAnchoredQuotaAt} from '../../scripts/native-controls/quota-head.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
function fixture(t){
 const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'owner-history-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const n of ['public','events','journal','head'])fs.mkdirSync(join(root,n),{mode:0o700});
 const genesis={profileSha256:'a'.repeat(64)},binding={profileSha256:genesis.profileSha256,executionId:'history'};
 const external=join(root,'external');provisionQuotaHeadAt(external,genesis);
 const args=[external,genesis,join(root,'journal'),join(root,'head'),binding];
 const read=()=>readAnchoredQuotaAt(...args),reserve=c=>reserveAnchoredQuotaAt(...args,c);
 const directory=join(root,'events'),history=createOwnerHistory({directory,read,reserve});
 const options={domains:{metadata:{path:root,device:fs.statSync(root).dev}},publicRoots:[join(root,'public')],
  occurrence:()=>({iteration:1,phase:1}),read,reserve,history};
 const port=createOwnerWritePort(options),path=join(root,'public','log');
 const write=(data,operation='append')=>{port.perform(path,data,operation,()=>operation==='append'?fs.appendFileSync(path,data):fs.writeFileSync(path,data));return read().claims.filter(c=>c.history).at(-1);};
 return {root,args,binding,read,reserve,directory,history,options,port,path,write};
}
test('public append and replacement retain exact baseline and all completed versions with incremental storage',t=>{
 const f=fixture(t);fs.writeFileSync(f.path,'baseline');
 const a=f.write(' first'),b=f.write(' second'),c=f.write('replacement','replace');
 assert.equal(Buffer.concat([...f.history.readBefore(a.id)]).toString(),'baseline');
 for(const [id,text] of [[a.id,'baseline first'],[b.id,'baseline first second'],[c.id,'replacement']])
  assert.equal(Buffer.concat([...f.history.readVersion(id)]).toString(),text);
 const objects=f.read().claims.filter(c=>c.object);
 assert.equal(objects.reduce((n,c)=>n+c.object.contentBytes,0),Buffer.byteLength('baseline first secondreplacement'));
 assert.equal(b.history.baseline,null);assert.equal(b.history.previous,a.id);
 const before=f.read();[...f.history.readVersion(b.id)];assert.deepEqual(f.read(),before,'lookup must not claim or write');
 f.port.healthy();
});
test('history is reserved and read back before mutation; failed output is never a completed version',t=>{
 const f=fixture(t);fs.writeFileSync(f.path,'original');
 assert.throws(()=>f.port.perform(f.path,'replacement','replace',()=>{
  const c=f.read().claims.find(c=>c.history);
  assert.equal(Buffer.concat([...f.history.readBefore(c.id)]).toString(),'original');
  assert(fs.readdirSync(f.directory).length>0);fs.writeFileSync(f.path,'part');throw Error('injected write failure');
 }),/injected write failure/);
 const c=f.read().claims.find(c=>c.history);assert.equal(f.read().claims.at(-1).state,'FAILED');
 assert.throws(()=>[...f.history.readVersion(c.id)],/incomplete or failed/);
 assert.equal(Buffer.concat([...f.history.readBefore(c.id)]).toString(),'original');
 assert.equal(fs.readFileSync(f.path,'utf8'),'part');assert.throws(()=>createOwnerWritePort(f.options).healthy(),/incomplete or failed/);
});
test('corrupt retained content and unrecorded current edits refuse before another write',t=>{
 for(const fault of ['retained','current']){
  const f=fixture(t);f.write('original');
  if(fault==='current')fs.writeFileSync(f.path,'modified');
  else {const p=join(f.directory,fs.readdirSync(f.directory)[0]);fs.chmodSync(p,0o600);fs.writeFileSync(p,'modified');}
  const before=f.read();let invoked=false;
  assert.throws(()=>f.port.perform(f.path,'new','append',()=>invoked=true));
  assert.equal(invoked,false);assert.deepEqual(f.read(),before);
 }
});
test('history cannot spend an undeclared object or bypass the public phase allowance',t=>{
 const f=fixture(t);const a=f.write('original');
 const object=f.read().claims.find(c=>c.object),before=f.read();
 const raw=Buffer.from('undeclared'),path=join(f.directory,'other');
 assert.throws(()=>f.reserve({...object,id:'different-object',object:{path,pathSha256:hash(path),contentBytes:raw.length,contentSha256:hash(raw)}}),/undeclared history object/);
 let invoked=false;
 assert.throws(()=>f.port.perform(f.path,randomBytes(4*1024**2),'replace',()=>invoked=true),/public phase quota exhausted/);
 assert.equal(invoked,false);assert.deepEqual(f.read(),before);assert.equal(Buffer.concat([...f.history.readVersion(a.id)]).toString(),'original');
});
test('SIGKILL after immutable capture leaves charged history and an unresolved writer',t=>{
 const f=fixture(t);fs.writeFileSync(f.path,'original');
 const module=n=>new URL('../../scripts/native-controls/'+n,import.meta.url).href;
 const code=`import fs from 'node:fs';import {createOwnerHistory} from ${JSON.stringify(module('owner-history.mjs'))};
 import {createOwnerWritePort} from ${JSON.stringify(module('owner-write.mjs'))};
 import {readAnchoredQuotaAt,reserveAnchoredQuotaAt} from ${JSON.stringify(module('quota-head.mjs'))};
 const args=${JSON.stringify(f.args)},read=()=>readAnchoredQuotaAt(...args),reserve=c=>reserveAnchoredQuotaAt(...args,c);
 const history=createOwnerHistory({directory:${JSON.stringify(f.directory)},read,reserve});
 const port=createOwnerWritePort({domains:${JSON.stringify(f.options.domains)},publicRoots:${JSON.stringify(f.options.publicRoots)},occurrence:()=>({iteration:1,phase:1}),read,reserve,history});
 port.perform(${JSON.stringify(f.path)},'intended','replace',()=>process.kill(process.pid,'SIGKILL'));`;
 const result=spawnSync(process.execPath,['--input-type=module','-e',code]);assert.equal(result.signal,'SIGKILL',result.stderr.toString());
 assert.equal(fs.readFileSync(f.path,'utf8'),'original');
 const c=f.read().claims.find(c=>c.history);assert(c);assert(f.read().used.provider>0);
 assert.equal(Buffer.concat([...f.history.readBefore(c.id)]).toString(),'original');
 assert.throws(()=>[...f.history.readVersion(c.id)],/incomplete or failed/);
 assert.throws(()=>createOwnerWritePort(f.options).healthy(),/incomplete or failed/);
});
test('nested public writes retain separate histories while private session bytes stay out of history objects',t=>{
 const f=fixture(t),other=join(f.root,'public','report'),secret=join(f.root,'session');
 f.port.perform(f.path,'outer','replace',()=>{
  f.port.perform(other,'inner','replace',()=>fs.writeFileSync(other,'inner'));
  f.port.perform(secret,'private-session-sentinel','replace',()=>fs.writeFileSync(secret,'private-session-sentinel'));
  fs.writeFileSync(f.path,'outer');
 });
 f.port.healthy();
 const claims=f.read().claims,versions=claims.filter(c=>c.history);
 assert.equal(versions.length,2);assert.equal(claims.find(c=>c.pathSha256===hash(secret)).history,undefined);
 assert.deepEqual(versions.map(c=>Buffer.concat([...f.history.readVersion(c.id)]).toString()).sort(),['inner','outer']);
 for(const name of fs.readdirSync(f.directory))assert(!fs.readFileSync(join(f.directory,name)).includes('private-session-sentinel'));
});
test('nested creation uses completion order for the next append and remains independently readable',t=>{
 const f=fixture(t);
 f.port.perform(f.path,'first','append',()=>{
  f.port.perform(f.path,'','replace',()=>fs.writeFileSync(f.path,''));
  fs.appendFileSync(f.path,'first');
 });
 const initial=f.read().claims.filter(c=>c.history);assert.equal(initial.length,2);
 const next=f.write('second');assert.equal(next.history.previous,initial[0].id);
 for(const [c,expected] of [[initial[0],'first'],[initial[1],''],[next,'firstsecond']])
  assert.equal(Buffer.concat([...f.history.readVersion(c.id)]).toString(),expected);
 const directory=join(f.root,'archive');fs.mkdirSync(directory,{mode:0o700});
 const copy=createQuotaCopy({binding:f.binding,sourceDirectory:f.directory,target:{directory,bytes:4*1024**2},read:f.read,reserve:f.reserve,verifyTarget:()=>{}});
 const result=copy.copy(),raw=fs.readFileSync(join(directory,result.manifest.path));
 fs.renameSync(f.directory,f.directory+'.unavailable');
 const archive=readQuotaArchive(raw,result.manifest.sha256,f.binding,p=>fs.readFileSync(join(directory,p)));
 assert.equal(Buffer.concat([...archive.history.readVersion(next.id)]).toString(),'firstsecond');
});
test('a completed nested creation cannot hide its failed outer append',t=>{
 const f=fixture(t);
 assert.throws(()=>f.port.perform(f.path,'first','append',()=>{
  f.port.perform(f.path,'','replace',()=>fs.writeFileSync(f.path,''));
  fs.appendFileSync(f.path,'part');throw Error('outer failed');
 }),/outer failed/);
 const before=f.read();assert.throws(()=>f.write('next'),/outer failed/);assert.deepEqual(f.read(),before);
 assert.throws(()=>createOwnerWritePort(f.options).healthy(),/incomplete or failed/);
 assert.equal(fs.readFileSync(f.path,'utf8'),'part');
});
test('replacement truncates reconstruction ancestry and later append keeps earlier versions readable',t=>{
 const f=fixture(t),versions=[];let expected='';
 for(const [operation,data] of [['append','one'],['append','two'],['replace','three'],['append','four'],['replace',''],['append','five']]){
  expected=operation==='append'?expected+data:data;
  versions.push([f.write(data,operation).id,expected]);
 }
 for(const [id,value] of versions)assert.equal(Buffer.concat([...f.history.readVersion(id)]).toString(),value);
 f.port.healthy();
});
test('whole history verification streams each input once and preserves failed and interrupted outcomes',t=>{
 const f=fixture(t);fs.writeFileSync(f.path,'baseline');f.write('one');f.write('two');f.write('replacement','replace');
 assert.throws(()=>f.port.perform(f.path,'failed','append',()=>{throw Error('failure');}),/failure/);
 const state=f.read();let chunks=0;
 const reader=createOwnerHistoryReader({read:()=>state,chunk:c=>{chunks++;return fs.readFileSync(join(f.directory,`owner-history-${c.sha256}.blob`));}});
 assert.deepEqual(reader.verifyAll(),{sealed:3,failed:1,unresolved:0});
 assert.equal(chunks,5,'baseline once, then each input once, without rereading append prefixes');
 const last=state.claims.findLast(c=>c.history);
 state.claims=state.claims.filter(c=>!(c.kind==='write-state'&&c.grantId===last.id));
 assert.deepEqual(reader.verifyAll(),{sealed:3,failed:0,unresolved:1});
 assert.throws(()=>[...reader.readVersion(last.id)],/incomplete or failed/);
});
test('repeated incompressible public content shares verified history storage within the original phase quota',t=>{
 const f=fixture(t),raw=randomBytes(1024**2),versions=[];
 try{
  for(let n=0;n<4;n++)versions.push(f.write(raw,'replace'));
  assert.equal(f.read().claims.filter(c=>c.object).length,1);
  assert.equal(f.read().used.provider,5*(1024**2+65536));
  for(const c of versions)assert.deepEqual(Buffer.concat([...f.history.readVersion(c.id)]),raw);
  assert.deepEqual(fs.readFileSync(f.path),raw);f.port.healthy();
 }finally{t.diagnostic(JSON.stringify({purpose:'HISTORY_STORAGE_ONLY_NOT_WHOLE_RUN',completed:versions.length,chargedBytes:f.read().used.provider}));}
});
test('shared history claims require a prior completed public producer and exact object reference',t=>{
 const f=fixture(t),a=f.write('same','replace'),b=f.write('same','replace'),state=f.read();
 assert.equal(a.history.schemaVersion,1);assert.equal(b.history.schemaVersion,2);
 validateWriteHistory(b,state.claims);
 const source=state.claims.find(c=>c.id===b.history.shared[0].grantId);
 for(const mutate of [
  (c,s)=>c.history.shared[0].grantId='missing',
  (c,s)=>c.history.shared[0].bytes++,
  (c,s)=>c.history.shared.push(c.history.shared[0]),
  (c,s)=>c.history.shared=[],
  (c,s)=>c.history.schemaVersion=1,
  (c,s)=>s.splice(s.findIndex(c=>c.kind==='write-state'&&c.grantId===a.id),1),
  (c,s)=>s.find(c=>c.id===source.id).class='payload',
  (c,s)=>s.find(c=>c.kind==='object-state'&&c.grantId===source.id&&c.state==='SEALED').state='FAILED',
  (c,s)=>{const at=s.findIndex(c=>c.id===source.id);s.push(...s.splice(at,1));},
 ]){
  const claims=structuredClone(state.claims),candidate=claims.find(c=>c.id===b.id);
  mutate(candidate,claims);assert.throws(()=>validateWriteHistory(candidate,claims));
 }
 const before=f.read();
 assert.throws(()=>f.reserve({...source,id:'extra-shared',parentId:b.id}),/shared history already reserved/);
 assert.deepEqual(f.read(),before);
});
test('missing, changed and replaced shared objects refuse before a distinct destination is written',async t=>{
 for(const fault of ['missing','bytes','inode'])await t.test(fault,t=>{
  const f=fixture(t);f.write('same','replace');
  const object=f.read().claims.find(c=>c.object).object.path;
  if(fault==='missing')fs.unlinkSync(object);
  if(fault==='bytes'){fs.chmodSync(object,0o600);fs.writeFileSync(object,'evil');}
  if(fault==='inode'){fs.renameSync(object,object+'.old');fs.writeFileSync(object,'same');}
  const before=f.read(),path=join(f.root,'public','other');let ran=false;
  assert.throws(()=>f.port.perform(path,'same','replace',()=>{ran=true;fs.writeFileSync(path,'same');}));
  assert(!ran);assert(!fs.existsSync(path));assert.deepEqual(f.read(),before);
 });
});
test('shared history is reconstructed offline with both original and new writer claims',t=>{
 const f=fixture(t),a=f.write('same','replace'),b=f.write('same','replace');
 const directory=join(f.root,'archive');fs.mkdirSync(directory,{mode:0o700});
 const copy=createQuotaCopy({binding:f.binding,sourceDirectory:f.directory,target:{directory,bytes:4*1024**2},
  read:f.read,reserve:f.reserve,verifyTarget:()=>{}});
 const result=copy.copy(),raw=fs.readFileSync(join(directory,result.manifest.path));
 assert.equal(JSON.parse(raw).schemaVersion,3);
 fs.renameSync(f.directory,f.directory+'.unavailable');
 const stored=p=>fs.readFileSync(join(directory,p));
 const archive=readQuotaArchive(raw,result.manifest.sha256,f.binding,stored);
 for(const c of [a,b])assert.equal(Buffer.concat([...archive.history.readVersion(c.id)]).toString(),'same');
 const old=JSON.parse(raw);old.schemaVersion=1;const oldRaw=Buffer.from(JSON.stringify(old));
 assert.throws(()=>readQuotaArchive(oldRaw,hash(oldRaw),f.binding,stored),/current archive version/);
});
test('identical baseline and input reserve one immutable object while charging the live write',t=>{
 const f=fixture(t);fs.writeFileSync(f.path,'same');const c=f.write('same');
 assert.equal(c.history.schemaVersion,2);assert.deepEqual(c.history.shared,[]);
 assert.equal(f.read().claims.filter(c=>c.object).length,1);
 assert.equal(f.read().used.provider,2*(4096+65536));
 assert.equal(Buffer.concat([...f.history.readBefore(c.id)]).toString(),'same');
 assert.equal(Buffer.concat([...f.history.readVersion(c.id)]).toString(),'samesame');f.port.healthy();
});
test('a failed write using shared history keeps its charge and cannot become a completed version',t=>{
 const f=fixture(t),a=f.write('same','replace'),before=f.read().used.provider;
 assert.throws(()=>f.port.perform(f.path,'same','replace',()=>{fs.writeFileSync(f.path,'part');throw Error('shared failure');}),/shared failure/);
 const c=f.read().claims.findLast(c=>c.history);
 assert.equal(c.history.schemaVersion,2);assert.equal(f.read().used.provider,before+4096+65536);
 assert.equal(f.read().claims.at(-1).state,'FAILED');assert.equal(fs.readFileSync(f.path,'utf8'),'part');
 assert.equal(Buffer.concat([...f.history.readVersion(a.id)]).toString(),'same');
 assert.equal(Buffer.concat([...f.history.readBefore(c.id)]).toString(),'same');
 assert.throws(()=>[...f.history.readVersion(c.id)],/incomplete or failed/);
 assert.throws(()=>createOwnerWritePort(f.options).healthy(),/incomplete or failed/);
});
