import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {recordCalibrationSuite,finalizeCalibration} from '../../scripts/enterprise/retention-calibration.mjs';
import {readCalibrationWorking} from '../../scripts/enterprise/calibration-storage.mjs';
import {runSuiteProcess} from '../../scripts/enterprise/suite-process.mjs';
const tap='TAP version 13\n1..1\nok 1 - actual child\n# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n';
async function fixture(t){
 const free=fs.statfsSync(tmpdir());assert(free.bavail*free.bsize>=128*1024**2+65536,'128 MiB reserve');
 const root=fs.mkdtempSync(join(tmpdir(),'calibration-record-'));
 const directory='working/suite-0';fs.mkdirSync(join(root,directory),{recursive:true});
 const st=fs.statSync(join(root,'working')),owner={dev:st.dev,ino:st.ino};
 const suite={id:'real-child',command:[process.execPath,'-e',`process.stdout.write(${JSON.stringify(tap)})`],requiredAssertions:['actual child']};
 const result=await runSuiteProcess({argv:suite.command,cwd:root,env:process.env,stdout:'pipe',stderr:'pipe',captureLimit:4096,timeoutMs:5000,recheck:async()=>{}});
 assert(result.supervision.cleanupConfirmed);assert.equal(result.status,0);
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const value={status:'running',suites:[],incompleteSuite:{id:suite.id,directory,supervision:{cleanupConfirmed:false}}};
 return {root,directory,owner,suite,result,value};
}
test('successful real child output is archived losslessly and published before owned cleanup',async t=>{
 const {root,owner,suite,result,value}=await fixture(t);
 recordCalibrationSuite(root,value,0,suite,result,()=>({inputsAfter:'fixture',sourceInputsAfter:'fixture'}));
 finalizeCalibration(root,owner,value);
 assert.equal(value.status,'passed');assert(!fs.existsSync(join(root,'working')));
 assert.equal(readCalibrationWorking(root,value.workingArchive).get('working/suite-0/stdout.tap').toString(),tap);
 assert.equal(JSON.parse(fs.readFileSync(join(root,'suite-0-execution.json'))).exitCode,0);
 assert.equal(JSON.parse(fs.readFileSync(join(root,'calibration.json'))).status,'passed');
});
test('nested dependency escape retains raw exit and output, publishes failure, and never deletes working bytes',async t=>{
 const {root,directory,owner,suite,result,value}=await fixture(t);
 fs.mkdirSync(join(root,directory,'nested'));fs.symlinkSync(tmpdir(),join(root,directory,'nested/node_modules'));
 try{recordCalibrationSuite(root,value,0,suite,result,()=>{throw Error('must not reach input reader');});assert.fail('snapshot accepted escape');}
 catch(error){assert.match(error.message,/symlink path escape/);value.status='failed';value.failure={error:error.message};}
 finalizeCalibration(root,owner,value);
 assert.equal(value.status,'failed');assert.match(value.preservationError,/unexpected calibration symlink/);
 assert.equal(value.suites.length,0);assert.equal(value.incompleteSuite.exitCode,0);
 assert.equal(fs.readFileSync(join(root,directory,'stdout.tap'),'utf8'),tap);
 assert.equal(JSON.parse(fs.readFileSync(join(root,'suite-0-execution.json'))).exitCode,0);
 assert.equal(JSON.parse(fs.readFileSync(join(root,'calibration.json'))).status,'failed');
 assert(fs.lstatSync(join(root,directory,'nested/node_modules')).isSymbolicLink());
});
test('existing output is never overwritten and incomplete producer blocks cleanup',async t=>{
 const {root,directory,owner,suite,result,value}=await fixture(t);
 fs.writeFileSync(join(root,directory,'stdout.tap'),'prior bytes');
 assert.throws(()=>recordCalibrationSuite(root,value,0,suite,result,()=>({})),/foreign existing publication/);
 value.status='failed';value.incompleteSuite.supervision.cleanupConfirmed=false;
 finalizeCalibration(root,owner,value);
 assert.match(value.preservationError,/not quiescent/);
 assert.equal(fs.readFileSync(join(root,directory,'stdout.tap'),'utf8'),'prior bytes');
 assert.equal(JSON.parse(fs.readFileSync(join(root,'calibration.json'))).status,'failed');
});
test('late unarchived output makes finalization fail while preserving output and published archive',async t=>{
 const {root,owner,suite,result,value}=await fixture(t);
 recordCalibrationSuite(root,value,0,suite,result,()=>({inputsAfter:'fixture',sourceInputsAfter:'fixture'}));
 const sync=fs.fsyncSync;let changed=false;
 const mock=t.mock.method(fs,'fsyncSync',function(fd){
  const out=sync.call(this,fd);
  if(!changed&&fs.readdirSync(root).some(n=>n.endsWith('.json.gz'))){
   changed=true;fs.writeFileSync(join(root,'working/late-output'),'retain this unarchived output');
  }
  return out;
 });
 try{finalizeCalibration(root,owner,value);}finally{mock.mock.restore();}
 assert(changed);assert.equal(value.status,'failed');assert.match(value.preservationError,/working tree changed/);
 const saved=JSON.parse(fs.readFileSync(join(root,'calibration.json')));
 assert.equal(saved.status,'failed');assert.match(saved.preservationError,/working tree changed/);
 assert.equal(saved.workingArchive,undefined,'partial preservation must not become successful archive reference');
 assert.equal(fs.readFileSync(join(root,'working/late-output'),'utf8'),'retain this unarchived output');
 assert.equal(fs.readdirSync(root).filter(n=>n.endsWith('.json.gz')).length,1);
});
