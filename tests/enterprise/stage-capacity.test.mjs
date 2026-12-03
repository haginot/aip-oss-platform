import test from 'node:test';
import assert from 'node:assert/strict';
import {forecastStageCapacity,admitStageCapacity} from '../../scripts/enterprise/retention.mjs';
const GiB=1024**3,MiB=1024**2;
// Arithmetic fixtures, never live capacity observations or launch authority.
const descriptor=()=>({schemaVersion:3,purpose:'FRESH_LIVE_CAPACITY',stage:'REGULAR',
 recordUpperBound:GiB,uniqueSourceReserve:GiB,nextWorkingBytes:MiB,failureReserve:MiB});
const measurements=()=>({historicalActive:GiB,otherActive:0,reserved:GiB,hotCapacity:GiB,coldUsed:0,
 remainingRecords:2,measuredRecordUpperBound:MiB,physicalAvailable:20*GiB,physicalOutstanding:GiB,hotAvailable:GiB});
test('stage forecast retains the enforced domain, working, physical and active boundaries',()=>{
 const d=descriptor(),m=measurements();
 assert.deepEqual(forecastStageCapacity(d,m),{admitted:true,active:2*GiB,coldGrowth:3*GiB,coldForecast:3*GiB});
 for(const change of [x=>x.hotAvailable=MiB,x=>x.physicalAvailable=7*GiB,x=>x.historicalActive=11*GiB,
  x=>x.otherActive=20*GiB,x=>x.hotCapacity=2*GiB,x=>x.measuredRecordUpperBound=2*GiB,x=>x.remainingRecords=45]){
  const bad=measurements();change(bad);assert.throws(()=>forecastStageCapacity(d,bad));
 }
});
test('negative reservation cannot cancel whole-run growth or working requirements',()=>{
 const m=measurements();m.remainingRecords=100;
 assert.throws(()=>forecastStageCapacity({...descriptor(),uniqueSourceReserve:-100*GiB},m),/unique source reserve/);
 const full=measurements();full.hotAvailable=0;
 assert.throws(()=>forecastStageCapacity({...descriptor(),nextWorkingBytes:-GiB},full),/next working bytes/);
});
test('existing cold bytes are separate from the reviewed additional growth envelope',()=>{
 const m=measurements();m.coldUsed=60*GiB;
 assert.equal(forecastStageCapacity(descriptor(),m).coldForecast,63*GiB);
 const full=measurements();full.remainingRecords=44;
 assert.throws(()=>forecastStageCapacity(descriptor(),full),/cold envelope/);
});
test('invalid stage descriptor refuses before reading any authority or filesystem',()=>{
 assert.throws(()=>admitStageCapacity('/nonexistent-capacity-fixture',{
  ...descriptor(),uniqueSourceReserve:-1,ledgerRoot:'/nonexistent-ledger'}),/unique source reserve/);
});
test('all capacity inputs reject coercion, negative values and unsafe arithmetic',()=>{
 for(const key of ['recordUpperBound','uniqueSourceReserve','nextWorkingBytes','failureReserve']){
  for(const value of [-1,NaN,Infinity,1.5,'1',null,undefined,Number.MAX_SAFE_INTEGER+1]){
   const d={...descriptor(),[key]:value};assert.throws(()=>forecastStageCapacity(d,measurements()),key);
  }
 }
 for(const key of Object.keys(measurements()))for(const value of [-1,NaN,Infinity,0.5,'0',null,undefined]){
  assert.throws(()=>forecastStageCapacity(descriptor(),{...measurements(),[key]:value}),key);
 }
 const m=measurements();m.remainingRecords=Number.MAX_SAFE_INTEGER;
 assert.throws(()=>forecastStageCapacity(descriptor(),m),/remaining record bytes/);
 const total=measurements();total.coldUsed=Number.MAX_SAFE_INTEGER;
 assert.throws(()=>forecastStageCapacity(descriptor(),total),/total cold bytes/);
});
test('exact cold-growth and physical boundaries admit and one extra byte refuses',()=>{
 const d=descriptor(),m=measurements();m.remainingRecords=43;m.physicalAvailable=49*GiB;
 assert.equal(forecastStageCapacity(d,m).coldGrowth,44*GiB);
 assert.throws(()=>forecastStageCapacity({...d,uniqueSourceReserve:GiB+1},m),/cold envelope/);
 assert.throws(()=>forecastStageCapacity(d,{...m,physicalAvailable:m.physicalAvailable-1}),/physical forecast/);
 assert.equal(forecastStageCapacity(d,{...m,coldUsed:60*GiB}).coldGrowth,44*GiB);
});
