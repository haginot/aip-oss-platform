// Actual preparation body and filesystem publication, with explicit test-only
// runtime/capacity/mount adapters. This is not production admission evidence.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const hash=b=>createHash('sha256').update(b).digest('hex');
async function fixture(t){
 const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'quota-layout-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const writeRoot=join(root,'write'),project=join(writeRoot,'source/project'),runtime=join(root,'runtime'),ledger=join(root,'ledger'),external=join(root,'external/quota');
 const mounts=['source','global','home','tmp','logs','source/project/evidence/enterprise'].map((p,n)=>({path:join(writeRoot,p),device:100+n}));
 for(const p of [...mounts.map(m=>m.path),runtime,ledger,join(root,'archive/objects'),join(project,'work/enterprise'),join(project,'evidence/fresh-release')])fs.mkdirSync(p,{recursive:true,mode:0o700});
 fs.writeFileSync(join(project,'work/enterprise/plan.json'),JSON.stringify({entryMode:'fresh-project'}));
 fs.writeFileSync(join(project,'evidence/fresh-release/source.json'),'{}');
 const stat=fs.statSync,statfs=fs.statfsSync;
 const domain=p=>mounts.filter(m=>String(p)===m.path||String(p).startsWith(m.path+'/')).sort((a,b)=>b.path.length-a.path.length)[0];
 t.mock.method(fs,'statSync',(p,...args)=>{const s=stat(p,...args),m=domain(p);if(m)s.dev=m.device;return s;});
 t.mock.method(fs,'statfsSync',(p,...args)=>domain(p)?{blocks:512,bsize:4096}:statfs(p,...args));
 const target={id:'quota-archive:'+hash(project),directory:join(root,'archive/objects'),bytes:2*1024**2,domain:{path:join(root,'archive'),device:999}};
 const adapterPath=join(root,'adapter.mjs');
 fs.writeFileSync(adapterPath,`export {provisionQuotaHeadAt,quotaHeadReservationBytes,readAnchoredQuotaAt,reserveAnchoredQuotaAt} from ${JSON.stringify(new URL('../../scripts/native-controls/quota-head.mjs',import.meta.url).href)};
 import {selectQuotaDomainReservations} from ${JSON.stringify(new URL('../../scripts/native-controls/quota-head.mjs',import.meta.url).href)};
 export const verifyFreshRuntime=()=>{},describeRuntime=()=>({testOnly:true}),inspectHardDomain=d=>d;
 export const quotaCommand=()=>{throw Error('spawn outside layout test');},assertPrivateStdio=()=>{};
 export const resolveRunPaths=()=>({runRootAbs:${JSON.stringify(join(writeRoot,'global/runs/run'))},logsAbs:${JSON.stringify(join(writeRoot,'global/runs/run/logs'))}});
 export const readCapacityLedger=()=>({value:{stage:'REGULAR',generation:1},sha256:'ledger'}),readHeadAt=()=>({head:{sha256:'head'}}),capacityHeadPath=()=>'';
 const reservations=${JSON.stringify(mounts.map((m,n)=>({id:'domain-'+n,status:'LIVE',role:'scratch',parent:'hot',bytes:2*1024**2,domain:{path:m.path,device:m.device,inode:fs.statSync(m.path).ino}})))};
 const ledger={schemaVersion:2,stage:'REGULAR',reservations:[{id:'hot',status:'LIVE',role:'hot',bytes:32*1024**2,domain:{path:${JSON.stringify(writeRoot)},device:1,inode:1}},...reservations]};
 let target=${JSON.stringify(target)},calls=0,change=false,invalid=false;
 export const omitDomain=()=>ledger.reservations.pop();
 export const setTarget=t=>target=t,setChanged=()=>change=true,setInvalid=()=>invalid=true;
 export const verifyQuotaCapacity=(_,domains)=>{if(invalid)throw Error('capacity invalid');if(domains)selectQuotaDomainReservations(ledger,domains);};
 export const quotaCopyTarget=()=>{verifyQuotaCapacity();calls++;return change&&calls>1?{...target,bytes:1}:target;};
 export const quotaHeadPath=()=>${JSON.stringify(external)};`);
 const url=new URL('../../scripts/native-controls/quota-layout.mjs',import.meta.url);
 const source=fs.readFileSync(url,'utf8').replace(/(from\s+['"])([^'"]+)(['"])/g,(_,a,p,b)=>{
  const adapted=['fresh-runtime.mjs','describe-runtime.mjs','hard-quota.mjs','quota-head.mjs','capacity-ledger.mjs','capacity-head.mjs'].some(n=>p.endsWith('/'+n));
  return a+(adapted?pathToFileURL(adapterPath).href:p.startsWith('.')?new URL(p,url).href:p)+b;
 });
 const modulePath=join(root,'layout.mjs');fs.writeFileSync(modulePath,source);
 const mod=await import(pathToFileURL(modulePath)),adapter=await import(pathToFileURL(adapterPath));
 const profilePath=join(writeRoot,'global/enterprise-quotas',hash(project),'profile.json');
 const snapshot=()=>{
  const rows=[];const walk=p=>{for(const n of fs.readdirSync(p).sort()){const q=join(p,n),s=fs.lstatSync(q);rows.push([q,s.ino,s.mode,s.size,s.mtimeMs,s.isFile()?hash(fs.readFileSync(q)):s.isSymbolicLink()?fs.readlinkSync(q):null]);if(s.isDirectory())walk(q);}};walk(root);return rows;
 };
 async function bind(){
  const ownerURL=new URL('../../scripts/native-controls/occurrence-quota.mjs',import.meta.url);
  const source=fs.readFileSync(ownerURL,'utf8').replace(/(from\s+['"])([^'"]+)(['"])/g,(_,a,p,b)=>{
   const adapted=['quota-head.mjs','hard-quota.mjs','locations.js'].some(n=>p.endsWith('/'+n));
   return a+(adapted?pathToFileURL(adapterPath).href:p.startsWith('.')?new URL(p,ownerURL).href:p)+b;
  });
  const path=join(root,'owner.mjs');fs.writeFileSync(path,source);const owner=await import(pathToFileURL(path));
  const oldHome=process.env.HOME,oldTmp=process.env.TMPDIR;
  process.env.HOME=join(writeRoot,'home');process.env.TMPDIR=join(writeRoot,'tmp');
  t.after(()=>{if(oldHome===undefined)delete process.env.HOME;else process.env.HOME=oldHome;if(oldTmp===undefined)delete process.env.TMPDIR;else process.env.TMPDIR=oldTmp;});
  const events=join(writeRoot,'global/events');fs.mkdirSync(events,{mode:0o700});
  owner.bindOccurrenceQuota({globalConfigDirectory:join(writeRoot,'global'),state:{stateId:'s'},paths:{eventsDirectory:events}},
   {workflow:'enterprise-lifecycle',taskId:'t',generation:1,activeExecution:{executionId:'abcdef',runId:'run'}},project,{testOnly:true});
  owner.assertQuotaHealthy();return {events,diagnostic:join(writeRoot,'logs')};
 }
 return {root,project,external,profilePath,target,adapter,snapshot,bind,prepare:()=>mod.prepareQuotaLayout(project,writeRoot,runtime,ledger)};
}
test('preparation binds the profile to a fresh external genesis and refuses a second publication',async t=>{
 const f=await fixture(t),result=f.prepare(),raw=fs.readFileSync(result.profilePath),profile=JSON.parse(raw);
 assert.equal(result.profilePath,f.profilePath);assert.equal(result.profileSha256,hash(raw));
 const genesis=JSON.parse(fs.readFileSync(join(f.external,'genesis.json')));
 assert.equal(genesis.profileSha256,hash(raw));assert.deepEqual(genesis.capacity,profile.capacity);
 assert.equal(fs.readFileSync(join(f.external,'events.jsonl')).length,0);
 assert.deepEqual(fs.readdirSync(f.target.directory),[]);
 const before=f.snapshot();assert.throws(f.prepare,/history already exists/);assert.deepEqual(f.snapshot(),before);
});
test('prepared profile is consumed by the actual quota binding body and its storage ports',async t=>{
 const f=await fixture(t);f.prepare();const bound=await f.bind();
 const publicRecord=JSON.parse(fs.readFileSync(join(bound.events,'quota-abcdef.json')));
 assert.equal(publicRecord.purpose,'ENGINE_HARD_QUOTA_BINDING');
 assert.equal(publicRecord.profileSha256,hash(fs.readFileSync(f.profilePath)));
 assert(fs.existsSync(join(bound.diagnostic,'failure-reserve-abcdef')));
});
test('archive admission failures leave both quota authorities absent and all existing bytes unchanged',async t=>{
 for(const fault of ['missing','shared','exposed','history','changed','capacity','unreserved'])await t.test(fault,async t=>{
  const f=await fixture(t);
  if(fault==='missing')f.adapter.setTarget(null);
  if(fault==='shared')f.adapter.setTarget({...f.target,domain:{...f.target.domain,device:100}});
  if(fault==='exposed')f.adapter.setTarget({...f.target,domain:{...f.target.domain,path:join(f.root,'write/home/archive')}});
  if(fault==='history')fs.writeFileSync(join(f.target.directory,'retained'),'historical failure');
  if(fault==='changed')f.adapter.setChanged();
  if(fault==='capacity')f.adapter.setInvalid();
  if(fault==='unreserved')f.adapter.omitDomain();
  const before=f.snapshot();assert.throws(f.prepare);assert.deepEqual(f.snapshot(),before);
  assert(!fs.existsSync(f.profilePath));assert(!fs.existsSync(f.external));
  if(fault==='missing'){f.adapter.setTarget(f.target);f.prepare();assert(fs.existsSync(f.profilePath));}
 });
});
test('failure between local profile and external genesis preserves partial history and refuses retry',async t=>{
 const f=await fixture(t),open=fs.openSync;
 t.mock.method(fs,'openSync',(p,...args)=>{if(p===join(f.external,'genesis.json'))throw Error('injected publication failure');return open(p,...args);});
 assert.throws(f.prepare,/injected publication failure/);assert(fs.existsSync(f.profilePath));assert(fs.existsSync(f.external));
 const before=f.snapshot();assert.throws(f.prepare,/history already exists/);assert.deepEqual(f.snapshot(),before);
});
