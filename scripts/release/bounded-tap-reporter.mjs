// Only diagnostic messages change representation. Node's TAP reporter still
// receives every event, including failures, assertions, plans and summaries.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,relative,resolve,basename,dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {deflateRawSync,inflateRawSync} from 'node:zlib';
import {tap} from 'node:test/reporters';
import {readRetainedFile} from '../enterprise/retained-file.mjs';

export const diagnosticLimits=Object.freeze({file:32*1024**2-1,total:128*1024**2,reserve:128*1024**2,threshold:1024});
const sha=b=>createHash('sha256').update(b).digest('hex');
const headerBytes=44;
export function decodeDiagnostic(root,ref){
 assert.equal(ref.encoding,'deflate-raw-diagnostic-v1');
 assert(Number.isSafeInteger(ref.decodedBytes)&&ref.decodedBytes>0&&ref.decodedBytes<=diagnosticLimits.file,'diagnostic decoded bound');
 assert(Number.isSafeInteger(ref.storedBytes)&&ref.storedBytes>headerBytes&&ref.storedBytes<=diagnosticLimits.file,'diagnostic stored bound');
 assert.match(ref.decodedSha256,/^[a-f0-9]{64}$/);assert.match(ref.storedSha256,/^[a-f0-9]{64}$/);
 assert.equal(ref.path,ref.storedSha256+'.diag','diagnostic path');
 const dir=fs.lstatSync(root);assert(dir.isDirectory()&&!dir.isSymbolicLink(),'diagnostic directory');
 const packed=readRetainedFile(join(root,ref.path),{maxBytes:ref.storedBytes,label:'diagnostic artifact'});
 assert.equal(sha(packed),ref.storedSha256,'diagnostic stored hash');
 assert.equal(packed.toString('ascii',0,4),'DT01','diagnostic format');
 assert.equal(packed.readBigUInt64BE(4),BigInt(ref.decodedBytes),'diagnostic decoded length');
 assert.equal(packed.subarray(12,44).toString('hex'),ref.decodedSha256,'diagnostic header hash');
 const decoded=inflateRawSync(packed.subarray(headerBytes),{maxOutputLength:ref.decodedBytes,info:true});
 assert.equal(decoded.engine.bytesWritten,packed.length-headerBytes,'trailing diagnostic bytes');
 assert.equal(decoded.buffer.length,ref.decodedBytes,'diagnostic length');
 assert.equal(sha(decoded.buffer),ref.decodedSha256,'diagnostic decoded hash');
 return decoded.buffer;
}
export function diagnosticStore(root){
 const parent=dirname(root),parentIdentity=fs.lstatSync(parent);
 assert(parentIdentity.isDirectory()&&!parentIdentity.isSymbolicLink(),'diagnostic parent directory');
 fs.mkdirSync(root,{mode:0o700}); // Exclusive attempt; never rewrite old evidence.
 const refs=new Map();let rawBytes=0,chargedBytes=0,parentSynced=false;
 return message=>{
  assert.equal(typeof message,'string');
  const raw=Buffer.from(message,'utf8');assert.equal(raw.toString('utf8'),message,'diagnostic UTF-8 roundtrip');
  assert(raw.length>0&&raw.length<=diagnosticLimits.file,'diagnostic decoded bound');
  const decodedSha256=sha(raw);
  if(refs.has(decodedSha256)){const ref=refs.get(decodedSha256);assert.deepEqual(decodeDiagnostic(root,ref),raw);return ref;}
  assert(rawBytes+raw.length<=diagnosticLimits.total,'diagnostic aggregate decoded bound');
  const header=Buffer.alloc(headerBytes);header.write('DT01');header.writeBigUInt64BE(BigInt(raw.length),4);Buffer.from(decodedSha256,'hex').copy(header,12);
  const packed=Buffer.concat([header,deflateRawSync(raw,{level:9})]);
  assert(packed.length<=diagnosticLimits.file,'diagnostic stored bound');
  const space=fs.statfsSync(root),unit=Math.max(4096,space.bsize),allocation=Math.ceil(packed.length/unit)*unit;
  assert(chargedBytes+allocation+Math.max(unit,fs.lstatSync(root).blocks*512)<=diagnosticLimits.total,'diagnostic allocation bound');
  assert(space.bavail*space.bsize>=diagnosticLimits.reserve+allocation,'diagnostic preservation reserve');
  const storedSha256=sha(packed),ref={encoding:'deflate-raw-diagnostic-v1',path:storedSha256+'.diag',decodedBytes:raw.length,decodedSha256,storedBytes:packed.length,storedSha256};
  const fd=fs.openSync(join(root,ref.path),'wx',0o600);
  try{fs.writeFileSync(fd,packed);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  const dir=fs.openSync(root,'r');try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
  // Persist the new diagnostics name before publishing any reference. Do this
  // after saving the artifact so a parent-fsync failure retains the complete
  // original diagnostic for inspection; no reference is returned on failure.
  if(!parentSynced){
   const fd=fs.openSync(parent,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
   try{
    for(const st of [fs.fstatSync(fd),fs.lstatSync(parent)]){
     assert(st.isDirectory()&&!st.isSymbolicLink(),'diagnostic parent directory');
     for(const key of ['dev','ino'])assert.equal(st[key],parentIdentity[key],'diagnostic parent changed');
    }
    fs.fsyncSync(fd);parentSynced=true;
   }finally{fs.closeSync(fd);}
  }
  assert.deepEqual(decodeDiagnostic(root,ref),raw,'diagnostic publication roundtrip');
  chargedBytes+=Math.max(packed.length,fs.statSync(join(root,ref.path)).blocks*512,allocation);
  assert(chargedBytes+fs.lstatSync(root).blocks*512<=diagnosticLimits.total,'diagnostic actual allocation bound');
  rawBytes+=raw.length;refs.set(decodedSha256,ref);return ref;
 };
}
export function verifyDiagnosticCapture(stdout,root,cwd){
 const seen=new Set();let decodedBytes=0,allocatedBytes=0;
 for(const line of stdout.split('\n')){
  const match=line.match(/^\s*# LOSSLESS_DIAGNOSTIC (\{.*\})$/);if(!match)continue;
  const ref=JSON.parse(match[1]),path=resolve(cwd,ref.path);
  assert.equal(dirname(path),resolve(root),'foreign diagnostic path');
  const local={...ref,path:basename(path)};decodeDiagnostic(root,local);
  if(!seen.has(local.path)){
   seen.add(local.path);decodedBytes+=local.decodedBytes;
   const st=fs.lstatSync(path);allocatedBytes+=Math.max(st.size,st.blocks*512);
  }
  assert(decodedBytes<=diagnosticLimits.total&&allocatedBytes<=diagnosticLimits.total,'diagnostic aggregate bound');
 }
 if(fs.existsSync(root)){
  const st=fs.lstatSync(root);assert(st.isDirectory()&&!st.isSymbolicLink(),'diagnostic directory');
  allocatedBytes+=st.blocks*512;assert(allocatedBytes<=diagnosticLimits.total,'diagnostic directory allocation bound');
  assert.deepEqual(fs.readdirSync(root).sort(),[...seen].sort(),'unreferenced diagnostic artifact');
 }
 return {files:seen.size,decodedBytes,allocatedBytes};
}
export async function* compactDiagnostics(source,root){
 let store;
 for await(const event of source){
  if(event.type==='test:diagnostic'&&typeof event.data.message==='string'&&Buffer.byteLength(event.data.message)>diagnosticLimits.threshold){
   store??=diagnosticStore(root);
   const ref=store(event.data.message);
   yield {...event,data:{...event.data,message:'LOSSLESS_DIAGNOSTIC '+JSON.stringify({...ref,path:relative(process.cwd(),join(root,ref.path))})}};
  }else yield event;
 }
}
export default async function* reporter(source){
 assert(process.env.AIP_RELEASE_DIAGNOSTICS_DIR,'owned diagnostic destination required');
 yield* tap(compactDiagnostics(source,resolve(process.env.AIP_RELEASE_DIAGNOSTICS_DIR)));
}
