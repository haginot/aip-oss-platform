import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {gunzipSync} from 'node:zlib';
import {packCalibrationWorking,readCalibrationWorking,calibrationExportAllocation} from '../../scripts/enterprise/calibration-storage.mjs';
import {runSuiteProcess} from '../../scripts/enterprise/suite-process.mjs';
function fixture(t){
 const root=fs.mkdtempSync(join(tmpdir(),'calibration-storage-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(join(root,'working'));fs.writeFileSync(join(root,'working/result'),Buffer.from([0,255,32,10]));
 const st=fs.statSync(join(root,'working'));return {root,owner:{dev:st.dev,ino:st.ino}};
}
test('completed failed calibration archives exact bytes before deleting only its owned working copy',async t=>{
 const {root,owner}=fixture(t);
 const result=await runSuiteProcess({argv:[process.execPath,'-e','process.exit(17)'],cwd:root,env:process.env,
  stdout:'pipe',stderr:'pipe',captureLimit:1024,timeoutMs:5000,recheck:async()=>{}});
 assert.equal(result.status,17);assert(result.supervision.cleanupConfirmed);
 fs.writeFileSync(join(root,'calibration.json'),JSON.stringify({status:'failed',exitCode:17}));
 const original=fs.readFileSync(join(root,'calibration.json'));
 const ref=packCalibrationWorking(root,owner,[result]);
 assert(!fs.existsSync(join(root,'working')));
 assert.deepEqual(readCalibrationWorking(root,ref).get('working/result'),Buffer.from([0,255,32,10]));
 assert.deepEqual(fs.readFileSync(join(root,'calibration.json')),original,'failed result must not change');
 assert.throws(()=>readCalibrationWorking(root,{...ref,sha256:'0'.repeat(64)}));
 fs.chmodSync(join(root,ref.path),0o600);fs.appendFileSync(join(root,ref.path),'corrupt');
 assert.throws(()=>readCalibrationWorking(root,ref));
});
test('foreign inode, live or unconfirmed producer and foreign links refuse before archive or deletion',t=>{
 const {root,owner}=fixture(t),rows=[{supervision:{pid:process.pid,cleanupConfirmed:true}}];
 assert.throws(()=>packCalibrationWorking(root,{...owner,ino:owner.ino+1},rows),/ownership/);
 assert.throws(()=>packCalibrationWorking(root,owner,rows),/alive or reused/);
 assert.throws(()=>packCalibrationWorking(root,owner,[{supervision:{cleanupConfirmed:false}}]),/not quiescent/);
 assert.deepEqual(fs.readdirSync(root),['working']);assert(fs.existsSync(join(root,'working/result')));
});
test('aggregate sparse calibration payload refuses before reading beyond the budget or deleting working bytes',async t=>{
 const {root,owner}=fixture(t);
 const result=await runSuiteProcess({argv:[process.execPath,'-e','process.exit(0)'],cwd:root,env:process.env,
  stdout:'pipe',stderr:'pipe',captureLimit:1024,timeoutMs:5000,recheck:async()=>{}});
 assert.equal(result.status,0);assert(result.supervision.cleanupConfirmed);
 const extent=32*1024**2+1,path=join(root,'working/000-first');
 for(const name of ['000-first','001-overflow']){const p=join(root,'working',name);fs.writeFileSync(p,'');fs.truncateSync(p,extent);}
 const before=fs.lstatSync(path),read=fs.readSync;let requested=0;
 try{
  fs.readSync=function(fd,buffer,offset,length,position){requested+=length;return read.call(fs,fd,buffer,offset,length,position);};
  assert.throws(()=>packCalibrationWorking(root,owner,[result]),/raw reservation/);
 }finally{fs.readSync=read;}
 assert.equal(requested,extent+1,'read the admitted first file and EOF probe, then reject the second extent before allocation or reading');
 assert.equal(fs.lstatSync(path).ino,before.ino);assert.equal(fs.lstatSync(path).size,before.size);
 assert.deepEqual(fs.readdirSync(root),['working']);assert.deepEqual(fs.readFileSync(join(root,'working/result')),Buffer.from([0,255,32,10]));
});
test('calibration cleanup refuses tree changes after archive publication and retains both copies',async t=>{
 for(const fault of ['added-file','added-directory','link-target','file-mode','directory-mode','replaced-file'])await t.test(fault,async t=>{
  const {root,owner}=fixture(t),working=join(root,'working');
  fs.mkdirSync(join(working,'empty'));fs.symlinkSync('/original-dependency',join(working,'node_modules'));
  const result=await runSuiteProcess({argv:[process.execPath,'-e','process.exit(0)'],cwd:root,env:process.env,
   stdout:'pipe',stderr:'pipe',captureLimit:1024,timeoutMs:5000,recheck:async()=>{}});
  assert.equal(result.status,0);assert(result.supervision.cleanupConfirmed);
  const sync=fs.fsyncSync;let changed=false;
  const mock=t.mock.method(fs,'fsyncSync',function(fd){
   const out=sync.call(this,fd);
   if(!changed&&fs.readdirSync(root).some(n=>n.endsWith('.json.gz'))){
    changed=true;
    if(fault==='added-file')fs.writeFileSync(join(working,'late-result'),'unarchived result');
    if(fault==='added-directory')fs.mkdirSync(join(working,'late-empty'));
    if(fault==='link-target'){fs.unlinkSync(join(working,'node_modules'));fs.symlinkSync('/changed-dependency',join(working,'node_modules'));}
    if(fault==='file-mode')fs.chmodSync(join(working,'result'),0o700);
    if(fault==='directory-mode')fs.chmodSync(join(working,'empty'),0o700);
    if(fault==='replaced-file'){fs.renameSync(join(working,'result'),join(root,'original'));fs.copyFileSync(join(root,'original'),join(working,'result'));}
   }
   return out;
  });
  try{assert.throws(()=>packCalibrationWorking(root,owner,[result]),/working tree changed/);}
  finally{mock.mock.restore();}
  assert(changed);assert(fs.existsSync(working),'unknown output must not be deleted');
  assert.equal(fs.readdirSync(root).filter(n=>n.endsWith('.json.gz')).length,1,'published archive must remain for diagnosis');
  if(fault==='added-file')assert.equal(fs.readFileSync(join(working,'late-result'),'utf8'),'unarchived result');
 });
});
test('calibration archive preserves empty directory modes and dependency link without following it',async t=>{
 const {root,owner}=fixture(t);fs.mkdirSync(join(root,'working/empty'),0o700);
 fs.symlinkSync('/nonexistent-dependency',join(root,'working/node_modules'));
 const result=await runSuiteProcess({argv:[process.execPath,'-e','process.exit(0)'],cwd:root,env:process.env,
  stdout:'pipe',stderr:'pipe',captureLimit:1024,timeoutMs:5000,recheck:async()=>{}});
 assert.equal(result.status,0);assert(result.supervision.cleanupConfirmed);
 const ref=packCalibrationWorking(root,owner,[result]);
 const archive=JSON.parse(gunzipSync(fs.readFileSync(join(root,ref.path))));
 assert(archive.directories.some(e=>e.path==='working/empty'&&e.mode===0o700));
 assert.deepEqual(archive.links,[{path:'working/node_modules',target:'/nonexistent-dependency'}]);
 assert(!fs.existsSync(join(root,'working')));
});
test('combined export counts real operator allocation, manifests and directories; payload-only fit is refused',t=>{
 const {root}=fixture(t),archive=join(root,'archive'),operator=join(root,'operator');fs.mkdirSync(archive);fs.mkdirSync(operator);
 // V225's observed operator allocation, physically written rather than sparse.
 fs.writeFileSync(join(operator,'records'),Buffer.alloc(7221248,67));
 for(let i=0;i<4;i++)fs.writeFileSync(join(archive,'payload-'+i),Buffer.alloc(30*1024**2,65));
 fs.mkdirSync(join(archive,'manifests'));
 for(let i=0;i<100;i++)fs.writeFileSync(join(archive,'manifests',String(i)),JSON.stringify({path:'working/file-'+i,bytes:504040845,sha256:'a'.repeat(64)}));
 const before=calibrationExportAllocation([archive,operator]);assert(before.chargedBytes<=128*1024**2);assert(before.allocatedBytes>before.logicalBytes);assert.equal(before.files,105);
 fs.writeFileSync(join(operator,'terminal-reserve'),Buffer.alloc(1024**2,70));
 assert.throws(()=>calibrationExportAllocation([archive,operator]),/combined calibration\/operator/);
 assert.throws(()=>calibrationExportAllocation([archive],{reservedBytes:7221248+1024**2}),/combined calibration\/operator/);
 assert.throws(()=>calibrationExportAllocation([archive,archive]),/overlapping/);
 t.diagnostic(JSON.stringify({fitting:before,rejectedAdditionalOperatorBytes:1024**2}));
});
