// Operator setup for a prepared, still-unregistered regular project. Does not
// create volumes, register a project, approve source or initialize progress.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {verifyFreshRuntime} from './fresh-runtime.mjs';
import {describeRuntime} from './describe-runtime.mjs';
import {inspectHardDomain} from './hard-quota.mjs';
import {quotaHeadPath,quotaHeadReservationBytes,verifyQuotaCapacity,provisionQuotaHeadAt,quotaCopyTarget} from './quota-head.mjs';
import {readCapacityLedger} from '../enterprise/capacity-ledger.mjs';
import {capacityHeadPath,readHeadAt} from '../enterprise/capacity-head.mjs';
import {readSourceStorage} from './source-storage.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const MiB=1024**2;
function mount(path,max){
 const target=fs.realpathSync(path);let root=target;
 while(dirname(root)!==root&&fs.statSync(root).dev===fs.statSync(dirname(root)).dev)root=dirname(root);
 assert(root!=='/','dedicated quota mount required');
 const st=fs.statSync(root),v=fs.statfsSync(root),bytes=Math.ceil(v.blocks*v.bsize/MiB)*MiB;
 assert(bytes<=max*MiB,'quota mount exceeds class limit');
 const result={path:root,device:st.dev,inode:st.ino,bytes};inspectHardDomain(result);return result;
}
export function prepareQuotaLayout(project,writeRoot,runtime,ledgerRoot){
 project=fs.realpathSync(project);writeRoot=fs.realpathSync(writeRoot);runtime=fs.realpathSync(runtime);
 verifyFreshRuntime(runtime);
 assert(project.startsWith(writeRoot+'/'),'quota project outside owned root');
 assert(!fs.existsSync(join(project,'work/enterprise/progress.json')),'cannot provision quota over existing progress');
 const plan=JSON.parse(fs.readFileSync(join(project,'work/enterprise/plan.json')));assert.equal(plan.entryMode,'fresh-project');
 const source=readSourceStorage(join(project,'evidence/fresh-release/source.json'));
 const domains={source:mount(project,6144),output:mount(join(project,'evidence/enterprise'),128),
  metadata:mount(join(writeRoot,'global'),512),provider:mount(join(writeRoot,'home'),512),
  scratch:mount(join(writeRoot,'tmp'),512),diagnostic:mount(join(writeRoot,'logs'),32)};
 assert.equal(new Set(Object.values(domains).map(d=>d.device)).size,6,'six independent class quotas required');
 assert(Object.values(domains).every(d=>d.path.startsWith(writeRoot+'/')),'quota mount escapes owned root');
 assert(Object.values(domains).reduce((n,d)=>n+d.bytes,0)<=8*1024**3,'regular quota total');
 ledgerRoot=fs.realpathSync(ledgerRoot);
 const ledger=readCapacityLedger(ledgerRoot),head=readHeadAt(capacityHeadPath(ledgerRoot),ledgerRoot);
 assert.equal(ledger.value.stage,'REGULAR');assert(!head.pending,'capacity head pending');
 const reservationId='quota-head:'+hash(project),capacity={ledgerRoot,generation:ledger.value.generation,
  ledgerSha256:ledger.sha256,headSha256:head.head.sha256,reservationId};
 verifyQuotaCapacity(capacity,domains);
 const external=quotaHeadPath(project,capacity);assert(!fs.existsSync(external),'external quota history already exists');
 const profile={schemaVersion:2,purpose:'CENTRAL_HARD_QUOTA_PROFILE',project,sourceSha256:hash(source),runtimeSha256:hash(JSON.stringify(describeRuntime(runtime))),domains,capacity};
 const profileRaw=JSON.stringify(profile)+'\n';
 const path=join(writeRoot,'global/enterprise-quotas',hash(project));
 assert(!fs.existsSync(path),'quota history already exists');
 // Fail before creating either authority store. A prepared profile must not
 // depend on a missing, shared or already-used preservation destination.
 const archive=quotaCopyTarget(project,capacity);
 assert(archive,'quota preparation requires an admitted archive reservation');
 assert(!Object.values(domains).some(d=>d.device===archive.domain.device),'archive must use its separately reserved export mount');
 for(const role of ['source','provider','scratch','output']){
  const root=domains[role].path;
  assert(archive.domain.path!==root&&!archive.domain.path.startsWith(root+'/'),'archive exposed to child writes');
 }
 assert.equal(fs.readdirSync(archive.directory).length,0,'archive history already exists');
 assert.deepEqual(quotaCopyTarget(project,capacity),archive,'archive reservation changed during preparation');
 verifyQuotaCapacity(capacity,domains);
 fs.mkdirSync(dirname(path),{recursive:true,mode:0o700});fs.mkdirSync(path,{mode:0o700});
 for(const name of ['claims','head'])fs.mkdirSync(join(path,name),{mode:0o700});
 const fd=fs.openSync(join(path,'profile.json'),'wx',0o600);
 try{fs.writeFileSync(fd,profileRaw);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 const dir=fs.openSync(path,'r');try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
 fs.mkdirSync(dirname(external),{recursive:true,mode:0o700});
 provisionQuotaHeadAt(external,{purpose:'EXTERNAL_QUOTA_GENESIS',project,profileSha256:hash(profileRaw),capacity});
 return {profilePath:join(path,'profile.json'),profileSha256:hash(profileRaw),domains,externalHead:external,externalReservedBytes:quotaHeadReservationBytes};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 assert.equal(process.argv.length,6,'quota-layout.mjs PREPARED_PROJECT OWNED_WRITE_ROOT SEALED_RUNTIME CAPACITY_LEDGER');
 console.log(JSON.stringify(prepareQuotaLayout(...process.argv.slice(2)),null,2));
}
