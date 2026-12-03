import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,dirname,basename} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {gzipSync,gunzipSync,inflateRawSync} from 'node:zlib';
import {tap} from 'node:test/reporters';
import {captureRelease} from '../../scripts/release/capture.mjs';
import {diagnosticStore,decodeDiagnostic,compactDiagnostics,verifyDiagnosticCapture,diagnosticLimits} from '../../scripts/release/bounded-tap-reporter.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const reporter=new URL('../../scripts/release/bounded-tap-reporter.mjs',import.meta.url).pathname;
const childEnv=()=>{const env={...process.env};delete env.NODE_TEST_CONTEXT;return env;};
function fixture(t){
 const root=fs.mkdtempSync(join(tmpdir(),'bounded-tap-'));
 t.after(()=>{
  if(process.env.V226_FOCUSED_EVIDENCE_DIR){
   const files=[];
   function visit(p){for(const n of fs.readdirSync(p)){const path=join(p,n),st=fs.lstatSync(path);if(st.isDirectory())visit(path);else if(st.isFile()){const b=fs.readFileSync(path);files.push({path:path.slice(root.length+1),bytes:b.length,sha256:sha(b),base64:b.toString('base64')});}}}
   visit(root);const raw=Buffer.from(JSON.stringify({files})),packed=gzipSync(raw,{level:9});
   assert(packed.length<32*1024**2);assert.deepEqual(gunzipSync(packed),raw);
   fs.writeFileSync(join(process.env.V226_FOCUSED_EVIDENCE_DIR,basename(root)+'.json.gz'),packed,{flag:'wx'});
  }
  fs.rmSync(root,{recursive:true,force:true});
 });return root;
}
const collect=async source=>{let s='';for await(const chunk of source)s+=chunk;return s;};
test('diagnostic-only transform preserves every other TAP event byte for byte and independently decodes full messages',async t=>{
 const root=fixture(t),message=JSON.stringify({before:Array(3000).fill({path:'fixture/日本語',sha256:'a'.repeat(64)}),after:Array(3000).fill({path:'fixture/日本語',sha256:'a'.repeat(64)})});
 const events=[{type:'test:start',data:{nesting:0,name:'assertion'}},{type:'test:diagnostic',data:{nesting:1,message}},{type:'test:pass',data:{nesting:0,testNumber:1,name:'assertion',details:{duration_ms:1,type:'test'}}},{type:'test:plan',data:{nesting:0,count:1}},...['tests 1','suites 0','pass 1','fail 0','cancelled 0','skipped 0','todo 0'].map(message=>({type:'test:diagnostic',data:{nesting:0,message}}))];
 const compact=[];for await(const e of compactDiagnostics(events,join(root,'diagnostics')))compact.push(e);
 for(let i=0;i<events.length;i++)if(i!==1)assert.deepEqual(compact[i],events[i]);
 const ref=JSON.parse(compact[1].data.message.slice('LOSSLESS_DIAGNOSTIC '.length)),file=resolve(ref.path),packed=fs.readFileSync(file);
 // Independent decoder: do not call production decodeDiagnostic here.
 const decoded=inflateRawSync(packed.subarray(44),{maxOutputLength:ref.decodedBytes});
 assert.equal(decoded.length,ref.decodedBytes);assert.equal(sha(decoded),ref.decodedSha256);assert.equal(decoded.toString(),message);
 compact[1]={...compact[1],data:{...compact[1].data,message:decoded.toString()}};
 assert.equal(await collect(tap(compact)),await collect(tap(events)));
 t.diagnostic(JSON.stringify({decodedBytes:ref.decodedBytes,decodedSha256:ref.decodedSha256,storedBytes:ref.storedBytes,storedSha256:ref.storedSha256}));
});
test('actual >8MB diagnostic growth has bounded complete TAP with unchanged enumeration and all final counts',async t=>{
 const root=fixture(t),file=join(root,'growth.test.mjs');
 fs.writeFileSync(file,`import test from 'node:test';import assert from 'node:assert/strict';for(let i=0;i<6;i++)test('case '+i,t=>{assert.equal(i>=0,true);t.diagnostic(JSON.stringify({case:i,before:'界'.repeat(600000),after:'界'.repeat(600000)}));});`);
 const options={cwd:root,env:childEnv(),output:join(root,'captures'),stem:'growth',timeoutMs:30000,maxBuffer:8e6};
 const r=await captureRelease({...options,compactDiagnostics:true,argv:[process.execPath,'--test','--test-concurrency=1','--test-reporter='+reporter,file]});
 assert.equal(r.status,0,r.stderr);assert.equal(r.error,null);assert(r.capture.complete);assert(r.stdout.length<15000);assert.equal(r.capture.diagnostics.files,6);
 for(const [name,value] of Object.entries({tests:6,pass:6,fail:0,cancelled:0,skipped:0,todo:0}))assert.match(r.stdout,new RegExp('^# '+name+' '+value+'$','m'));
 for(let i=0;i<6;i++)assert.match(r.stdout,new RegExp('ok '+(i+1)+' - case '+i));
 const refs=[...r.stdout.matchAll(/^# LOSSLESS_DIAGNOSTIC (.*)$/gm)].map(m=>JSON.parse(m[1]));assert.equal(refs.length,6);
 for(const ref of refs){const b=fs.readFileSync(resolve(root,ref.path)),raw=inflateRawSync(b.subarray(44),{maxOutputLength:ref.decodedBytes});assert.equal(raw.length,ref.decodedBytes);assert.equal(sha(raw),ref.decodedSha256);const value=JSON.parse(raw);assert.equal(value.before,'界'.repeat(600000));assert.equal(value.after,value.before);}
 assert(refs.reduce((n,r)=>n+r.decodedBytes,0)>8000000);
 const original=await captureRelease({...options,argv:[process.execPath,'--test','--test-concurrency=1','--test-reporter=tap',file]});
 assert.equal(original.error.code,'ENOBUFS');assert.equal(original.capture.complete,false);assert.equal(original.capture.streams.stdout.bytes,8000000);
 t.diagnostic(JSON.stringify({compact:r.capture,original:original.capture,originalError:original.error}));
});
test('real fail, skip, todo and cancellation counts remain identical to standard TAP; failures stay failures',async t=>{
 const root=fixture(t),file=join(root,'counts.test.mjs');
 fs.writeFileSync(file,`import test from 'node:test';import assert from 'node:assert/strict';test('pass',t=>t.diagnostic('x'.repeat(5000)));test('fail',()=>assert.fail('visible failure'));test('skip',{skip:true},()=>{});test('todo',{todo:true},()=>assert.fail('todo failure'));test('cancel',{timeout:30},async()=>{await new Promise(r=>setTimeout(r,100));});`);
 const results=[];
 for(const compact of [false,true])results.push(await captureRelease({argv:[process.execPath,'--test','--test-reporter='+(compact?reporter:'tap'),file],cwd:root,env:childEnv(),output:join(root,'captures'),stem:'counts',timeoutMs:5000,compactDiagnostics:compact}));
 for(const r of results){assert.equal(r.status,1);assert.equal(r.error,null);assert(r.capture.complete);assert.match(r.stdout,/not ok .* - fail/);assert.match(r.stdout,/visible failure/);}
 for(const key of ['tests','pass','fail','skipped','todo','cancelled'])assert.equal(results[0].stdout.match(new RegExp('^# '+key+' (\\d+)$','m'))[1],results[1].stdout.match(new RegExp('^# '+key+' (\\d+)$','m'))[1]);
 assert.match(results[1].stdout,/^# cancelled 1$/m);
});
test('missing, corrupt, truncated, trailing, oversize and foreign diagnostic artifacts fail closed',t=>{
 const root=fixture(t),dir=join(root,'diagnostics'),store=diagnosticStore(dir),ref=store('full diagnostic '.repeat(1000)),path=join(dir,ref.path),raw=fs.readFileSync(path);
 assert.equal(decodeDiagnostic(dir,ref).toString(),'full diagnostic '.repeat(1000));
 for(const bad of [raw.subarray(0,raw.length-1),Buffer.concat([raw,Buffer.from('extra')]),Buffer.alloc(raw.length)]){fs.writeFileSync(path,bad);assert.throws(()=>decodeDiagnostic(dir,ref));}
 fs.writeFileSync(path,raw);assert.throws(()=>decodeDiagnostic(dir,{...ref,decodedBytes:1}));assert.throws(()=>decodeDiagnostic(dir,{...ref,decodedBytes:diagnosticLimits.file+1}));
 assert.throws(()=>decodeDiagnostic(dir,{...ref,path:'../escape'}));
 fs.unlinkSync(path);assert.throws(()=>decodeDiagnostic(dir,ref),/ENOENT/);
 assert.throws(()=>verifyDiagnosticCapture('# LOSSLESS_DIAGNOSTIC '+JSON.stringify({...ref,path:'diagnostics/'+ref.path})+'\n',dir,root),/ENOENT/);
 fs.writeFileSync(path,raw);assert.throws(()=>verifyDiagnosticCapture('',dir,root),/unreferenced/);
 assert.throws(()=>store('x'.repeat(diagnosticLimits.file+1)),/decoded bound/);
 // Rebind outer identity so these exercise the decoder, not merely SHA refusal.
 for(const kind of ['truncated','trailing','expansion']){
  let packed=kind==='truncated'?raw.subarray(0,raw.length-1):kind==='trailing'?Buffer.concat([raw,Buffer.from('extra')]):Buffer.from(raw);
  if(kind==='expansion')packed.writeBigUInt64BE(1n,4);
  const storedSha256=sha(packed),bad={...ref,storedSha256,path:storedSha256+'.diag',storedBytes:packed.length,...(kind==='expansion'?{decodedBytes:1}:{})};
  fs.writeFileSync(join(dir,bad.path),packed);assert.throws(()=>decodeDiagnostic(dir,bad),undefined,kind);
 }
});
test('raw stream references hash original binary bytes, not decoded strings or compressed payload',async t=>{
 const root=fixture(t),r=await captureRelease({argv:[process.execPath,'-e','process.stdout.write(Buffer.from([255,0,195,10]))'],cwd:root,env:process.env,output:root,stem:'binary',timeoutMs:5000});
 const raw=Buffer.from([255,0,195,10]);assert.equal(r.capture.streams.stdout.bytes,4);assert.equal(r.capture.streams.stdout.sha256,sha(raw));assert.deepEqual(fs.readFileSync(r.capture.streams.stdout.path),raw);
});
test('actual release entry writes bounded reference report with correct final counts and no raw duplication',async t=>{
 const root=fixture(t),file=join(root,'entry.test.mjs');
 fs.writeFileSync(file,`import test from 'node:test';test('entry assertion',t=>t.diagnostic('complete diagnostic '.repeat(200000)));`);
 const r=await captureRelease({argv:[process.execPath,new URL('../../scripts/release/verify.mjs',import.meta.url).pathname,'full-release-regression'],cwd:root,env:childEnv(),output:join(root,'controller'),stem:'entry',timeoutMs:15000});
 assert.equal(r.status,0,r.stderr);
 const report=JSON.parse(fs.readFileSync(join(root,'evidence/generated/release/full-release-regression.json')));
 assert.equal(report.schemaVersion,2);assert.equal(report.status,'passed');assert.equal(report.tests,1);assert.equal(report.passed,1);
 for(const name of ['failed','skipped','todo','cancelled'])assert.equal(report[name],0);
 assert(!Object.hasOwn(report,'stdout'));assert(!Object.hasOwn(report,'stderr'));
 for(const ref of [report.stdoutRef,report.stderrRef]){const raw=fs.readFileSync(resolve(root,ref.path));assert.equal(raw.length,ref.bytes);assert.equal(sha(raw),ref.sha256);}
 assert(fs.statSync(join(root,'evidence/generated/release/full-release-regression.json')).size<5000);
 assert.equal(report.capture.diagnostics.files,1);
});
test('parent capture refuses an artifact deleted by the actual child after publication',async t=>{
 const root=fixture(t),file=join(root,'remove.mjs');
 fs.writeFileSync(file,`import fs from 'node:fs';import {relative,join} from 'node:path';import {diagnosticStore} from ${JSON.stringify(new URL('../../scripts/release/bounded-tap-reporter.mjs',import.meta.url).href)};const dir=process.env.AIP_RELEASE_DIAGNOSTICS_DIR;const ref=diagnosticStore(dir)('full raw message '.repeat(1000));console.log('# LOSSLESS_DIAGNOSTIC '+JSON.stringify({...ref,path:relative(process.cwd(),join(dir,ref.path))}));fs.unlinkSync(join(dir,ref.path));`);
 const r=await captureRelease({argv:[process.execPath,file],cwd:root,env:childEnv(),output:join(root,'captures'),stem:'deleted',timeoutMs:5000,compactDiagnostics:true});
 assert.equal(r.status,0);assert.equal(r.error.code,'DIAGNOSTIC_ARTIFACT_INVALID');assert.equal(r.capture.complete,false);assert.match(r.stdout,/LOSSLESS_DIAGNOSTIC/);
});
test('representative identity diagnostics avoid the old report/stdout duplication with measured physical savings',async t=>{
 const root=fixture(t),rows=Array.from({length:8000},(_,i)=>({path:'/fixture/global/state/projects/owned/runs/'+i,dev:123,ino:100000+i,mode:33188,sha256:sha(String(i))}));
 const message=JSON.stringify({case:'lexical-entry',before:rows,after:rows}),event={type:'test:diagnostic',data:{nesting:0,message}};
 const rawTap=Buffer.from(await collect(tap([event]))),oldReport=Buffer.from(JSON.stringify({stdout:rawTap.toString(),stderr:'',status:'failed'},null,2)+'\n');
 const prior=join(root,'prior'),next=join(root,'next');fs.mkdirSync(prior);fs.mkdirSync(next);
 // Baseline's existing per-file gzip9 transport stores both complete objects.
 fs.writeFileSync(join(prior,'stdout.gz'),gzipSync(rawTap,{level:9}));fs.writeFileSync(join(prior,'report.gz'),gzipSync(oldReport,{level:9}));
 const compact=Buffer.from(await collect(tap(compactDiagnostics([event],join(next,'diagnostics')))));
 fs.writeFileSync(join(next,'stdout.gz'),gzipSync(compact,{level:9}));
 const report=Buffer.from(JSON.stringify({schemaVersion:2,stdoutRef:{path:'stdout.log',bytes:compact.length,sha256:sha(compact)},status:'failed'}));
 fs.writeFileSync(join(next,'report.gz'),gzipSync(report,{level:9}));
 const allocation=dir=>fs.readdirSync(dir).reduce((n,name)=>{const p=join(dir,name),s=fs.lstatSync(p);return n+s.blocks*512+(s.isDirectory()?allocation(p):0);},fs.statSync(dir).blocks*512);
 const before=allocation(prior),after=allocation(next);assert(after<before);
 const ref=JSON.parse(compact.toString().split('LOSSLESS_DIAGNOSTIC ')[1].trim()),packed=fs.readFileSync(resolve(ref.path)),decoded=inflateRawSync(packed.subarray(44),{maxOutputLength:ref.decodedBytes});
 assert.equal(decoded.toString(),message);assert.equal(sha(decoded),ref.decodedSha256);
 assert.deepEqual(gunzipSync(fs.readFileSync(join(prior,'stdout.gz'))),rawTap);assert.deepEqual(gunzipSync(fs.readFileSync(join(prior,'report.gz'))),oldReport);
 t.diagnostic(JSON.stringify({representativeOnly:true,identityEntries:rows.length,rawDiagnosticBytes:decoded.length,rawDiagnosticSha256:sha(decoded),oldRawTapBytes:rawTap.length,oldReportBytes:oldReport.length,newRawTapBytes:compact.length,beforeAllocatedBytes:before,afterAllocatedBytes:after,savedAllocatedBytes:before-after}));
});
test('actual diagnostic store persists artifact, diagnostics directory and owned parent before reference return',t=>{
 const root=fixture(t),dir=join(root,'diagnostics'),trace=[],fds=new Map();
 const original={openSync:fs.openSync,closeSync:fs.closeSync,fsyncSync:fs.fsyncSync,mkdirSync:fs.mkdirSync};
 let ref;
 try{
  fs.openSync=function(path,...args){const fd=original.openSync.call(this,path,...args);fds.set(fd,String(path));return fd;};
  fs.closeSync=function(fd){fds.delete(fd);return original.closeSync.call(this,fd);};
  fs.fsyncSync=function(fd){trace.push({event:'fsync',path:fds.get(fd)});return original.fsyncSync.call(this,fd);};
  fs.mkdirSync=function(path,...args){const result=original.mkdirSync.call(this,path,...args);trace.push({event:'mkdir',path:String(path)});return result;};
  const store=diagnosticStore(dir);ref=store('complete original 診断 '.repeat(1000));trace.push({event:'reference',path:ref.path});
  assert.deepEqual(trace,[{event:'mkdir',path:dir},{event:'fsync',path:join(dir,ref.path)},{event:'fsync',path:dir},{event:'fsync',path:root},{event:'reference',path:ref.path}]);
  assert.deepEqual(store('complete original 診断 '.repeat(1000)),ref);
 }finally{Object.assign(fs,original);}
 assert.equal(decodeDiagnostic(dir,ref).toString(),'complete original 診断 '.repeat(1000));
 t.diagnostic(JSON.stringify({powerLossTest:false,trace,ref}));
});
test('injected owned-parent fsync failure propagates unchanged and retains exact original diagnostic without reference',t=>{
 const root=fixture(t),dir=join(root,'diagnostics'),message='failure must retain original 診断 '.repeat(1000),fds=new Map(),trace=[];
 const original={openSync:fs.openSync,closeSync:fs.closeSync,fsyncSync:fs.fsyncSync};
 const fault=Object.assign(new Error('injected owned parent fsync failure'),{code:'EIO'});let published=false;
 try{
  fs.openSync=function(path,...args){const fd=original.openSync.call(this,path,...args);fds.set(fd,String(path));return fd;};
  fs.closeSync=function(fd){fds.delete(fd);return original.closeSync.call(this,fd);};
  fs.fsyncSync=function(fd){trace.push({event:'fsync',path:fds.get(fd)});if(fds.get(fd)===root)throw fault;return original.fsyncSync.call(this,fd);};
  const store=diagnosticStore(dir);
  assert.throws(()=>{store(message);published=true;},error=>error===fault);
  assert.equal(published,false);assert.equal(fds.size,0);
 }finally{Object.assign(fs,original);}
 const files=fs.readdirSync(dir);assert.equal(files.length,1);
 const packed=fs.readFileSync(join(dir,files[0])),raw=inflateRawSync(packed.subarray(44));
 assert.equal(raw.toString(),message);assert.equal(packed.readBigUInt64BE(4),BigInt(raw.length));assert.equal(packed.subarray(12,44).toString('hex'),sha(raw));
 assert.throws(()=>verifyDiagnosticCapture('',dir,root),/unreferenced/);
 t.diagnostic(JSON.stringify({powerLossTest:false,published,trace,originalBytes:raw.length,originalSha256:sha(raw),retainedFile:files[0]}));
});
test('actual entry fails closed on parent-fsync injection and keeps the diagnostic artifact',async t=>{
 const root=fixture(t),preload=join(root,'fault.mjs'),wrapper=join(root,'reporter.mjs'),message='entry fsync failure original 診断 '.repeat(1000);
 fs.writeFileSync(join(root,'entry.test.mjs'),`import test from 'node:test';test('diagnostic',t=>t.diagnostic(${JSON.stringify(message)}));`);
 fs.writeFileSync(wrapper,`import fs from 'node:fs';import {dirname} from 'node:path';import reporter from ${JSON.stringify(new URL('../../scripts/release/bounded-tap-reporter.mjs',import.meta.url).href)};const parent=dirname(process.env.AIP_RELEASE_DIAGNOSTICS_DIR),fds=new Map(),open=fs.openSync,close=fs.closeSync,sync=fs.fsyncSync;fs.openSync=function(p,...a){const fd=open.call(this,p,...a);fds.set(fd,String(p));return fd;};fs.closeSync=function(fd){fds.delete(fd);return close.call(this,fd);};fs.fsyncSync=function(fd){if(fds.get(fd)===parent)throw Object.assign(new Error('injected owned parent fsync failure'),{code:'EIO'});return sync.call(this,fd);};export default reporter;`);
 fs.writeFileSync(preload,`import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';const spawn=cp.spawn;cp.spawn=function(cmd,args,options){return spawn.call(this,cmd,args.map(a=>a.startsWith('--test-reporter=')?'--test-reporter='+${JSON.stringify(wrapper)}:a),options);};syncBuiltinESMExports();`);
 const env=childEnv();env.NODE_OPTIONS=(env.NODE_OPTIONS??'')+' --import='+preload;
 const r=await captureRelease({argv:[process.execPath,new URL('../../scripts/release/verify.mjs',import.meta.url).pathname,'full-release-regression'],cwd:root,env,output:join(root,'controller'),stem:'fsync',timeoutMs:10000});
 assert.equal(r.status,1);assert.equal(r.error,null);
 const report=JSON.parse(fs.readFileSync(join(root,'evidence/generated/release/full-release-regression.json')));
 assert.equal(report.status,'failed');assert.equal(report.capture.complete,false);assert.equal(report.error.code,'DIAGNOSTIC_ARTIFACT_INVALID');
 const dir=resolve(root,report.capture.directory,'diagnostics'),files=fs.readdirSync(dir);assert.equal(files.length,1);
 const raw=inflateRawSync(fs.readFileSync(join(dir,files[0])).subarray(44));assert.equal(raw.toString(),message);
 const stdout=fs.readFileSync(resolve(root,report.stdoutRef.path),'utf8'),stderr=fs.readFileSync(resolve(root,report.stderrRef.path),'utf8');
 assert.doesNotMatch(stdout,/LOSSLESS_DIAGNOSTIC/);assert.match(stderr,/injected owned parent fsync failure/);
 t.diagnostic(JSON.stringify({report,originalBytes:raw.length,originalSha256:sha(raw),retainedFile:files[0]}));
});
