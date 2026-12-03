import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {calibrationExportAllocation} from '../../scripts/enterprise/calibration-storage.mjs';
import {createOperatorAllocation,sourceOnlyBinding,boundedJSON,packProcessReceipt,readProcessReceipt,processReceiptLimit,roundAllocation,sha256,MiB,exportLimit,captureStartupDiagnostic,startupDiagnosticPaths,startupReceiptLimits} from '../../scripts/enterprise/operator-calibration.mjs';
function fixture(t){const parent=process.env.ALLOCATION_ARTIFACTS??tmpdir();fs.mkdirSync(parent,{recursive:true});const root=fs.mkdtempSync(join(parent,'allocation-contract-'));
 if(!process.env.ALLOCATION_ARTIFACTS)t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const here=join(root,'operator'),output=join(root,'source');fs.mkdirSync(here);return {root,here,output};}
const callerFiles=[{path:'terminal.json',role:'terminal',maxBytes:MiB},{path:'result.json',role:'result',maxBytes:MiB},{path:'manifest.json',role:'manifest',maxBytes:MiB}];
test('allocation charges sparse logical extents, physical blocks and directories at exact boundary',t=>{
 const {here}=fixture(t);fs.mkdirSync(join(here,'empty'));const file=join(here,'sparse');fs.writeFileSync(file,'');fs.truncateSync(file,MiB+1);
 const a=calibrationExportAllocation([here]);assert(a.chargedBytes>=MiB+4096+2*4096);assert(a.chargedBytes>a.allocatedBytes);
 assert.equal(calibrationExportAllocation([here],{reservedBytes:exportLimit-a.chargedBytes}).chargedBytes,exportLimit);
 assert.throws(()=>calibrationExportAllocation([here],{reservedBytes:exportLimit-a.chargedBytes+1}),/combined/);
 assert.throws(()=>calibrationExportAllocation([here,join(here,'empty')]),/overlapping/);
 fs.linkSync(file,join(here,'hardlink'));assert.throws(()=>calibrationExportAllocation([here]),/per-file|hardlink/);fs.unlinkSync(join(here,'hardlink'));
 fs.symlinkSync(file,join(here,'symlink'));assert.throws(()=>calibrationExportAllocation([here]),/regular/);
});
test('closed reservation admits maximum future terminal/result/manifest and self-measured final receipt',t=>{
 const f=fixture(t),ledger=createOperatorAllocation({...f,callerFiles});ledger.reserveSourceManifest(4096);
 // Measure actual existing bytes plus only their remaining growth, not a
 // second full copy. Terminal writes are exclusive and have no staging tree.
 const before=ledger.measure();ledger.write('terminal.json',Buffer.alloc(MiB,32));const after=ledger.measure();
 assert.equal(after.chargedBytes,before.chargedBytes-4096,'published receipt has settled its directory growth');ledger.write('result.json',Buffer.alloc(MiB,32));ledger.write('manifest.json',Buffer.alloc(MiB,32));
 const final=ledger.finalize(),receipt=JSON.parse(fs.readFileSync(join(f.here,final.receipt)));
 assert.deepEqual(receipt.afterFinalWrites,final.afterFinalWrites);assert.equal(receipt.self.bytes,MiB);
 assert(receipt.entries.some(e=>e.path==='terminal.json'));assert(final.afterFinalWrites.roots.includes(join(f.here,'allocation-final.json')));
 assert.throws(()=>ledger.write('result.json',Buffer.from('late')),/sealed/);
});
test('source-only dependencies are authenticated and neither exported nor silently omitted',t=>{
 const f=fixture(t);fs.writeFileSync(join(f.here,'dependency.mjs'),'frozen input');const binding=sourceOnlyBinding(f.here,'dependency.mjs');
 const ledger=createOperatorAllocation({...f,sourceOnly:[binding],callerFiles});assert(!ledger.roots().includes(join(f.here,'dependency.mjs')));
 fs.writeFileSync(join(f.here,'orphan.log'),'must count');assert(ledger.roots().includes(join(f.here,'orphan.log')));
 fs.writeFileSync(join(f.here,'dependency.mjs'),'replacement');assert.throws(()=>ledger.measure(),/binding|changed/);
 assert.throws(()=>sourceOnlyBinding(f.here,'orphan.log'),/dependency/);
 assert.throws(()=>createOperatorAllocation({...f,output:join(f.here,'nested'),callerFiles}),/disjoint/);
 fs.symlinkSync(f.here,join(f.root,'alias'));assert.throws(()=>createOperatorAllocation({...f,output:join(f.root,'alias','out'),callerFiles}),/canonical/);
});
test('bounded serialization refuses overflow, cycles, unsafe settings and foreign final files without truncation',t=>{
 const f=fixture(t);assert.throws(()=>boundedJSON({long:'\0'.repeat(1024)},4096,'fixture'),/limit/);
 const cyclic={};cyclic.self=cyclic;assert.throws(()=>boundedJSON(cyclic,4096,'fixture'),/cycle/);
 for(const n of [NaN,Infinity,-1,0,32*MiB,1.5,Number.MAX_SAFE_INTEGER,'1024'])assert.throws(()=>createOperatorAllocation({...f,callerFiles:[...callerFiles,{path:'unsafe',maxBytes:n}]}));
 const ledger=createOperatorAllocation({...f,callerFiles});fs.writeFileSync(join(f.here,'terminal.json'),'original');
 assert.throws(()=>ledger.write('terminal.json',Buffer.from('replacement')),/EEXIST/);assert.equal(fs.readFileSync(join(f.here,'terminal.json'),'utf8'),'original');
 assert.throws(()=>ledger.write('unreserved',Buffer.from('new')),/unreserved/);
});

const emitDiagnostic=(path,raw)=>{const fd=fs.openSync(path,'wx',0o600);try{fs.writeFileSync(fd,raw);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}};
const fsSnapshot=()=>({methods:{...fs},promises:{...fs.promises}});
function restored(before){for(const [k,v]of Object.entries(before.methods))assert.equal(fs[k],v,k);for(const [k,v]of Object.entries(before.promises))assert.equal(fs.promises[k],v,k);}
test('startup capture preserves zero/one/two synchronous API and copied buffers',async t=>{
 const {here}=fixture(t),path=join(here,'allocation-diagnostic.json.gz');
 for(const count of [0,1,2]){
  const before=fsSnapshot(),bytes=Buffer.from('bounded diagnostic');
  const result=await captureStartupDiagnostic(path,()=>{for(let n=0;n<count;n++)emitDiagnostic(n?path+'.attempt-2.gz':path,bytes);bytes.fill(0);return 42;});
  restored(before);assert.equal(result.value,42);assert.equal(result.error,undefined);assert.equal(result.diagnostics.length,count);
  assert.equal(result.raw,result.diagnostics[0]?.[1]);for(const [p,b]of result.diagnostics){assert.equal(b.toString(),'bounded diagnostic');assert(!fs.existsSync(p));}
 }
});
test('startup capture refuses finite path/count/size/mutation and deferred capabilities with full restoration',async t=>{
 const {here}=fixture(t),path=join(here,'allocation-diagnostic.json.gz'),first=Buffer.from('first retained');
 const cases={
  duplicate:()=>emitDiagnostic(path,first),third:()=>emitDiagnostic(path+'.attempt-3.gz',first),foreign:()=>emitDiagnostic(join(here,'foreign'),first),
  traversal:()=>emitDiagnostic(here+'/../'+here.split('/').at(-1)+'/allocation-diagnostic.json.gz.attempt-2.gz',first),
  oversized:()=>emitDiagnostic(path+'.attempt-2.gz',Buffer.alloc(16*MiB)),nonbuffer:()=>emitDiagnostic(path+'.attempt-2.gz','text'),
  callback:()=>fs.writeFile(path,first,()=>{}),promise:()=>fs.promises.writeFile(path,first),stream:()=>fs.createWriteStream(path),
  mutation:()=>fs.mkdirSync(join(here,'foreign-dir')),readwrite:()=>fs.openSync(join(here,'foreign'),'w+'),
  unclosed:()=>{const fd=fs.openSync(path+'.attempt-2.gz','wx');fs.writeFileSync(fd,first);},
  unwritten:()=>{const fd=fs.openSync(path+'.attempt-2.gz','wx');fs.closeSync(fd);},
  doubleWrite:()=>{const fd=fs.openSync(path+'.attempt-2.gz','wx');try{fs.writeFileSync(fd,Buffer.alloc(0));fs.writeFileSync(fd,first);}finally{fs.closeSync(fd);}},
  afterAwait:async()=>{await Promise.resolve();emitDiagnostic(path+'.attempt-2.gz',first);},
  caughtViolation:()=>{try{emitDiagnostic(path+'.attempt-3.gz',first);}catch{}},
  closeTwice:()=>{const fd=fs.openSync(path+'.attempt-2.gz','wx');fs.writeFileSync(fd,first);fs.closeSync(fd);fs.closeSync(fd);},
  syncClosed:()=>{const fd=fs.openSync(path+'.attempt-2.gz','wx');fs.writeFileSync(fd,first);fs.closeSync(fd);fs.fsyncSync(fd);}
 };
 for(const [name,action]of Object.entries(cases))await t.test(name,async()=>{
  const before=fsSnapshot();await assert.rejects(captureStartupDiagnostic(path,()=>{emitDiagnostic(path,first);return action();}),e=>{
   assert.match(e.message,/unadmitted|exclusive|limit|written and closed/);assert(e.startupDiagnostics[0][1].equals(first));return true;
  });restored(before);assert.deepEqual(fs.readdirSync(here),[]);
 });
 const before=fsSnapshot();let expired;
 await captureStartupDiagnostic(path,()=>{expired=fs.openSync;});
 assert.throws(()=>expired(path,'wx'),/unadmitted/);restored(before);
});
test('startup capture retains original exceptions, rejects unsafe inputs and restores read failures',async t=>{
 const {here,root}=fixture(t),path=join(here,'allocation-diagnostic.json.gz'),cause=Error('original observation failure');
 const before=fsSnapshot(),result=await captureStartupDiagnostic(path,()=>{emitDiagnostic(path,Buffer.from('one'));throw cause;});
 assert.equal(result.error,cause);assert.equal(cause.startupDiagnostics.length,1);restored(before);
 for(const bad of [null,17,'relative',here+'/../escape',here+'/'+'x'.repeat(4096),here+'/\0'])await assert.rejects(captureStartupDiagnostic(bad,()=>assert.fail('must not run')),/canonical bounded/);
 fs.symlinkSync(here,join(root,'alias'));const alias=join(root,'alias/file');
 const rejected=await captureStartupDiagnostic(alias,()=>emitDiagnostic(alias,Buffer.from('escape')));assert.match(rejected.error.message,/canonical startup/);restored(before);
 fs.symlinkSync(join(root,'missing'),path);
 await assert.rejects(captureStartupDiagnostic(path,()=>emitDiagnostic(path,Buffer.from('overwrite'))),/already exists/);assert(fs.lstatSync(path).isSymbolicLink());restored(before);
 const readError=await captureStartupDiagnostic(join(here,'other'),()=>fs.readFileSync(join(root,'missing')));assert.equal(readError.error.code,'ENOENT');restored(before);
});
test('startup admission reserves both exact diagnostic maxima and rolls back failed admission',t=>{
 const f=fixture(t),ledger=createOperatorAllocation({...f,callerFiles});ledger.reserveSourceManifest(4096);
 for(const p of startupDiagnosticPaths)assert.equal(ledger.future.get(p),16*MiB);
 const both=startupDiagnosticPaths.map(p=>[p,Buffer.alloc(16*MiB-1,65)]),mandatory=Object.keys(startupReceiptLimits).filter(p=>!startupDiagnosticPaths.includes(p)).map(p=>[p,Buffer.from('{}')]);
 ledger.admitStartup([...mandatory,...both]);const before=ledger.measure();
 for(const [p,raw]of both)ledger.write(p,raw);
 assert(ledger.measure().chargedBytes<=before.chargedBytes);assert(ledger.measure().chargedBytes<=128*MiB);
 assert.throws(()=>ledger.write(startupDiagnosticPaths[1],Buffer.from('overwrite')),/EEXIST/);
 const g=fixture(t),other=createOperatorAllocation({...g,callerFiles});
 const reservations=[...other.future];
 assert.throws(()=>other.admitStartup([both[0],both[0]],{diagnosticsOnly:true}),/unique/);
 assert.throws(()=>other.admitStartup([[startupDiagnosticPaths[0]+'.attempt-3.gz',Buffer.from('bad')]],{diagnosticsOnly:true}),/only startup/);
 assert.deepEqual([...other.future],reservations);
 for(let n=0;n<4;n++){const p=join(g.here,'ballast-'+n);fs.writeFileSync(p,'');fs.truncateSync(p,31*MiB);}
 assert.throws(()=>other.admitStartup(both,{diagnosticsOnly:true}),/reservation/);assert.deepEqual([...other.future],reservations);
 assert(!fs.existsSync(join(g.here,'host-qualification')));
});

test('startup capture rejects concurrent scopes without corrupting active restoration',async t=>{
 const {here}=fixture(t),path=join(here,'allocation-diagnostic.json.gz'),before=fsSnapshot();let release;
 const pending=captureStartupDiagnostic(path,()=>new Promise(resolve=>{release=resolve;}));
 await assert.rejects(captureStartupDiagnostic(path,()=>assert.fail('nested scope')),/already active/);
 release();assert.equal((await pending).diagnostics.length,0);restored(before);
});

test('startup publication preserves actual replaced roots and rejects symlink ancestors',t=>{
 const f=fixture(t),ledger=createOperatorAllocation({...f,callerFiles}),moved=join(f.root,'preserved-original');
 fs.writeFileSync(join(f.here,'prior'),'original');fs.renameSync(f.here,moved);fs.mkdirSync(f.here);fs.writeFileSync(join(f.here,'replacement'),'new owner');
 assert.throws(()=>ledger.write(startupDiagnosticPaths[0],Buffer.from('diagnostic')),/operator root replaced/);
 assert.equal(fs.readFileSync(join(moved,'prior'),'utf8'),'original');assert.equal(fs.readFileSync(join(f.here,'replacement'),'utf8'),'new owner');
 const g=fixture(t),other=createOperatorAllocation({...g,callerFiles}),outside=join(g.root,'outside');fs.mkdirSync(outside);fs.symlinkSync(outside,join(g.here,'host-qualification'));
 assert.throws(()=>other.write(startupDiagnosticPaths[1],Buffer.from('escape')),/regular/);assert.deepEqual(fs.readdirSync(outside),[]);assert(fs.lstatSync(join(g.here,'host-qualification')).isSymbolicLink());
});

// V260-R1: the capture remains exclusive until its owned async prepare settles.
test("V261 guarded async lifetime preserves first cause and restores after settlement",{timeout:5000},async t=>{
 const {here}=fixture(t),path=join(here,"allocation-diagnostic.json.gz"),target=join(here,"prior-evidence");
 fs.writeFileSync(target,"original");const before=fsSnapshot();
 for(const fail of [false,true]){
  let release,entered,settled=false;
  const gate=new Promise(r=>release=r),ready=new Promise(r=>entered=r);
  const original=Error("first owned failure",{cause:Error("original cause")});
  const pending=captureStartupDiagnostic(path,async()=>{
   entered();await gate;
   if(fail){assert.throws(()=>fs.writeFileSync(target,"escaped"),/unadmitted/);throw original;}
   return 42;
  });
  const observed=pending.then(value=>({value}),error=>({error})).finally(()=>{settled=true;});
  try{
   await ready;assert.equal(settled,false);
   await assert.rejects(captureStartupDiagnostic(path,()=>assert.fail("overlapping prepare")),/already active/);
   assert.notEqual(fs.writeFileSync,before.methods.writeFileSync);
  }finally{release();}
  const result=await observed;
  if(fail){assert.equal(result.error,original);assert.equal(result.error.cause,original.cause);assert.deepEqual(result.error.startupDiagnostics,[]);}
  else{assert.equal(result.value.value,42);assert.equal(result.value.error,undefined);}
  restored(before);assert.equal(fs.readFileSync(target,"utf8"),"original");
  assert.equal((await captureStartupDiagnostic(path,()=>17)).value,17);restored(before);
 }
});


// V264-R1/R2: thrown values are not success sentinels or metadata containers.
for(const mode of ["sync","async"])for(const [kind,make]of [
 ["undefined",()=>undefined],["null",()=>null],["false",()=>false],["zero",()=>0],["empty-string",()=>""],
 ["frozen",()=>Object.freeze(Error("first failure",{cause:Error("original cause")}))],
 ["immutable",()=>Object.defineProperty(Error("first failure",{cause:Error("original cause")}),"startupDiagnostics",{value:"prior metadata",writable:false})],
 ["setter",()=>Object.defineProperty(Error("first failure",{cause:Error("original cause")}),"startupDiagnostics",{set(){throw Error("metadata setter");}})]
])test("V267 capture preserves "+mode+" / "+kind,async t=>{
 const {here}=fixture(t),path=join(here,"allocation-diagnostic.json.gz"),before=fsSnapshot(),reason=make(),cause=reason?.cause;
 const first=Buffer.from("first bounded diagnostic"),second=Buffer.from("second bounded diagnostic");let observed;
 const result=await captureStartupDiagnostic(path,()=>{
  emitDiagnostic(path,first);emitDiagnostic(path+".attempt-2.gz",second);
  if(mode==="sync")throw reason;return Promise.resolve().then(()=>{throw reason;});
 },{onFailure:failure=>{observed=failure;throw Error("observer must not replace first failure");}});
 assert.equal(result.failed,true);assert.equal(result.error,reason);assert.equal(result.error?.cause,cause);
 assert.equal(observed.failed,true);assert.equal(observed.error,reason);assert.equal(observed.diagnostics,result.diagnostics);
 assert.deepEqual(result.diagnostics,[[path,first],[path+".attempt-2.gz",second]]);
 for(const [p,b]of result.diagnostics){assert(b.length<16*MiB);assert(!fs.existsSync(p));}
 if(kind==="immutable")assert.equal(reason.startupDiagnostics,"prior metadata");
 restored(before);assert.equal((await captureStartupDiagnostic(path,()=>undefined)).failed,false);restored(before);
});
for(const reason of [undefined,null,false,0,""])test("V267 incomplete capture retains first falsy reason: "+String(reason),async t=>{
 const {here}=fixture(t),path=join(here,"allocation-diagnostic.json.gz"),before=fsSnapshot();let observed,actual,rejected=false;
 try{await captureStartupDiagnostic(path,()=>{
  const fd=fs.openSync(path,"wx");fs.writeFileSync(fd,Buffer.from("bounded incomplete output"));throw reason;
 },{onFailure:failure=>{observed=failure;}});}catch(error){actual=error;rejected=true;}
 assert(rejected);assert.equal(actual,reason);assert.equal(observed.error,reason);assert.equal(observed.failed,true);
 assert.deepEqual(observed.diagnostics,[[path,Buffer.from("bounded incomplete output")]]);restored(before);
});


function preparedReservationFixture(t){
 const f=fixture(t);
 fs.writeFileSync(join(f.here,"actual-runtime-manifest.json"),Buffer.alloc(2527232,32));
 fs.writeFileSync(join(f.here,"other-existing.json"),Buffer.alloc(487424,32));
 // Keep the historical near-limit workload after removing duplicate process log storage.
 const ballast=join(f.here,'separately-retained-proof');fs.writeFileSync(ballast,'');fs.truncateSync(ballast,roundAllocation(processReceiptLimit)-MiB);
 const contract=[...callerFiles,{path:"owner-records.json",role:"owner",maxBytes:7*MiB}];
 const ledger=createOperatorAllocation({...f,callerFiles:contract});
 const receipts=Object.keys(startupReceiptLimits).filter(p=>!startupDiagnosticPaths.includes(p)).map(p=>[p,Buffer.from("{}\n")]);
 return {...f,ledger,receipts,contract};
}
test("V272 coherent source and receipt admission keeps reserved owner headroom and exact bytes",t=>{
 const f=preparedReservationFixture(t),source=Buffer.alloc(5993446,65),path="host-qualification/source-manifest.json.gz";
 const before=f.ledger.measure();assert.equal(before.chargedBytes,129323008);
 const old=createOperatorAllocation({...f,callerFiles:f.contract});old.reserveSourceManifest(source.length);
 assert.throws(()=>old.measure(),/combined calibration\/operator export reservation/);
 f.ledger.admitStartup(f.receipts,{sourceManifest:source});
 const admitted=f.ledger.measure();assert(admitted.chargedBytes<128*MiB);
 assert.equal(f.ledger.future.get("allocation-final.json"),MiB);
 assert.equal(f.ledger.future.get("terminal.json"),MiB);
 assert.equal(f.ledger.future.get("live-active-capacity.json"),MiB);
 source[0]=66;assert.throws(()=>f.ledger.write(path,source),/prepared startup bytes changed/);
 assert(!fs.existsSync(join(f.here,path)));source[0]=65;
 for(const [p,b]of f.receipts)f.ledger.write(p,b);
 f.ledger.write(path,source);assert(fs.readFileSync(join(f.here,path)).equals(source));
 assert(f.ledger.measure().chargedBytes<=admitted.chargedBytes,"no duplicate source or receipt charging");
 assert.equal(f.ledger.future.get("allocation-final.json"),MiB);
 assert.equal(f.ledger.future.get("terminal.json"),MiB);
 assert.throws(()=>f.ledger.write(path,Buffer.from("duplicate")),/EEXIST/);
 t.diagnostic(JSON.stringify({before:before.chargedBytes,admitted:admitted.chargedBytes,after:f.ledger.measure().chargedBytes,ownerHeadroom:MiB}));
});
test("V272 rejected coherent admission rolls back source and receipt reservations atomically",t=>{
 const f=preparedReservationFixture(t),prior=[...f.ledger.future];
 const receipts=[...f.receipts,...startupDiagnosticPaths.map(p=>[p,Buffer.alloc(16*MiB-1)])];
 assert.throws(()=>f.ledger.admitStartup(receipts,{sourceManifest:Buffer.alloc(12*MiB)}),/combined calibration\/operator export reservation/);
 assert.deepEqual([...f.ledger.future],prior);assert(!fs.existsSync(join(f.here,"host-qualification")));
 assert.equal(f.ledger.future.get("allocation-final.json"),MiB);
});
test("V272 prepared publication failure removes only its owned partial inode and closes descriptor",t=>{
 for(const fault of ["write","physical-overflow"]){
  const f=preparedReservationFixture(t),source=Buffer.alloc(5993446),path="host-qualification/source-manifest.json.gz",target=join(f.here,path);
  f.ledger.admitStartup(f.receipts,{sourceManifest:source});
  fs.writeFileSync(join(f.here,"prior-evidence"),"preserve");
  const open=fs.openSync,write=fs.writeFileSync,stat=fs.lstatSync;let fd,reason=Error("partial source write sentinel");
  fs.openSync=function(p,...a){const value=open.call(fs,p,...a);if(p===target)fd=value;return value;};
  fs.writeFileSync=function(p,b,...a){if(fault==="write"&&p===fd){write.call(fs,p,b.subarray(0,4096),...a);throw reason;}return write.call(fs,p,b,...a);};
  fs.lstatSync=function(p,...a){const value=stat.call(fs,p,...a);if(fault==="physical-overflow"&&p===target)value.blocks=128*MiB/512;return value;};
  let error;try{f.ledger.write(path,source);}catch(e){error=e;}finally{fs.openSync=open;fs.writeFileSync=write;fs.lstatSync=stat;}
  assert(error);if(fault==="write")assert.equal(error,reason);else assert.match(error.message,/reservation/);
  assert(!fs.existsSync(target));assert.throws(()=>fs.fstatSync(fd),{code:"EBADF"});
  assert.equal(fs.readFileSync(join(f.here,"prior-evidence"),"utf8"),"preserve");
  assert(f.ledger.measure().chargedBytes<=128*MiB);assert.equal(f.ledger.future.get("allocation-final.json"),MiB);
 }
});


test('large process records restore byte-exact legacy JSON from the two bounded raw logs',()=>{
 const stdout=Buffer.alloc(2*MiB,0),stderr=Buffer.alloc(2*MiB,255);
 const record={status:17,stdout:stdout.toString(),stderr:stderr.toString(),stdoutBase64:stdout.toString('base64'),stderrBase64:stderr.toString('base64'),error:'retained failure'};
 const logs=new Map([['calibration.stdout.log',stdout],['calibration.stderr.log',stderr]]);
 const expected=boundedJSON(record,processReceiptLimit,'original'),packed=packProcessReceipt(record);
 assert(packed.length<4096);assert.deepEqual(readProcessReceipt(packed,p=>logs.get(p)),expected);
 assert.throws(()=>readProcessReceipt(packed,p=>logs.get(p).subarray(1)),/log readback/);
 const corrupted=Buffer.from(stderr);corrupted[0]=0;
 assert.throws(()=>readProcessReceipt(packed,p=>p.includes('stderr')?corrupted:stdout),/log readback/);
 assert.throws(()=>readProcessReceipt(packed.subarray(0,-3),p=>logs.get(p)));
 assert.deepEqual(readProcessReceipt(expected,p=>logs.get(p)),expected);
 assert.throws(()=>packProcessReceipt({...record,stdout:'unrelated'}),/log text/);
});


function proofTree(root){
 const entries=[];
 function walk(path){
  const absolute=join(root,path),st=fs.lstatSync(absolute);
  entries.push({path,dev:st.dev,ino:st.ino,mode:st.mode,bytes:st.size,blocks:st.blocks,
   mtimeMs:st.mtimeMs,ctimeMs:st.ctimeMs,sha256:st.isFile()?sha256(fs.readFileSync(absolute)):null});
  if(st.isDirectory())for(const name of fs.readdirSync(absolute).sort())walk(join(path,name));
 }
 walk('');return entries;
}
function proofFixture(t){
 const f=fixture(t),raw=Buffer.from([0,255,42,0,13]),chunk='chunks/'+sha256(raw)+'.raw';
 fs.mkdirSync(join(f.output,'chunks'),{recursive:true});fs.mkdirSync(join(f.output,'manifests'));
 fs.writeFileSync(join(f.output,chunk),raw,{mode:0o400});fs.writeFileSync(join(f.output,'calibration.json'),'{}');
 return {...f,raw,chunk};
}
function verifyProofReadback(f,original,manifest){
 assert.deepEqual(proofTree(f.output),original);
 const readback=[];
 for(const entry of original.filter(e=>e.sha256)){
  const target=join(f.here,'host-qualification',entry.path),copy=fs.lstatSync(target);
  const src=fs.readFileSync(join(f.output,entry.path)),dst=fs.readFileSync(target);
  assert.deepEqual(dst,src);assert.equal(sha256(dst),entry.sha256);
  assert.equal(copy.nlink,1);assert.notDeepEqual([copy.dev,copy.ino],[entry.dev,entry.ino]);
  readback.push({path:entry.path,sourceSha256:sha256(src),destinationSha256:sha256(dst),bytes:dst.length,
   sourceMode:entry.mode,sourceInode:entry.ino,destinationInode:copy.ino,sourceDev:entry.dev,destinationDev:copy.dev});
 }
 assert.deepEqual(manifest,original.filter(e=>e.sha256).map(({path,bytes,sha256})=>({path,bytes,sha256})));
 return readback;
}
for(const over of [false,true])test('proof-copy admission '+(over?'refuses one destination allocation unit over':'fits exactly with unproven backing'),t=>{
 const f=proofFixture(t),original=proofTree(f.output),unit=Math.max(4096,fs.statfsSync(f.here).bsize);
 // Use unmaterialized receipt reservations to approach the real 128 MiB cap.
 // A read-only control ledger sizes the last reservation at the copy boundary.
 const options={...f,callerFiles:[...callerFiles,{path:'other-receipt',maxBytes:31*MiB}]};
 const control=createOperatorAllocation(options);control.observeClosedSource({cleanupConfirmed:true});control.admitProofCopies();
 const ledger=createOperatorAllocation(options);ledger.observeClosedSource({cleanupConfirmed:true});
 ledger.reserveSourceManifest(exportLimit-control.measure().chargedBytes-unit+(over?unit:0));
 const prior=[...ledger.future],before=proofTree(f.here),current=calibrationExportAllocation([f.here]).chargedBytes;
 if(over){
  let admission;
  assert.throws(()=>ledger.admitProofCopies(),e=>{
   assert.equal(e.code,'PROOF_COPY_CAPACITY');admission=e.admission;
   assert.deepEqual(JSON.parse(e.message.slice(e.message.indexOf('{'))),admission);return true;
  });
  assert.equal(admission.stage,'proof-copy');assert.equal(admission.retainedSourceChargeBytes,calibrationExportAllocation([f.output]).chargedBytes);
  assert.equal(admission.currentDestinationChargeBytes,current);assert.equal(admission.incrementalDestinationPhysicalLowerBoundBytes,2*unit);
  assert.equal(admission.stagingEntryBytes,unit);assert.equal(admission.peakStagedFileBytesIncludedInCopy,unit);
  assert.equal(admission.allocationUnitBytes,unit);assert.equal(admission.availableForProofFilesBytes,unit);
  assert.equal(admission.limitBytes,exportLimit);assert.equal(admission.deficitBytes,unit);
  assert.equal(admission.requiredBytes,admission.retainedSourceChargeBytes+current+2*unit+unit+admission.outstandingReservationBytes);
  assert.equal(admission.provenance.sourceRoot,f.output);assert.equal(admission.provenance.destinationRoot,join(f.here,'host-qualification'));
  assert.match(admission.provenance.closedInventorySha256,/^[a-f0-9]{64}$/);assert(admission.sourcePreserved&&!admission.cleanupAuthorized);
  assert.deepEqual([...ledger.future],prior);assert.throws(()=>ledger.copyProof(),/admitted proof copy required/);
  ledger.verifyClosedSource();assert.deepEqual(proofTree(f.output),original);assert.deepEqual(proofTree(f.here),before);
  t.diagnostic(JSON.stringify({proofCase:'one-unit-over',admission,sourceAfter:original,destinationBeforeAndAfter:before}));
 }else{
  ledger.admitProofCopies();const pre=ledger.measure();assert.equal(pre.chargedBytes,exportLimit);
  assert.equal(pre.proofFileBytes,2*unit);assert.equal(pre.stagingEntryBytes,unit);assert.equal(pre.peakStagedFileBytes,unit);
  const readback=verifyProofReadback(f,original,ledger.copyProof());ledger.verifyClosedSource();
  t.diagnostic(JSON.stringify({proofCase:'exact-fit',pre,readback}));
 }
});
test('proof-copy closed-source guard reports copy projection while preserving the earlier reservation limit',t=>{
 const f=proofFixture(t),original=proofTree(f.output),before=proofTree(f.here);
 const ledger=createOperatorAllocation({...f,callerFiles:[...callerFiles,{path:'other-one',maxBytes:30*MiB},{path:'other-two',maxBytes:18*MiB}]});
 assert.throws(()=>ledger.observeClosedSource({cleanupConfirmed:true}),e=>{
  const a=e.admission;assert.equal(a.stage,'closed-source');assert(a.currentStageRequiredBytes>exportLimit);
  assert(a.proofCopyRequiredBytes<exportLimit);assert.equal(a.deficitBytes,a.currentStageRequiredBytes-exportLimit);
  assert.equal(a.incrementalDestinationPhysicalLowerBoundBytes,2*a.allocationUnitBytes);
  t.diagnostic(JSON.stringify({proofCase:'closed-source-overflow',admission:a}));return true;
 });
 ledger.verifyClosedSource();assert.deepEqual(proofTree(f.output),original);assert.deepEqual(proofTree(f.here),before);
});
test('proof-copy reports an already over-cap destination before touching it',t=>{
 const f=proofFixture(t),original=proofTree(f.output),ledger=createOperatorAllocation({...f,callerFiles});
 ledger.observeClosedSource({cleanupConfirmed:true});ledger.admitProofCopies();
 // A published but unsettled file already occupies destination blocks. Its
 // prospective retry reservation is separate from the absent file lower bound.
 fs.mkdirSync(join(f.here,'host-qualification'));fs.copyFileSync(join(f.output,'calibration.json'),join(f.here,'host-qualification/calibration.json'));
 const orphan=join(f.here,'prior-stage.tmp');fs.writeFileSync(orphan,'retained staging evidence');
 const before=proofTree(f.here),stat=fs.lstatSync,unit=Math.max(4096,fs.statfsSync(f.here).bsize);
 const priorCharge=calibrationExportAllocation([f.here]).chargedBytes,priorOrphanCharge=Math.max(unit,stat(orphan).blocks*512);
 // Model the blocks of an earlier allocation without a large fixture file.
 const blocks=(exportLimit+unit)/512;
 const mock=t.mock.method(fs,'lstatSync',(path,...args)=>{const st=stat(path,...args);if(path===orphan)st.blocks=blocks;return st;});
 try{
  assert.throws(()=>ledger.copyProof(),e=>{
   const a=e.admission;assert.equal(a.currentDestinationChargeBytes,priorCharge-priorOrphanCharge+blocks*512);
   assert.equal(a.incrementalDestinationPhysicalLowerBoundBytes,unit);assert.equal(a.unsettledExistingCopyReservationBytes,unit);
   assert.equal(a.availableForProofFilesBytes,0);assert.equal(a.deficitBytes,a.requiredBytes-exportLimit);
   assert.equal(a.stage,'proof-copy');assert(a.cleanupAuthorized===false&&a.sourcePreserved);
   t.diagnostic(JSON.stringify({proofCase:'modeled-existing-destination-overflow',modeledBlocks:blocks,admission:a}));return true;
  });
 }finally{mock.mock.restore();}
 assert.deepEqual(proofTree(f.here),before);assert.deepEqual(proofTree(f.output),original);ledger.verifyClosedSource();
});
test('proof-copy charges independent files using the modeled proof filesystem allocation unit',t=>{
 const f=proofFixture(t),original=proofTree(f.output),statfs=fs.statfsSync,sourceUnit=Math.max(4096,statfs(f.output).bsize),destinationUnit=4*sourceUnit;
 // Model a destination filesystem with larger blocks. Reads, writes and inode
 // identity checks still use the real files under the two fixture roots.
 const proofRoot=join(f.here,'host-qualification');fs.mkdirSync(proofRoot);
 t.mock.method(fs,'statfsSync',(p,...args)=>{const st=statfs(p,...args);if(p===proofRoot||p.startsWith(proofRoot+'/'))st.bsize=destinationUnit;return st;});
 const ledger=createOperatorAllocation({...f,callerFiles});ledger.observeClosedSource({cleanupConfirmed:true});ledger.admitProofCopies();
 const pre=ledger.measure();assert.equal(pre.proofFileBytes,2*destinationUnit);assert.equal(pre.stagingEntryBytes,destinationUnit);
 assert.equal(pre.sourceProofBytes,calibrationExportAllocation([f.output]).chargedBytes);
 t.diagnostic(JSON.stringify({proofCase:'modeled-distinct-backing',sourceUnit,destinationUnit,pre,readback:verifyProofReadback(f,original,ledger.copyProof())}));
});
for(const fault of ['corrupt','truncate','replace','mode'])test('proof-copy refuses changed source before destination mutation / '+fault,t=>{
 const f=proofFixture(t),ledger=createOperatorAllocation({...f,callerFiles}),target=join(f.output,f.chunk),before=proofTree(f.here);
 ledger.observeClosedSource({cleanupConfirmed:true});
 const afterAdmission=fault==='truncate'||fault==='mode';if(afterAdmission)ledger.admitProofCopies();
 if(fault==='corrupt')fs.writeFileSync(join(f.output,'calibration.json'),'[]');
 if(fault==='truncate')fs.truncateSync(join(f.output,'calibration.json'),1);
 if(fault==='replace'){fs.renameSync(target,join(f.root,'displaced'));fs.writeFileSync(target,f.raw,{mode:0o400});}
 if(fault==='mode')fs.chmodSync(target,0o640);
 const changed=proofTree(f.output);
 assert.throws(()=>afterAdmission?ledger.copyProof():ledger.admitProofCopies(),/retained proof source changed/);
 assert.deepEqual(proofTree(f.output),changed);assert.deepEqual(proofTree(f.here),before);
 t.diagnostic(JSON.stringify({proofCase:fault,afterAdmission,sourceAfter:changed,destinationBeforeAndAfter:before}));
});
for(const fault of ['corrupt','truncated'])test('proof-copy refuses a '+fault+' destination on retry before publishing siblings',t=>{
 const f=proofFixture(t),ledger=createOperatorAllocation({...f,callerFiles}),original=proofTree(f.output);
 ledger.observeClosedSource({cleanupConfirmed:true});ledger.admitProofCopies();
 const target=join(f.here,'host-qualification',f.chunk);
 fs.mkdirSync(join(f.here,'host-qualification/chunks'),{recursive:true});
 fs.writeFileSync(target,fault==='corrupt'?Buffer.alloc(f.raw.length):f.raw.subarray(1));
 const before=proofTree(f.here);
 assert.throws(()=>ledger.copyProof(),/destination readback|length changed/);
 assert.deepEqual(proofTree(f.here),before);assert.deepEqual(proofTree(f.output),original);ledger.verifyClosedSource();
 t.diagnostic(JSON.stringify({proofCase:'destination-'+fault,original,destinationBeforeAndAfter:before}));
});
test('sealed proof copies retain both physical charges and resume after an interrupted staging write',t=>{
 const f=fixture(t),ledger=createOperatorAllocation({...f,callerFiles});
 const raw=Buffer.alloc(196608,83),chunk='chunks/'+sha256(raw)+'.raw';
 fs.mkdirSync(join(f.output,'chunks'),{recursive:true});fs.mkdirSync(join(f.output,'manifests'));
 fs.writeFileSync(join(f.output,chunk),raw);fs.writeFileSync(join(f.output,'calibration.json'),'{}');
 assert.throws(()=>ledger.observeClosedSource({cleanupConfirmed:false}),/still owns/);
 const original=proofTree(f.output);ledger.observeClosedSource({cleanupConfirmed:true});const before=ledger.measure();ledger.admitProofCopies();
 const pre=ledger.measure();assert.equal(pre.sourceProofBytes,before.sourceProofBytes);
 assert.equal(pre.byProducer['proof-copy'],raw.length+4096);assert.equal(pre.byProducer['host-qualification/calibration.json'],undefined);
 const write=fs.writeFileSync,interrupted=Error('proof copy interrupted');
 const injection=t.mock.method(fs,'writeFileSync',function(fd,b,...rest){
  if(Buffer.isBuffer(b)&&b.equals(raw)){write.call(fs,fd,b.subarray(0,4096),...rest);throw interrupted;}
  return write.call(fs,fd,b,...rest);
 });
 try{assert.throws(()=>ledger.copyProof(),e=>e===interrupted);}finally{injection.mock.restore();}
 const dir=join(f.here,'host-qualification/chunks'),[orphan]=fs.readdirSync(dir),partial=join(dir,orphan);
 const id=fs.lstatSync(partial).ino;assert.deepEqual(fs.readFileSync(partial),raw.subarray(0,4096));
 assert(ledger.measure().destinationChargedBytes>pre.destinationChargedBytes);
 assert.equal(ledger.measure().byProducer['proof-copy'],raw.length);
 ledger.verifyClosedSource();assert.deepEqual(proofTree(f.output),original);const retry=ledger.measure();
 const readback=verifyProofReadback(f,original,ledger.copyProof());
 t.diagnostic(JSON.stringify({proofCase:'interruption-and-retry',pre,retry,orphanBytes:fs.statSync(partial).size,orphanInode:id,readback}));
 assert.equal(fs.lstatSync(partial).ino,id);assert.equal(ledger.measure().byProducer['proof-copy'],undefined);
 assert.equal(ledger.measure().sourceProofBytes,pre.sourceProofBytes);assert.deepEqual(fs.readFileSync(join(f.output,chunk)),raw);
 fs.writeFileSync(join(f.output,chunk),Buffer.alloc(raw.length));assert.throws(()=>ledger.verifyClosedSource(),/source changed/);
});
