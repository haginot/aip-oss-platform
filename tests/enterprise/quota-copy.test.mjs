import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync,spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {createQuotaCopy} from '../../scripts/native-controls/quota-copy.mjs';
import {createQuotaObjectStore} from '../../scripts/native-controls/quota-object.mjs';
import {provisionQuotaHeadAt,readAnchoredQuotaAt,reserveAnchoredQuotaAt,selectQuotaCopyReservation} from '../../scripts/native-controls/quota-head.mjs';
const binding={executionId:'quota-copy-test',profileSha256:'a'.repeat(64)};
test('copy reservation remains inside its live export parent and the exact project',()=>{
 const project='/registered/project',id='quota-archive:'+createHash('sha256').update(project).digest('hex'),MiB=1024**2;
 const copy={id,parent:'export',role:'export',status:'LIVE',bytes:64*MiB,domain:{path:'/mounted/archive',device:42,inode:1}};
 const ledger={schemaVersion:2,stage:'REGULAR',reservations:[{id:'export',role:'export',status:'LIVE',bytes:128*MiB},
  {id:'quota-head',parent:'export',role:'export',status:'LIVE',bytes:64*MiB},copy]};
 assert.deepEqual(selectQuotaCopyReservation(project,ledger),copy);assert.equal(selectQuotaCopyReservation('/other',ledger),null);
 for(const change of [l=>l.stage='ENGINEERING',l=>l.reservations[0].status='RETIRED',l=>l.reservations[2].status='RETIRED',l=>l.reservations[2].bytes++,l=>delete l.reservations[2].domain,l=>l.reservations.push(copy)]){
  const invalid=structuredClone(ledger);change(invalid);assert.throws(()=>selectQuotaCopyReservation(project,invalid));
 }
});
function fixture(t){
 const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'quota-copy-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const name of ['source','target','claims','head'])fs.mkdirSync(join(root,name),{mode:0o700});
 const external=join(root,'external'),genesis={profileSha256:binding.profileSha256};provisionQuotaHeadAt(external,genesis);
 const args=[external,genesis,join(root,'claims'),join(root,'head'),binding],read=()=>readAnchoredQuotaAt(...args),reserve=c=>reserveAnchoredQuotaAt(...args,c);
 let iteration=1,valid=true;
 const sourceDirectory=join(root,'source'),target={directory:join(root,'target'),bytes:2*1024**2};
 const store=createQuotaObjectStore({read,reserve,authorize:()=>({class:'provider',scope:'public',phase:1,iteration})});
 const options={binding,sourceDirectory,target,read,reserve,verifyTarget:()=>assert(valid,'capacity changed')};
 const copy=createQuotaCopy(options);
 const publish=(name,data)=>store.publish(join(sourceDirectory,'payload-'+name+'.json'),Buffer.from(data));
 return {root,args,read,reserve,target,copy,options,publish,iteration:n=>iteration=n,invalidate:()=>valid=false};
}
test('one anchored journal preserves source plus copy and exact replay adds no claims',t=>{
 const f=fixture(t);f.publish('first','first');const first=f.copy.copy(),before=f.read();
 assert.equal(first.purpose,'QUOTA_COPY_COMPLETE_NOT_RETIREMENT');
 assert.deepEqual(f.copy.copy(),first);assert.deepEqual(f.read(),before);
 const blobs=fs.readdirSync(f.target.directory).filter(n=>n.endsWith('.blob'));
 f.iteration(2);f.publish('second','first');const second=f.copy.copy();assert.notEqual(first.selection,second.selection);
 assert.equal(fs.readdirSync(f.target.directory).filter(n=>n.endsWith('.blob')).length,blobs.length+1,'equal payload is not copied again; only manifest changes');
 const after=f.read();assert.deepEqual(f.copy.copy(),second);assert.deepEqual(f.read(),after);
 assert.equal(fs.readFileSync(join(f.options.sourceDirectory,'payload-first.json'),'utf8'),'first');
});
test('destination budget, unknown files and stale capacity refuse before spending',t=>{
 for(const fault of ['budget','foreign','capacity']){
  const f=fixture(t);f.publish('first','first');
  if(fault==='budget')f.target.bytes=1;
  if(fault==='foreign')fs.writeFileSync(join(f.target.directory,'foreign'),'keep');
  if(fault==='capacity')f.invalidate();
  const before=f.read();assert.throws(()=>f.copy.copy());assert.deepEqual(f.read(),before);
 }
});
test('source changed during copying retains charged partial output and no completed result',t=>{
 const f=fixture(t);f.publish('first','first');let injected=false;
 const copy=createQuotaCopy({...f.options,reserve:c=>{
  const r=f.reserve(c);if(c.state==='SEALED'&&!injected){injected=true;f.publish('concurrent','concurrent');}return r;
 }});
 assert.throws(()=>copy.copy(),/source changed/);
 assert(f.read().claims.some(c=>c.class==='diagnostic'));
 assert(!fs.readdirSync(f.target.directory).some(n=>n.endsWith('-result.json')));
});
test('missing or corrupt completed copy refuses replay without modifying the journal',t=>{
 for(const fault of ['missing','bytes']){
  const f=fixture(t);f.publish('first','first');const result=f.copy.copy(),path=join(f.target.directory,result.manifest.path),before=f.read();
  if(fault==='missing')fs.unlinkSync(path);else{fs.chmodSync(path,0o600);fs.writeFileSync(path,'changed');}
  assert.throws(()=>f.copy.copy());assert.deepEqual(f.read(),before);
 }
});
function childCode(f,crash){
 const url=n=>new URL('../../scripts/native-controls/'+n,import.meta.url).href;
 return `import {createQuotaCopy} from ${JSON.stringify(url('quota-copy.mjs'))};
 import {readAnchoredQuotaAt,reserveAnchoredQuotaAt} from ${JSON.stringify(url('quota-head.mjs'))};
 const args=${JSON.stringify(f.args)},read=()=>readAnchoredQuotaAt(...args);
 createQuotaCopy({binding:${JSON.stringify(binding)},sourceDirectory:${JSON.stringify(f.options.sourceDirectory)},target:${JSON.stringify(f.target)},read,
 verifyTarget:()=>{},reserve:c=>{const r=reserveAnchoredQuotaAt(...args,c);if(${crash}&&c.state==='WRITING')process.kill(process.pid,'SIGKILL');return r;}}).copy();`;
}
test('actual SIGKILL retains a charged unfinished copy and fences even changed input',t=>{
 const f=fixture(t);f.publish('first','first');
 const r=spawnSync(process.execPath,['--input-type=module','-e',childCode(f,true)]);
 assert.equal(r.signal,'SIGKILL',r.stderr.toString());assert.equal(f.read().claims.at(-1).state,'WRITING');
 f.iteration(2);f.publish('changed','changed');const before=f.read();
 assert.throws(()=>f.copy.copy(),/unresolved quota object/);assert.deepEqual(f.read(),before);
});
test('concurrent copies preserve a single completed result and no duplicate grants',async t=>{
 const f=fixture(t);f.publish('first','first');
 const run=()=>new Promise((resolve,reject)=>{const p=spawn(process.execPath,['--input-type=module','-e',childCode(f,false)],{stdio:'ignore'});p.on('error',reject);p.on('close',code=>resolve(code));});
 const results=await Promise.all([run(),run()]);assert(results.includes(0));
 const before=f.read();assert.equal(new Set(before.claims.map(c=>c.id)).size,before.claims.length);
 assert.equal(fs.readdirSync(f.target.directory).filter(n=>n.endsWith('-result.json')).length,1);
 f.copy.copy();assert.deepEqual(f.read(),before);
});
test('actual gate-finish hook copies the terminal output and propagates copy refusal',async t=>{
 const f=fixture(t),source=new URL('../../scripts/native-controls/occurrence-quota.mjs',import.meta.url);
 let code=fs.readFileSync(source,'utf8').replace(/from '(\.\/[^']+)'/g,(_,p)=>'from '+JSON.stringify(new URL(p,source).href));
 code=code.replace("'../../core/execution/locations.js'",JSON.stringify(new URL('../../node_modules/takt/dist/core/execution/locations.js',import.meta.url).href));
 const adapter=join(f.root,'gate-adapter.mjs');fs.writeFileSync(adapter,code+'\nexport const bindTestOwner=value=>{owner=value;};\n');
 const module=await import(pathToFileURL(adapter));
 module.bindTestOwner({payloadObserver:{finish:r=>{assert.equal(r.exitCode,0);f.publish('terminal','terminal');}},archiveCopy:f.copy});
 module.quotaGateFinished({exitCode:0,timedOut:false});
 assert.equal(fs.readdirSync(f.target.directory).filter(n=>n.endsWith('-result.json')).length,1);
 module.bindTestOwner({payloadObserver:{finish:()=>{}},archiveCopy:{copy:()=>{throw Error('copy refused');}}});
 assert.throws(()=>module.quotaGateFinished({exitCode:0}),/copy refused/);
 module.bindTestOwner(undefined);
});
