import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {crc32,deflateSync} from 'node:zlib';
import {canonicalCapture,writeScreenshot} from '../../scripts/enterprise/calibration-png.mjs';
import {browser} from './browser-helper.mjs';
import {ownedSuiteOutput} from '../../scripts/enterprise/gate-execution.mjs';
import {hash} from '../../scripts/enterprise/evidence.mjs';

const sig=Buffer.from('89504e470d0a1a0a','hex');
function chunk(tag,data=Buffer.alloc(0)) {
  const head=Buffer.alloc(8),tail=Buffer.alloc(4);head.writeUInt32BE(data.length);head.write(tag,4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4),data])));return Buffer.concat([head,data,tail]);
}
function header(width,height,color,depth=8,interlace=0) {
  const data=Buffer.from([0,0,0,0,0,0,0,0,depth,color,0,0,interlace]);
  data.writeUInt32BE(width);data.writeUInt32BE(height,4);return chunk('IHDR',data);
}
function png(parts) {return Buffer.concat([sig,...parts]);}
const end=chunk('IEND'),text=chunk('tEXt',Buffer.from('proof\0retain after image'));
const references={
  rgba:{pixel:'8e7ee4e9e0d809c0573bf3a8ee96fe65ee7e3cacd9a8acab2e55f581d44176ba',png:'d1194d026282bbdfa5c3ff3b5d885ea01427afb771c4c4ed5de8c20dbfd20c75',idat:'35b78acb99603f37c487e58b9f82e68b4056074dc7e70131207ab83db09a273b'},
  rgb:{pixel:'77e25bab74b73eb866e3700ea7a88bc6b70a81e306758273cd963b0725373129',png:'d133430a9a4b1e5cb2e22c5550078840536928e64e4d5737489035d43fe4d426',idat:'dd3808b731e40b1adff0bded4340d1fd91b2d5adbb6cf44c5cca632b99233431'}
};
function fixture(mode,variation=0) {
  const alpha=mode==='rgba', [width,height,c]=alpha?[69,71,4]:[193,135,3], stride=width*c;
  const pixels=Buffer.alloc(height*stride);let state=0xdeadbeef;
  for(let i=0;i<pixels.length;i++) {
    state^=state<<13;state^=state>>>17;state^=state<<5;
    pixels[i]=alpha?[22,33,44,55][i%4]:state;
  }
  if(alpha)pixels.set([4,3,2,0],pixels.length-4);
  // A different capture changes one edge tile. All other tile bytes remain common.
  pixels[pixels.length-c]^=variation;
  const scan=Buffer.alloc(height*(stride+1));
  for(let y=0;y<height;y++) {
    const f=y%5;scan[y*(stride+1)]=f;
    for(let x=0;x<stride;x++) {
      const at=y*stride+x,a=x<c?0:pixels[at-c],b=y?pixels[at-stride]:0,d=y&&x>=c?pixels[at-stride-c]:0;
      const p=a+b-d,neighbors=[a,b,d],paeth=neighbors.reduce((best,v)=>Math.abs(v-p)<Math.abs(best-p)?v:best);
      scan[y*(stride+1)+1+x]=pixels[at]-[0,a,b,Math.floor((a+b)/2),paeth][f];
    }
  }
  const data=deflateSync(scan,{level:6}), metadata=alpha?chunk('pHYs',Buffer.from('00000ec400000ec401','hex')):chunk('gAMA',Buffer.from('0000b18f','hex'));
  return {pixels,source:png([header(width,height,alpha?6:2),metadata,chunk('IDAT',data.subarray(0,11)),chunk('IDAT',data.subarray(11)),text,end])};
}
// Independent filter arithmetic, CRC and stream decode in system Python. Only digests
// and chunk extents leave the verifier, including when the input has many scanlines.
function decodeIndependently(raw) {
  const script=`import sys,struct,hashlib,zlib,json
r=sys.stdin.buffer.read(); assert r[:8]==bytes.fromhex('89504e470d0a1a0a'); p=8; before=[];after=[];idat=[]
while p<len(r):
 n,tag=struct.unpack_from('>I4s',r,p);b=r[p+8:p+8+n];assert zlib.crc32(tag+b)==struct.unpack_from('>I',r,p+8+n)[0];p+=12+n
 if tag==b'IDAT':idat.append(b)
 else:(after if idat else before).append([tag.decode(),b.hex()])
assert p==len(r) and before[0][0]=='IHDR' and after[-1]==['IEND','']; w,h,d,c,cm,fm,it=struct.unpack('>IIBBBBB',bytes.fromhex(before[0][1]));assert (d,cm,fm,it)==(8,0,0,0)
c={2:3,6:4}[c];s=w*c; compressed=b''.join(idat);z=zlib.decompressobj();scan=z.decompress(compressed);assert z.eof and not z.unused_data and len(scan)==(s+1)*h
samples=bytearray();prev=bytes(s);filters=set()
for y in range(h):
 off=y*(s+1);f=scan[off];filters.add(f);row=bytearray(scan[off+1:off+1+s]);assert f<5
 for i in range(s):
  left=row[i-c] if i>=c else 0;up=prev[i];corner=prev[i-c] if i>=c else 0;p=left+up-corner
  predictor=[0,left,up,(left+up)//2,min([left,up,corner],key=lambda n:abs(n-p))][f];row[i]=(row[i]+predictor)&255
 samples.extend(row);prev=row
sha=lambda b:hashlib.sha256(b).hexdigest();print(json.dumps(dict(pixel=sha(samples),png=sha(r),idat=sha(compressed),lengths=list(map(len,idat)),filters=sorted(filters),before=before,after=after,width=w,height=h,channels=c,lastPixel=list(samples[-c:]))))`;
  const r=spawnSync('python3',['-I','-S','-c',script],{input:raw,encoding:'utf8',maxBuffer:65536,timeout:10000});
  assert.equal(r.status,0,r.stderr || r.error?.message);return JSON.parse(r.stdout);
}
function scratch(t) {
  const root=fs.mkdtempSync(join(tmpdir(),'calibration-pixels-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;
}
// Only the DevTools peer is simulated. Both production page constructors, their
// capture requests, output selection, filesystem writes and cleanup run normally.
async function withPages(unit,run) {
  const env=ownedSuiteOutput(unit), executable=join(unit,'fixture-peer');
  fs.writeFileSync(executable,`#!${process.execPath}\nprocess.stderr.write('DevTools listening on ws://127.0.0.1:1234/fixture\\n');process.stdin.resume();`,{mode:0o700});
  const original={};
  for(const [key,v] of Object.entries({...env,ENTERPRISE_CHROME:executable})) {original[key]=process.env[key];process.env[key]=v;}
  const originalFetch=globalThis.fetch, originalSocket=globalThis.WebSocket;
  globalThis.fetch=async(url,options)=>{
    assert.equal(url,'http://127.0.0.1:1234/json/new?about:blank');assert.deepEqual(options,{method:'PUT'});
    return {json:async()=>({webSocketDebuggerUrl:'ws://fixture'})};
  };
  let source; const requests=[],pages=[];
  globalThis.WebSocket=class {
    constructor(url){assert.equal(url,'ws://fixture');queueMicrotask(()=>this.onopen());}
    send(message){
      const {id,method,params}=JSON.parse(message);requests.push({method,params});let result={};
      if(method==='Page.captureScreenshot'){
        assert.deepEqual(params,{format:'png',captureBeyondViewport:true});result={data:source.toString('base64')};
      }
      queueMicrotask(()=>this.onmessage({data:JSON.stringify({id,result})}));
    }
    close(){}
  };
  try {
    pages.push(await browser());
    const {openBrowser}=await import('./ENT-201-public-read-support.mjs?fixture='+encodeURIComponent(unit));
    pages.push((await openBrowser({})).page);
    assert.deepEqual(requests.filter(r=>r.method==='Emulation.setDeviceMetricsOverride').map(r=>r.params),
      Array(2).fill({width:1100,height:1000,deviceScaleFactor:1,mobile:false}));
    await run(env.ENTERPRISE_SUITE_OUTPUT,pages,raw=>{source=raw;});
  } finally {
    try{for(const page of pages)await page.close();}finally{
      globalThis.fetch=originalFetch;globalThis.WebSocket=originalSocket;
      for(const [key,v] of Object.entries(original)){if(v===undefined)delete process.env[key];else process.env[key]=v;}
    }
  }
}

test('both public capture writers preserve owner alpha and multi-IDAT RGB pixels and ancillary wire order',async t=>{
  await withPages(scratch(t),async(root,pages,respond)=>{
    for(const mode of ['rgba','rgb']) {
      const {source,pixels}=fixture(mode),ref=references[mode],original=decodeIndependently(source);
      assert.equal(hash(pixels),ref.pixel);assert.equal(original.pixel,ref.pixel);assert.deepEqual(original.filters,[0,1,2,3,4]);
      respond(source);
      for(const [index,page] of pages.entries()) {
        const which=['browser','ent201'][index],name=which+'-'+mode,path=join(root,name+'.png');await page.screenshot(name);
        const issued=fs.readFileSync(path),result=decodeIndependently(issued),st=fs.statSync(path);
        assert.equal(st.mode&0o777,0o666&~process.umask());assert.equal(st.nlink,1);
        for(const key of Object.keys(ref))assert.equal(result[key],ref[key]);
        for(const key of ['width','height','channels','before','after','lastPixel'])assert.deepEqual(result[key],original[key]);
        assert.deepEqual(result.filters,[0]);assert.deepEqual(result.lengths,mode==='rgb'?[65536,12795]:[213]);
        assert.deepEqual(canonicalCapture(issued),issued);
        await page.screenshot(name);assert.equal(fs.statSync(path).ino,st.ino);assert.deepEqual(fs.readFileSync(path),issued);
        t.diagnostic(JSON.stringify({writer:which,path:name+'.png',source:hash(source),bytes:issued.length,mode:st.mode&0o777,...result}));
      }
    }
    assert.equal(fs.readdirSync(root).filter(n=>n.endsWith('.png')).length,4);
    assert(!fs.readdirSync(root).some(n=>n.endsWith('.tmp')));
  });
});

test('live legacy names can be republished until suite closure and closed originals keep bytes and modes',async t=>{
  const unit=scratch(t);
  await withPages(unit,async(root,pages,respond)=>{
    const file=join(root,'01-compared.png');respond(fixture('rgba').source);await pages[0].screenshot('01-compared');
    fs.chmodSync(file,0o640);respond(fixture('rgb').source);await pages[1].screenshot('01-compared');
    assert.equal(fs.statSync(file).mode&0o777,0o640);assert.equal(hash(fs.readFileSync(file)),references.rgb.png);
    fs.writeFileSync(join(unit,'stdout.tap'),'closed execution');const st=fs.statSync(file);respond(fixture('rgba').source);
    await assert.rejects(pages[0].screenshot('01-compared'),{code:'EEXIST'});
    assert.equal(fs.statSync(file).ino,st.ino);assert.equal(hash(fs.readFileSync(file)),references.rgb.png);
  });
  const closed=join(unit,'historical.png'),raw=fixture('rgba').source;fs.writeFileSync(closed,raw,{mode:0o640});
  await assert.rejects(writeScreenshot(closed,raw.toString('base64')),{code:'EEXIST'});assert.deepEqual(fs.readFileSync(closed),raw);
});

test('valid unsupported samples, interlace, opaque formats and unknown critical chunks retain every byte',async t=>{
  const root=scratch(t),idat=plain=>chunk('IDAT',deflateSync(plain));
  const unsupported=[Buffer.from('opaque stream'),png([header(1,1,0,16),idat(Buffer.from([0,22,93])),end]),
    png([header(1,1,3,1),chunk('PLTE',Buffer.from([0,0,0,255,255,255])),idat(Buffer.from([0,128])),end]),
    png([header(1,1,6,8,1),idat(Buffer.from([0,4,3,2,0])),end]),
    png([header(1,1,2),chunk('XyZZ',Buffer.from('opaque')),idat(Buffer.from([0,77,88,99])),end])];
  for(const [i,raw] of unsupported.entries()) {
    const path=join(root,i+'.png');await writeScreenshot(path,raw.toString('base64'));assert.deepEqual(fs.readFileSync(path),raw);
  }
});

test('animated PNG frame order and compression are checked before opaque publication',()=>{
  const h=header(1,1,2),control=chunk('acTL',Buffer.from('0000000100000000','hex'));
  const frame=Buffer.alloc(26);frame.writeUInt32BE(1,4);frame.writeUInt32BE(1,8);
  const fc=chunk('fcTL',frame),seq=Buffer.from('00000001','hex');
  const data=deflateSync(Buffer.from([0,2,4,8])),idat=chunk('IDAT',data),fd=chunk('fdAT',Buffer.concat([seq,data]));
  for(const frames of [[fc,idat],[idat,fc,text,fd]]) {
    const valid=png([h,control,...frames,end]);assert(canonicalCapture(valid).equals(valid));
  }
  for(const parts of [[fc,idat],[control,idat,fd],[control,idat,fc],[control,idat,fc,chunk('fdAT',Buffer.concat([seq,data.subarray(0,-1)]))]]) {
    assert.throws(()=>canonicalCapture(png([h,...parts,end])));
  }
});

test('corrupt PNG is refused before any name is published, including unsupported layouts',async t=>{
  const root=scratch(t),h=header(1,1,2),data=deflateSync(Buffer.from([0,1,2,3])),idat=chunk('IDAT',data),valid=png([h,idat,end]);
  const crc=Buffer.from(valid);crc[crc.length-1]^=1;
  const bad=[Buffer.alloc(0),crc,sig.subarray(0,4),sig,valid.subarray(0,-1),png([h,idat]),Buffer.concat([valid,Buffer.alloc(1)]),
    png([h,chunk('IDAT',data.subarray(0,-1)),end]),png([h,chunk('IDAT',Buffer.concat([data,Buffer.alloc(1)])),end]),
    png([h,chunk('IDAT',deflateSync(Buffer.from([5,0,0,0]))),end]),png([h,chunk('IDAT',deflateSync(Buffer.alloc(5))),end]),
    png([h,chunk('IDAT',deflateSync(Buffer.alloc(3))),end]),png([header(0,1,2),idat,end]),png([header(0xffffffff,0xfffffff0,2),idat,end]),
    png([h,h,idat,end]),png([h,idat,text,idat,end]),png([text,h,idat,end]),png([h,idat,chunk('gAMA',Buffer.alloc(4)),end]),png([h,chunk('pHYs',Buffer.alloc(8)),idat,end]),
    png([h,chunk('tRNS',Buffer.from('000001000000','hex')),idat,end]),
    png([h,chunk('iCCP',Buffer.concat([Buffer.from('profile\0\0'),data.subarray(0,-2)])),idat,end]),
    png([header(1,1,3,1,1),chunk('PLTE',Buffer.from([1,2,3])),chunk('IDAT',deflateSync(Buffer.from([1,128]))),end]),
    png([header(1,1,3),idat,end]),png([header(1,1,6,8,1),chunk('IDAT',deflateSync(Buffer.alloc(2))),end])];
  for(const raw of bad) {assert.throws(()=>canonicalCapture(raw));await assert.rejects(writeScreenshot(join(root,'invalid.png'),raw.toString('base64')));assert.deepEqual(fs.readdirSync(root),[]);}
});

import {recordCalibrationSuite,finalizeCalibration} from '../../scripts/enterprise/retention-calibration.mjs';
import {createOperatorAllocation,producerReceiptLimit} from '../../scripts/enterprise/operator-calibration.mjs';
import {calibrationExportAllocation} from '../../scripts/enterprise/calibration-storage.mjs';
import {openCalibrationChunks,packCalibrationChunks} from '../../scripts/enterprise/calibration-chunks.mjs';
import {runSuiteProcess} from '../../scripts/enterprise/suite-process.mjs';

function inventory(root,subtree) {
  const entries=[];
  function walk(path) {
    const name=join(root,path),s=fs.lstatSync(name),row={path,mode:s.mode&0o7777,type:s.isDirectory()?'directory':'file'};
    if(s.isFile())Object.assign(row,{bytes:s.size,sha256:hash(fs.readFileSync(name))});
    entries.push(row);if(s.isDirectory())for(const e of fs.readdirSync(name).sort())walk(path+'/'+e);
  }
  walk(subtree);return entries.sort((a,b)=>a.path.localeCompare(b.path,'en'));
}
// Measure the real module closure. Each independent reader gets its own regular
// copies of all authored modules and package descriptor, alongside the archive.
// The installed Node and package runtime are the same pre-bound host dependencies
// used by the public validator. No input PNG or tile is a runtime dependency.
function readerSources(){
  const script=`import {registerHooks} from 'node:module';import {fileURLToPath} from 'node:url';
const paths=new Set(['package.json','scripts/native-controls/upstream.json']);registerHooks({load(url,ctx,next){const r=next(url,ctx);if(url.startsWith('file:')){const p=fileURLToPath(url);if(p.startsWith(process.cwd()+'/') && !p.startsWith(process.cwd()+'/node_modules/'))paths.add(p.slice(process.cwd().length+1));}return r;}});
await import('./scripts/enterprise/retention-calibration.mjs');console.log(JSON.stringify([...paths].sort()));`;
  const child=spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8',timeout:30000,maxBuffer:256*1024});
  assert.equal(child.status,0,child.stderr);return JSON.parse(child.stdout);
}
// A fresh process starts with only one reachable archive name and no previously
// opened reader. The verifier receives expectations, never source bytes or tile data.
function recover(root,restore,unavailable,expected,reader) {
  const script=`import fs from 'node:fs';import assert from 'node:assert/strict';import {join} from 'node:path';
import {registerHooks} from 'node:module';import {fileURLToPath} from 'node:url';import {createHash} from 'node:crypto';
const modules=new Set();registerHooks({load(url,context,next){const r=next(url,context);if(url.startsWith('file:'))modules.add(fileURLToPath(url));return r;}});
const {validateArchivedCalibration}=await import('./scripts/enterprise/retention-calibration.mjs');
const {openCalibrationChunks}=await import('./scripts/enterprise/calibration-chunks.mjs');
const {root,restore,unavailable,expected,checkout}=JSON.parse(fs.readFileSync(0));assert.throws(()=>fs.readFileSync(join(checkout,'scripts/enterprise/calibration-png.mjs')),{code:'ERR_ACCESS_DENIED'});assert(!process.permission.has('fs.read',join(root,'working')));assert.throws(()=>fs.readFileSync(join(unavailable,'calibration.json')),{code:'ERR_ACCESS_DENIED'});assert.throws(()=>fs.readdirSync(join(root,'working')),{code:'ERR_ACCESS_DENIED'});
const val=JSON.parse(fs.readFileSync(join(root,'calibration.json'))),ref=val.workingArchive,objects=new Set();
const read=p=>{assert(/^(chunks|manifests)\\/[a-f0-9]{64}\\.(bundle|raw|br|gzip|json)$/.test(p));objects.add(p);return fs.readFileSync(join(root,p));};
const checks=validateArchivedCalibration(val,expected,read(ref.path),read),port=openCalibrationChunks(root,ref,read).verify();
for(const e of port.manifest.entries){const path=join(restore,e.path);if(e.type==='directory')fs.mkdirSync(path);else fs.writeFileSync(path,port.get(e.path),{flag:'wx'});fs.chmodSync(path,e.mode);}
const sha=b=>createHash('sha256').update(b).digest('hex');const code=[...modules].sort().map(path=>{const st=fs.statSync(path);return {path,bytes:st.size,allocated:st.blocks*512,sha256:sha(fs.readFileSync(path))};});
const installed=code.filter(e=>!e.path.startsWith(process.cwd()+'/') || e.path.startsWith(process.cwd()+'/node_modules/'));
console.log(JSON.stringify({checks,installedRuntime:{files:installed.length,sha256:sha(JSON.stringify(installed)),bytes:installed.reduce((n,e)=>n+e.bytes,0),allocatedBytes:installed.reduce((n,e)=>n+e.allocated,0)},objects:[...objects].sort(),manifestPaths:port.manifest.entries.map(e=>e.path),codeFiles:code.length,codeSha256:sha(JSON.stringify(code)),codeBytes:code.reduce((n,e)=>n+e.bytes,0),codeAllocated:code.reduce((n,e)=>n+e.allocated,0)}));`;
  const runtime=fs.realpathSync('node_modules/takt');
  fs.mkdirSync(restore);
  const dependencies=join(dirname(runtime),'node_modules');
  const modules=fs.realpathSync('node_modules'),binding=join(reader,'node_modules');
  const codeRoots=[reader,modules,runtime];
  if(fs.existsSync(dependencies)) {
    codeRoots.push(dependencies,fs.realpathSync(dependencies));
    for(const name of fs.readdirSync(dependencies)) {
      const path=join(dependencies,name);if(fs.lstatSync(path).isSymbolicLink())codeRoots.push(fs.realpathSync(path));
    }
  }
  const readable=[...new Set(codeRoots),...['calibration.json','chunks','manifests'].map(p=>join(root,p))];
  const args=['--permission',...readable.map(p=>'--allow-fs-read='+p),'--allow-fs-write='+restore,'--input-type=module','-e',script];
  fs.symlinkSync(modules,binding,'dir');
  try{
    const child=spawnSync(process.execPath,args,{cwd:reader,input:JSON.stringify({root,restore,unavailable,expected,checkout:process.cwd()}),encoding:'utf8',timeout:30000,maxBuffer:256*1024});
    assert.equal(child.status,0,child.stderr || child.error?.message);
    const link=fs.lstatSync(binding),unit=Math.max(4096,fs.statfsSync(reader).bsize);
    return {...JSON.parse(child.stdout),runtimeBinding:{target:fs.readlinkSync(binding),allocated:link.blocks*512,charged:Math.max(unit,link.blocks*512)+unit}};
  }finally{fs.unlinkSync(binding);}
}

function owner(path) {const {dev,ino}=fs.statSync(path);return {dev,ino};}
test('new captures survive public finalization and detached validation, with independent source and proof allocations',async t=>{
  const base=scratch(t),source=join(base,'source'),here=join(base,'operator'),working=join(source,'working');
  const directory='working/suite-0',unit=join(source,directory),proof=join(here,'host-qualification');
  fs.mkdirSync(unit,{recursive:true});fs.mkdirSync(here);
  const callerFiles=['terminal','result','manifest'].map(role=>({role,path:role+'.json',maxBytes:4096}));
  const ledger=createOperatorAllocation({here,output:source,callerFiles});
  ledger.admitStartup([],{diagnosticsOnly:true});const budget=ledger.budget();ledger.write('export-budget.json',Buffer.from(JSON.stringify(budget)));
  const proofReserve=producerReceiptLimit('calibration.json')+2*Math.max(4096,fs.statfsSync(source).bsize);
  const reservations=[],options={retainSource:true,budget,exportOverheadBytes:budget.exportOverheadBytes,futureSourceReceiptBytes:proofReserve,onCapacity:r=>reservations.push(r)};
  const expectedPixels=new Map();
  await withPages(unit,async(out,pages,respond)=>{
    for(const [name,mode,variation,writer] of [['alpha','rgba',0,0],['rgb','rgb',0,1],['repeat','rgb',0,0],...Array.from({length:8},(_,i)=>['variant-'+i,'rgb',i+1,i%2])]) {
      const {pixels,source}=fixture(mode,variation);respond(source);await pages[writer].screenshot(name);
      expectedPixels.set(directory+'/artifacts/'+name+'.png',hash(pixels));
    }
    fs.writeFileSync(join(out,'closed-chromium.png'),fixture('rgb').source,{mode:0o640});
    fs.writeFileSync(join(out,'indexed.png'),png([header(1,1,3,1),chunk('PLTE',Buffer.from([1,2,3])),chunk('IDAT',deflateSync(Buffer.alloc(2))),end]));
    fs.mkdirSync(join(out,'empty'));fs.chmodSync(join(out,'empty'),0o1750);fs.writeFileSync(join(out,'binary'),Buffer.from([0,1,255,0,4]),{mode:0o640});
  });
  const readers=['source','proof'].map(side=>join(base,'reader-'+side));
  const projection=['prepared.png',...readerSources()].map(path=>{
    const raw=fs.readFileSync(path==='prepared.png'?join(unit,'artifacts/alpha.png'):path),name=join(working,path);
    for(const target of [name,...(path==='prepared.png'?[]:readers.map(dir=>join(dir,path)))]){
      fs.mkdirSync(dirname(target),{recursive:true});fs.writeFileSync(target,raw,{mode:0o640});
      assert(fs.readFileSync(target).equals(raw));
    }
    return {path,sha256:hash(raw),bytes:raw.length};
  });
  const tap='TAP version 13\nok 1 - deterministic capture fixture\n1..1\n# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n';
  const suite={id:'isolated-capture',requiredAssertions:['deterministic capture fixture'],command:[process.execPath,'-e','process.stdout.write('+JSON.stringify(tap)+')']};
  const expected={sourceDigest:hash('focused fixture'),runtimeDigest:hash(process.version),preparedProjection:projection,suites:[suite]};
  const value={schemaVersion:3,purpose:'ENGINEERING_B00_RETENTION_CALIBRATION',status:'running',suites:[],incompleteSuite:{directory,id:suite.id},
    sourceDigest:expected.sourceDigest,runtimeDigest:expected.runtimeDigest,executionInputsDigest:hash(JSON.stringify({entries:projection,runtimeDigest:expected.runtimeDigest}))};
  fs.writeFileSync(join(source,'calibration-start.json'),JSON.stringify(value));
  const result=await runSuiteProcess({argv:suite.command,cwd:working,env:process.env,captureLimit:4096,stdout:'pipe',stderr:'pipe',timeoutMs:5000,recheck:async()=>{}});
  const row=recordCalibrationSuite(source,value,0,suite,result,()=>({inputsAfter:value.executionInputsDigest,sourceInputsAfter:value.sourceDigest}),[],budget,['calibration.json']);
  const original=inventory(source,'working'),originalBytes=new Map(original.filter(e=>e.type==='file').map(e=>[e.path,fs.readFileSync(join(source,e.path))]));
  const identities=original.map(e=>owner(join(source,e.path)));
  row.archive=packCalibrationChunks(source,directory,owner(unit),[row],{...options,exportOverheadBytes:budget.exportOverheadBytes+16*1024**2});
  finalizeCalibration(source,owner(working),value,options);assert.equal(value.status,'passed',value.preservationError);
  assert.deepEqual(inventory(source,'working'),original);assert.deepEqual(original.map(e=>owner(join(source,e.path))),identities);
  const port=openCalibrationChunks(source,value.workingArchive).verify(),compact=port.files.filter(e=>e.png);
  assert.equal(compact.length,expectedPixels.size+1);assert(!port.files.find(e=>e.path.endsWith('closed-chromium.png')).png);
  assert(!port.files.find(e=>e.path.endsWith('/indexed.png')).png);
  const distinctIssued=new Map(compact.map(e=>[e.sha256,e.bytes])),issuedSum=[...distinctIssued.values()].reduce((a,b)=>a+b,0);
  // Even the entire mixed archive (old PNG, code, receipts, modes, manifests)
  // occupies less than the distinct canonical PNGs stored as individual streams.
  assert(port.storedBytes<issuedSum,'expected cross-file tile savings');
  ledger.recordPackingBounds(reservations,budget.exportOverheadBytes,16*1024**2);
  ledger.observeClosedSource(result.supervision);ledger.admitProofCopies();const beforeCopy=ledger.measure();
  const copies=ledger.copyProof();assert.deepEqual(ledger.copyProof(),copies);ledger.verifyClosedSource();
  const pairs=copies.map(e=>{
    const a=fs.lstatSync(join(source,e.path)),b=fs.lstatSync(join(proof,e.path));assert(a.nlink===1 && b.nlink===1 && (a.dev!==b.dev || a.ino!==b.ino));
    assert.deepEqual(fs.readFileSync(join(source,e.path)),fs.readFileSync(join(proof,e.path)));
    return {...e,source:[a.dev,a.ino,a.blocks*512],proof:[b.dev,b.ino,b.blocks*512]};
  });
  const readbacks=[];
  // Each fresh process has read permission for exactly one archive and no
  // working tree. All physical blocks stay live throughout both readbacks.
  for(const [side,root,other] of [['source',source,proof],['proof',proof,source]]) {
    const restore=join(base,'restore-'+side);
      const read=recover(root,restore,other,expected,join(base,'reader-'+side)),tree=inventory(restore,'working');
      assert.deepEqual(read.manifestPaths,original.map(e=>e.path));assert.deepEqual(tree,original);
      for(const [p,b] of originalBytes)assert(fs.readFileSync(join(restore,p)).equals(b),'restored bytes '+p);
      const pixels=[];
      for(const [path,sha] of expectedPixels){const raw=fs.readFileSync(join(restore,path)),d=decodeIndependently(raw);assert.equal(d.pixel,sha);pixels.push({path,pixel:d.pixel,png:d.png});}
      const allocation=calibrationExportAllocation([base]);readbacks.push({side,...read,allocation,pixels,tree});
  }
  ledger.verifyClosedSource();
  const settled={'host-qualification/calibration.process.json':JSON.stringify({purpose:'isolated-capture-test',status:result.status,supervision:result.supervision}),
    'host-qualification/calibration.stdout.log':result.stdout,'host-qualification/calibration.stderr.log':result.stderr,
    'host-qualification/calibration-proof.json':JSON.stringify(copies),'host-qualification/operator-outcome.json':JSON.stringify(readbacks.map(r=>r.checks))};
  for(const [path,data] of Object.entries(settled))ledger.write(path,Buffer.from(data));
  for(const e of callerFiles)ledger.write(e.path,Buffer.from(JSON.stringify({scope:'isolated-capture-test',role:e.role,copies:copies.length})));
  const final=ledger.finalize(),allocation=calibrationExportAllocation([base]),restoreCharge=calibrationExportAllocation(readbacks.map(r=>join(base,'restore-'+r.side)));
  const workingCharge=calibrationExportAllocation([working]);
  const readerCharge=calibrationExportAllocation(readers),runtimeLinks=readbacks.reduce((n,r)=>n+r.runtimeBinding.charged,0);
  assert.deepEqual(readbacks[0].installedRuntime,readbacks[1].installedRuntime);
  const maxChargedWithRestore=final.highWaterBytes+workingCharge.chargedBytes+restoreCharge.chargedBytes+readerCharge.chargedBytes+runtimeLinks+4*fs.statfsSync(base).bsize;
  assert(maxChargedWithRestore<=allocation.limit);assert.equal(final.sourcePreserved,true);assert.equal(final.cleanupAuthorized,false);
  t.diagnostic(JSON.stringify({archiveCase:'independent-recovery',distinctIssuedBytes:issuedSum,archiveStoredBytes:port.storedBytes,rawBytes:port.rawBytes,
    pairs,readbacks,beforeCopy,reservations,final:{sha256:final.sha256,highWaterBytes:final.highWaterBytes,afterFinalWrites:final.afterFinalWrites},allocation,restoreCharge,workingCharge,readerCharge,runtimeLinks,maxChargedWithRestore}));
});
