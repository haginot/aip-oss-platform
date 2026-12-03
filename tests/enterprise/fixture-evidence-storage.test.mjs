import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {saveFixtureEvidence,readFixtureEvidence} from './fixture-evidence-storage.mjs';
import {calibrationInventory} from '../../scripts/enterprise/calibration-chunks.mjs';

function fixture(t){
 const base=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'fixture-storage-')));
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const source=join(base,'source'),root=join(base,'working');fs.mkdirSync(source);return {base,source,root};
}
const hash=b=>createHash('sha256').update(b).digest('hex');
function snapshot(root){
 const rows=[];
 function walk(p,path){const s=fs.lstatSync(p),meta={mode:s.mode,ino:s.ino,size:s.size,mtime:s.mtimeMs,ctime:s.ctimeMs};
  rows.push({path,...meta,raw:s.isFile()?fs.readFileSync(p).toString('base64'):s.isSymbolicLink()?fs.readlinkSync(p,{encoding:'buffer'}).toString('base64'):null});
  if(s.isDirectory())for(const n of fs.readdirSync(p).sort())walk(join(p,n),path+'/'+n);
 }walk(root,'');return rows;
}
test('binary bytes, all paths, empty directories and lstat survive shared deduplicated export',t=>{
 const {source,root,base}=fixture(t),raw=Buffer.from([0,255,128,10,13,0]);
 fs.mkdirSync(join(source,'empty'));fs.mkdirSync(join(source,'nested'));fs.writeFileSync(join(source,'nested','日本語.bin'),raw);fs.writeFileSync(join(source,'copy'),raw);
 const before=snapshot(source),context={records:[{type:'phase_complete',content:'actual trace'}],commands:[{status:1,stdout:'actual stdout',stderr:'actual stderr'}]};
 const a=saveFixtureEvidence(source,root,'first',context),b=saveFixtureEvidence(source,root,'second',context);
 assert.deepEqual(fs.readdirSync(join(root,'objects')),[hash(raw)]);
 assert.deepEqual(a.manifest.entries.map(e=>[e.path,e.type]),[['','directory'],['copy','file'],['empty','directory'],['nested','directory'],['nested/日本語.bin','file']]);
 assert.deepEqual(b.context,{...context,synthetic:true,productVerified:false});
 for(const label of ['first','second']){
  const saved=readFixtureEvidence(root,label);
  for(const e of saved.manifest.entries){assert.equal(e.lstat.mode,String(fs.lstatSync(join(source,e.path)).mode));if(e.type==='file'){assert.equal(e.bytes,raw.length);assert.deepEqual(saved.read(e),raw);}}
 }
 assert.deepEqual(snapshot(source),before);
 const inventory=calibrationInventory(base,'working');assert.equal(inventory.links.length,0);assert.equal(inventory.files.entries.length,5);
});
test('all symlinks are inert exact raw targets; outside target is never opened',t=>{
 const {source,root,base}=fixture(t),outside=join(base,'outside');fs.writeFileSync(outside,'outside secret');fs.writeFileSync(join(source,'regular'),'inside');
 const targets={dangling:Buffer.from('missing'),external:Buffer.from(outside),internal:Buffer.from('regular'),cyclic:Buffer.from('cyclic'),cycleA:Buffer.from('cycleB'),cycleB:Buffer.from('cycleA'),raw:Buffer.from([0x78,0xff,0x79])};
 for(const [name,target] of Object.entries(targets))fs.symlinkSync(target,join(source,name));
 const before=snapshot(source),outsideBefore=fs.statSync(outside),open=fs.openSync,read=fs.readFileSync;
 fs.openSync=function(p,...args){assert.notEqual(String(p),outside,'outside target opened');return open.call(this,p,...args);};
 fs.readFileSync=function(p,...args){assert.notEqual(String(p),outside,'outside target read');return read.call(this,p,...args);};
 let saved;try{saved=saveFixtureEvidence(source,root,'links');}finally{fs.openSync=open;fs.readFileSync=read;}
 for(const [name,raw] of Object.entries(targets)){const e=saved.manifest.entries.find(e=>e.path===name);assert.equal(e.type,'symlink');assert.equal(e.targetBase64,raw.toString('base64'));assert.equal(e.sha256,hash(raw));assert.equal(e.bytes,raw.length);}
 assert.deepEqual(snapshot(source),before);assert.equal(fs.statSync(outside).atimeMs,outsideBefore.atimeMs);
 assert.equal(calibrationInventory(base,'working').links.length,0);
});
test('object collision/tampering and ambiguous destinations are refused',t=>{
 const {source,root,base}=fixture(t),raw=Buffer.from('original');fs.writeFileSync(join(source,'file'),raw);
 saveFixtureEvidence(source,root,'first');
 assert.throws(()=>saveFixtureEvidence(source,root,'first'),/EEXIST/);
 assert.throws(()=>saveFixtureEvidence(source,root,'../escape'));
 assert.throws(()=>saveFixtureEvidence(source,join(source,'nested'),'nested'),/ambiguous/);
 fs.writeFileSync(join(root,'objects',hash(raw)),'tampered');
 assert.throws(()=>saveFixtureEvidence(source,root,'collision'),/object/);
 assert.throws(()=>readFixtureEvidence(root,'first'),/object/);
 fs.unlinkSync(join(root,'objects',hash(raw)));fs.symlinkSync(join(source,'file'),join(root,'objects',hash(raw)));
 assert.throws(()=>saveFixtureEvidence(source,root,'link-object'),/ambiguous/);
 const linked=join(base,'linked');fs.symlinkSync(root,linked);assert.throws(()=>saveFixtureEvidence(source,linked,'elsewhere'),/ambiguous/);
});
test('unsupported FIFO refuses without opening it or changing source',t=>{
 const {source,root}=fixture(t);const r=spawnSync('/usr/bin/mkfifo',[join(source,'fifo')],{timeout:5000,encoding:'utf8'});assert.equal(r.status,0,r.stderr);
 const before=snapshot(source);assert.throws(()=>saveFixtureEvidence(source,root,'fifo'),/unsupported evidence type/);assert.deepEqual(snapshot(source),before);
});
test('changed regular files and changed directory membership are refused',t=>{
 for(const mode of ['file','directory']){
  const {source,root}=fixture(t),p=join(source,'file');fs.writeFileSync(p,'original');
  const original=fs.readFileSync;let changed=false;
  fs.readFileSync=function(fd,...args){const raw=original.call(this,fd,...args);if(!changed&&typeof fd==='number'){changed=true;if(mode==='file')fs.appendFileSync(p,'changed');else fs.writeFileSync(join(source,'new'),'new');}return raw;};
  try{assert.throws(()=>saveFixtureEvidence(source,root,mode),/changed evidence file/);}finally{fs.readFileSync=original;}
 }
});
