// Explicit diagnostic command, excluded from automatic *.test.mjs discovery.
// The native helper owns exactly one candidate copy and keeps evidence after
// identity/provenance checked cleanup. This does not initialize enterprise state.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {runtime,reserveRuntime,identifyCopies} from './helpers.mjs';
import {prepareFreshRuntime} from '../../scripts/native-controls/fresh-runtime.mjs';
import {releaseSource,verifyReleaseSource} from '../../scripts/enterprise/release-source.mjs';
import {runCalibration} from '../../scripts/enterprise/retention-calibration.mjs';
import {encode,publishExclusive} from '../../scripts/enterprise/product-transaction.mjs';
import {encodeSourceStorage,readSourceStorage} from '../../scripts/native-controls/source-storage.mjs';
const root=resolve(import.meta.dirname,'../..'),output=process.argv[2];
assert(output&&process.argv.length===3,'usage: node calibration-qualification.mjs NEW_OUTPUT_DIRECTORY');
test('full B00 engineering calibration against one verified next runtime',{timeout:3600000},async()=>{
 assert(!fs.existsSync(output),'new diagnostic destination required');fs.mkdirSync(output,{recursive:true});
 try{prepareFreshRuntime(reserveRuntime(runtime));}finally{identifyCopies();}
 const source=releaseSource(root,fs.realpathSync(runtime));publishExclusive(output,'source-before.storage.json',encodeSourceStorage(encode(source)));
 assert.deepEqual(readSourceStorage(join(resolve(output),'source-before.storage.json')),encode(source));
 let calibration,error;
 try{calibration=await runCalibration(root,join(output,'calibration'),fs.realpathSync(runtime));}
 catch(e){error=e.message;}
 let unchanged=false;
 try{verifyReleaseSource(root,fs.realpathSync(runtime),source);unchanged=true;}catch(e){error??=e.message;}
 publishExclusive(output,'diagnostic.json',encode({purpose:'ACTUAL_B00_ENGINEERING_DIAGNOSTIC_NOT_APPROVAL',
  status:!error&&unchanged&&calibration?.status==='passed'?'passed':'failed',unchanged,error:error??null,
  sourceStorage:{path:'source-before.storage.json',codec:'gzip-base64-v1'},
  calibrationStatus:calibration?.status??'not-started',sourceRuntime:runtime}));
 assert.equal(error,undefined,error);assert(unchanged);assert.equal(calibration.status,'passed');
});
