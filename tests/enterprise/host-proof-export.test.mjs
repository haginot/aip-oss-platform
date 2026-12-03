import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {exportHostProof,hostExportBudget} from '../native-controls/host-qualification.mjs';
import {allocatedBytes} from '../../scripts/enterprise/retention.mjs';
import {hash} from '../../scripts/enterprise/evidence.mjs';
import {readProofEntry} from '../../scripts/enterprise/native-proof-retention.mjs';
import {systemDirectoryRuntime} from '../../scripts/enterprise/system-directory-runtime.mjs';
import {createHash} from 'node:crypto';
import {coordinationSources} from '../native-controls/fixture-coordination.mjs';
import {spawnSync} from 'node:child_process';

let binding;
function directoryBinding() {
  return binding ??= {purpose: 'FRESH_ENTRY_RELEASE_SOURCE', directoryRuntime: systemDirectoryRuntime(),
    files: [...new Set(['tests/native-controls/host-export-directory.rb', 'tests/native-controls/host-export-directory.mjs',
      ...coordinationSources])].map(path => {
      const raw = fs.readFileSync(new URL('../../' + path, import.meta.url));
      return {path, bytes: raw.length, sha256: createHash('sha256').update(raw).digest('hex')};
    })};
}

const MiB=1024**2;
function fixture(t){
 const base=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'host-proof-export-'))),output=join(base,'host');
 fs.mkdirSync(output);t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const reservation={root:base,bytes:128*MiB},observations=join(output,'observations');
 const put=(path,raw)=>{const p=join(output,path);fs.mkdirSync(dirname(p),{recursive:true});fs.writeFileSync(p,raw);};
 put('stdout.tap',Buffer.from([0x54,0x41,0x50,0,0xff,10]));put('stderr.log',Buffer.from([0xfe,13,10]));
 const native=()=>{
  put('observations/http-native-Ab12/evidence.json','{"status":"observed"}\n');
  put('observations/http-native-Ab12/volume-Cd34/volume-lifecycle.json','{"cleanup":"removed"}\n');
  put('observations/http-native-Ab12/volume-Cd34/cleanup-1-abcd.json','{"removed":true}\n');
  put('observations/http-native-Ab12/logs/launch-1-2.log',Buffer.from([0,0xff,0xc3,10]));
  put('observations/http-native-Ab12/output-1-abcd-2-stderr.log','failure output\r\n');
 };
 return {base,output,observations,reservation,put,native,run:(failure=null)=>exportHostProof({output,reservation,failure,releaseBinding:directoryBinding()})};
}

test('real nested evidence, lifecycle, cleanup and exact binary logs survive removal of observations',t=>{
 const f=fixture(t);f.native();
 // Actual helper exclusions must never enter the independent copy.
 f.put('observations/http-native-Ab12/mount/payload','mounted payload');
 f.put('observations/http-native-Ab12/home/session','credential');
 f.put('observations/http-native-Ab12/bounded.sparseimage','image');
 const before=allocatedBytes([f.base]),result=f.run();
 assert.equal(result.status,'PASSED');assert.equal(result.failure,null);
 const {retention,allocation}=result;
 assert.equal(retention.exactReadback,true);
 assert.equal(retention.manifest.files.length,5);
 assert(retention.manifest.files.some(e=>e.path.endsWith('volume-lifecycle.json')));
 assert(retention.manifest.files.some(e=>e.path.endsWith('cleanup-1-abcd.json')));
 const originals=new Map(retention.manifest.files.map(e=>[e.path,fs.readFileSync(join(f.observations,e.path))]));
 for(const entry of retention.manifest.files)assert.deepEqual(readProofEntry(retention.destination,entry),originals.get(entry.path));
 for(const entry of retention.logs){
  const original=fs.readFileSync(join(f.output,entry.path));
  assert.deepEqual(readProofEntry(retention.destination,entry),original);
  assert.equal(entry.sha256,hash(original));assert.equal(entry.bytes,original.length);
 }
 const receipt=readProofEntry(retention.destination,retention.receipt);
 assert.deepEqual(JSON.parse(receipt),retention.manifest);
 assert.equal(retention.receipt.sha256,hash(receipt));
 assert.equal(allocation.allocatedBytes,allocatedBytes([f.base]));
 assert(allocation.allocatedBytes>before,'copy must increase aggregate allocation');
 assert(allocation.allocatedBytes>=before+allocatedBytes([retention.destination]),'original and retained allocations both counted');
 assert(allocation.allocatedBytes+allocation.publicationAllowance<=f.reservation.bytes);
 assert(!fs.existsSync(join(retention.destination,'http-native-Ab12/mount')));
 assert(!fs.existsSync(join(retention.destination,'http-native-Ab12/home')));
 assert(!fs.existsSync(join(retention.destination,'http-native-Ab12/bounded.sparseimage')));
 fs.rmSync(f.observations,{recursive:true});
 for(const entry of retention.manifest.files)assert.deepEqual(readProofEntry(retention.destination,entry),originals.get(entry.path));
});

test('actual proof publication excludes census while temporary hardlinks are removed',t=>{
 const f=fixture(t);f.native();const link=fs.linkSync;let probes=0;
 fs.linkSync=(from,to)=>{
  const result=spawnSync('/usr/bin/ruby',['--disable-gems','--disable-rubyopt','-e',
   'File.open(ARGV[0]) { |f| exit(f.flock(File::LOCK_SH | File::LOCK_NB) ? 1 : 0) }',f.base],
   {encoding:'utf8',timeout:2000});
  assert.ifError(result.error);assert.equal(result.status,0,'census entered temporary publication namespace');probes++;
  return link(from,to);
 };
 let result;try{result=f.run('original failure');}finally{fs.linkSync=link;}
 assert.equal(result.failure,'original failure');assert.equal(result.retention?.exactReadback,true);
 assert(probes>=6,'real retained files, receipt and capture must exercise publication');
});

test('failed observations remain failed even when independent export succeeds',t=>{
 const f=fixture(t);f.native();
 f.put('observations/http-native-Ab12/evidence.json','{"status":"FAILED"}\n');
 const result=f.run('original child failure');
 assert.equal(result.status,'FAILED');assert.equal(result.failure,'original child failure');
 assert.equal(result.retention.exactReadback,true);
 assert.equal(JSON.parse(readProofEntry(result.retention.destination,result.retention.manifest.files.find(e=>e.path.endsWith('/evidence.json')))).status,'FAILED');
});

test('missing, empty, excluded-only and unexpected observations cannot produce success or a copy',async t=>{
 for(const kind of ['missing','empty','empty-root','excluded-only','unknown-root','unknown-file'])await t.test(kind,t=>{
  const f=fixture(t);
  if(kind==='empty')fs.mkdirSync(f.observations);
  if(kind==='empty-root')fs.mkdirSync(join(f.observations,'volume-Ab12'),{recursive:true});
  if(kind==='excluded-only')f.put('observations/volume-Ab12/mount/payload','payload');
  if(kind==='unknown-root')f.put('observations/runtime/evidence.json','{}');
  if(kind==='unknown-file'){f.native();f.put('observations/http-native-Ab12/secret','unknown');}
  const result=f.run();assert.equal(result.status,'FAILED');assert(result.failure);
  assert.equal(result.retention,null);assert(!fs.existsSync(join(f.output,'retained-proof')));
 });
});

test('insufficient shared reservation refuses BEFORE creating retained copy; first failure survives',t=>{
 const f=fixture(t);f.native();
 f.reservation.bytes=allocatedBytes([f.base])+1;
 const result=f.run('first execution failure');
 assert.equal(result.status,'FAILED');assert.equal(result.failure,'first execution failure');
 assert(result.errors.some(e=>e.includes('allocation exceeds')));
 assert.equal(result.retention,null);assert(!fs.existsSync(join(f.output,'retained-proof')));
 assert.throws(()=>hostExportBudget(f.base,72*MiB,'fixture',directoryBinding()),/allocation exceeds/);
 assert.throws(()=>hostExportBudget(f.base,129*MiB,'fixture',directoryBinding()),/bounded export reservation/);
});

test('retained allocation is included in subsequent live supervision budget',t=>{
 const f=fixture(t);f.native();
 const before=hostExportBudget(f.base,f.reservation.bytes,'copy',directoryBinding()),result=f.run();
 assert.equal(result.status,'PASSED');
 const after=hostExportBudget(f.base,f.reservation.bytes,'copy',directoryBinding());
 assert.equal(after.allocatedBytes,allocatedBytes([f.base]));
 assert(after.allocatedBytes>before.allocatedBytes);
 // This limit fits the measured original plus outstanding copy allowance, but
 // refuses once the real retained files also occupy the same reservation.
 const originalLimit=before.allocatedBytes+before.outstandingBytes;
 assert.throws(()=>hostExportBudget(f.base,originalLimit,'copy',directoryBinding()),/allocation exceeds/);
});

test('aliases, linked payloads and overlapping or occupied destinations fail closed',async t=>{
 for(const kind of ['alias','symlink','hardlink','overlap','occupied'])await t.test(kind,t=>{
  const f=fixture(t);f.native();
  if(kind==='alias'){
   fs.symlinkSync(f.output,join(f.base,'alias'));
   const r=exportHostProof({output:join(f.base,'alias'),reservation:f.reservation,releaseBinding:directoryBinding()});
   assert.equal(r.status,'FAILED');assert.match(r.failure,/canonical host output/);return;
  }
  if(kind==='symlink')fs.symlinkSync(join(f.output,'stderr.log'),join(f.observations,'http-native-Ab12/result.json'));
  if(kind==='hardlink')fs.linkSync(join(f.output,'stderr.log'),join(f.observations,'http-native-Ab12/result.json'));
  if(kind==='overlap')fs.symlinkSync(f.observations,join(f.output,'retained-proof'));
  if(kind==='occupied')fs.mkdirSync(join(f.output,'retained-proof'));
  const result=f.run();assert.equal(result.status,'FAILED');assert(result.failure);
 });
});
