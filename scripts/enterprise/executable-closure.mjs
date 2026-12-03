// Read the selected executable's dependencies without executing an unverified
// program. Apple shared-cache libraries remain an explicit host boundary.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import os from 'node:os';
import {dirname,join,resolve,isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
const hash=b=>createHash('sha256').update(b).digest('hex');
const cpus={arm64:0x0100000c,x64:0x01000007};

// The system JavaScript bridge supplies an Objective-C block with the native
// Darwin64 ABI. FD 3 is the very descriptor used to read the container. Copy
// the header and digest the mapped bytes while dyld's callback is live.
const selectorProgram = `function run(args) {
 const fileSize = Number(args[0]);
 ObjC.import('Foundation');
 ObjC.bindFunction('macho_best_slice_in_fd', ['int', ['int', 'id']]);
 ObjC.bindFunction('CC_SHA256', ['void *', ['void *', 'unsigned int', 'void *']]);
 const base64 = data => ObjC.unwrap(data.base64EncodedStringWithOptions(0));
 let calls = 0, witness;
 const callback = ObjC.block(['void', ['void *', 'uint64_t', 'uint64_t']], (pointer, start, length) => {
  const offset = Number(start), size = Number(length);
  if (++calls !== 1 || !Number.isSafeInteger(offset) || !Number.isSafeInteger(size) ||
      offset < 0 || size < 28 || size > 0xffffffff || offset > fileSize - size) return;
  const digest = $.NSMutableData.dataWithLength(32);
  $.CC_SHA256(pointer, size, digest.mutableBytes);
  witness = {offset, size, header: base64($.NSData.dataWithBytesLength(pointer, 12)), digest: base64(digest)};
 });
 const status = $.macho_best_slice_in_fd(3, callback);
 if (status !== 0 || calls !== 1 || !witness) throw Error('native slice unavailable: status=' + status + ' callbacks=' + calls);
 return JSON.stringify(witness);
}`;

function machHeader(raw) {
 assert(raw.length >= 12, 'truncated Mach-O header');
 const magic = raw.readUInt32BE(0);
 assert([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(magic), 'unsupported executable format');
 const little = magic === 0xcefaedfe || magic === 0xcffaedfe;
 const u32 = p => little ? raw.readUInt32LE(p) : raw.readUInt32BE(p);
 const header = magic === 0xfeedfacf || magic === 0xcffaedfe ? 32 : 28;
 return {u32, header, cpu: u32(4), subtype: u32(8)};
}

export function nativeMachOSlice(fd) {
 assert(process.platform === 'darwin' && Object.hasOwn(cpus, process.arch), 'unsupported native selector platform');
 const tool = '/usr/bin/osascript', file = fs.fstatSync(fd), inspector = fs.statSync(tool);
 assert(file.isFile() && Number.isSafeInteger(file.size), 'regular Mach-O file required');
 assert(file.dev !== inspector.dev || file.ino !== inspector.ino, 'selector cannot execute the inspected file');
 const result = spawnSync(tool, ['-l', 'JavaScript', '-e', selectorProgram, String(file.size)], {
  stdio: ['ignore', 'pipe', 'pipe', fd], cwd: '/', env: {LC_ALL: 'C'}, encoding: 'utf8',
  timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 4096,
 });
 assert.ifError(result.error);
 assert(result.status === 0 && result.signal === null, 'native Mach-O selector failed: ' + result.stderr);
 const {offset, size, header, digest} = JSON.parse(result.stdout);
 const prefix = Buffer.from(header, 'base64'), checksum = Buffer.from(digest, 'base64');
 assert(prefix.length === 12 && prefix.toString('base64') === header &&
        checksum.length === 32 && checksum.toString('base64') === digest, 'invalid native slice witness');
 const {cpu, subtype} = machHeader(prefix);
 return {offset, size, cpu, subtype, sha256: checksum.toString('hex')};
}

function thinLayout(raw) {
 const layout = machHeader(raw), {header, u32, cpu} = layout;
 assert(raw.length >= header, 'truncated Mach-O header');
 const abi = cpu >>> 24;
 if (abi === 0 || abi === 1) assert.equal(header, abi === 1 ? 32 : 28, 'inconsistent Mach-O ABI and header width');
 const count = u32(16), bytes = u32(20);
 assert(count <= 65536 && count * 8 <= bytes && bytes <= raw.length - header, 'load command table bounds');
 return {...layout, count, bytes};
}

function visitLoadCommands({u32, header, count, bytes}, visit) {
 const end = header + bytes;
 let offset = header;
 for (let n = 0; n < count; n++) {
  assert(offset + 8 <= end, 'truncated load command');
  const command = u32(offset), size = u32(offset + 4);
  assert(size >= 8 && size <= end - offset, 'load command bounds');
  visit?.(command, offset, size);
  offset += size;
 }
 assert.equal(offset, end, 'load command size mismatch');
}

function selectedSlice(input, cpu, selectSlice) {
 const magic = input.readUInt32BE(0);
 if (![0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca].includes(magic)) return input;
 const little = magic === 0xbebafeca || magic === 0xbfbafeca;
 const wide = magic === 0xcafebabf || magic === 0xbfbafeca;
 const u32 = p => little ? input.readUInt32LE(p) : input.readUInt32BE(p);
 const u64 = p => Number(little ? input.readBigUInt64LE(p) : input.readBigUInt64BE(p));
 const count = u32(4), stride = wide ? 32 : 20, tableEnd = 8 + count * stride;
 assert(count > 0 && count <= 64 && tableEnd <= input.length, 'fat architecture table');
 const records = [], architectures = new Set();
 for (let p = 8; p < tableEnd; p += stride) {
  const offset = wide ? u64(p + 8) : u32(p + 8), size = wide ? u64(p + 16) : u32(p + 12);
  assert(Number.isSafeInteger(offset) && Number.isSafeInteger(size) && offset >= tableEnd &&
         size >= 28 && size <= input.length - offset, 'fat slice bounds');
  assert(offset % (2 ** u32(p + (wide ? 24 : 16))) === 0, 'fat slice alignment');
  if (wide) assert.equal(u32(p + 28), 0, 'fat reserved field');
  const record = {offset, size, cpu: u32(p), subtype: u32(p + 4)};
  const key = record.cpu + '/' + record.subtype;
  assert(!architectures.has(key), 'duplicate fat architecture');
  architectures.add(key);
  const header = thinLayout(input.subarray(offset, offset + size));
  assert(header.cpu === record.cpu && header.subtype === record.subtype, 'fat record and Mach-O header differ');
  visitLoadCommands(header);
  records.push(record);
 }
 records.sort((a, b) => a.offset - b.offset);
 for (let n = 1; n < records.length; n++) {
  assert(records[n - 1].offset + records[n - 1].size <= records[n].offset, 'overlapping fat slices');
 }
 const candidates = records.filter(record => record.cpu === cpu);
 assert(candidates.length, 'missing or ambiguous selected Mach-O architecture');
 // A standalone buffer retains its unique-CPU parsing contract. A file-backed
 // selection always has to agree with the native callback, even for one match.
 let record;
 if (selectSlice === undefined) {
  assert.equal(candidates.length, 1, 'native selector required for ambiguous Mach-O architecture');
  [record] = candidates;
 } else {
  const choice = selectSlice();
  record = candidates.find(r => r.offset === choice?.offset && r.size === choice.size &&
                                r.cpu === choice.cpu && r.subtype === choice.subtype);
  assert(record, 'native slice does not match a fat record');
  assert.equal(hash(input.subarray(record.offset, record.offset + record.size)), choice.sha256, 'native slice bytes differ');
 }
 return input.subarray(record.offset, record.offset + record.size);
}

export function machoDependencies(input,arch=process.arch,selectSlice){
 assert(Buffer.isBuffer(input)&&input.length>=28,'Mach-O header required');
 assert(typeof arch === 'string' && Object.hasOwn(cpus, arch), 'unsupported executable architecture');
 const raw = selectedSlice(input, cpus[arch], selectSlice);
 const layout = thinLayout(raw), {u32, cpu} = layout;
 assert.equal(cpu, cpus[arch], 'executable architecture differs');
 const libraries=[],rpaths=[];
 visitLoadCommands(layout, (command, offset, size) => {
  const string=()=>{
   assert(size>=12);const at=u32(offset+8);assert(at>=12&&at<size,'load string offset');
   const end=raw.indexOf(0,offset+at);assert(end>=offset+at&&end<offset+size,'unterminated load string');
   const value=raw.toString('utf8',offset+at,end);assert(value&&!/[\x00-\x1f\ufffd]/.test(value),'invalid load string');return value;
  };
  if([0xc,0x80000018,0x8000001f,0x20,0x80000023].includes(command))libraries.push({path:string(),kind:command});
  else if(command===0x8000001c)rpaths.push(string());
  else if([0x6,0x10].includes(command))throw Error('unsupported legacy library load command');
  else if(command===0x27)throw Error('embedded DYLD environment is not an approved dependency route');
 });
 return {libraries,rpaths};
}

function fileIdentity(path, inspectDependencies = false){
 const target=fs.realpathSync(path),fd=fs.openSync(target,'r');
 try{
  const before=fs.fstatSync(fd,{bigint:true});assert(before.isFile(),'regular library required');const raw=fs.readFileSync(fd);
  const parsed = inspectDependencies ? machoDependencies(raw, process.arch, () => nativeMachOSlice(fd)) : undefined;
  const after=fs.fstatSync(fd,{bigint:true}),current=fs.statSync(path,{bigint:true});
  assert.equal(BigInt(raw.length), before.size, 'incomplete dependency read');
  for(const key of ['dev','ino','size','mtimeNs','ctimeNs','mode']){assert.equal(before[key],after[key],'dependency changed while read');assert.equal(before[key],current[key],'dependency replaced while read');}
  assert.equal(fs.realpathSync(path),target,'dependency link changed');
  return {identity:{path,target,bytes:raw.length,mode:Number(before.mode&0o7777n),sha256:hash(raw)},parsed};
 }finally{fs.closeSync(fd);}
}
const system=p=>{
 const path=fs.existsSync(p)?fs.realpathSync(p):resolve(p);
 return path.startsWith('/usr/lib/')||path.startsWith('/System/Library/');
};
function expand(path,loader,executable){
 if(path==='@loader_path')return dirname(loader);
 if(path==='@executable_path')return dirname(executable);
 if(path.startsWith('@loader_path/'))return resolve(dirname(loader),path.slice(13));
 if(path.startsWith('@executable_path/'))return resolve(dirname(executable),path.slice(17));
 assert(isAbsolute(path),'unknown dynamic-library token '+path);return path;
}
export function dynamicLibraryClosure(executables){
 assert.equal(process.platform,'darwin','Mach-O closure requires Darwin');
 const files=new Map(),edges=[],systems=new Set(),visited=new Set();
 const queue=executables.map(path=>({path,executable:fs.realpathSync(path),inherited:[]}));
 while(queue.length){
  const current=queue.shift(),key=JSON.stringify(current);if(visited.has(key))continue;visited.add(key);
  assert(visited.size<=4096,'dependency closure bound');
  const {identity,parsed}=fileIdentity(current.path,true);files.set(identity.path,identity);
  const search=[...new Set([...parsed.rpaths.map(p=>expand(p,identity.target,current.executable)),...current.inherited])];
  for(const lib of parsed.libraries){
   let target;
   if(lib.path.startsWith('@rpath/')){
    const choices=[...new Set(search.map(p=>join(p,lib.path.slice(7))).filter(p=>fs.existsSync(p)).map(p=>fs.realpathSync(p)))];
    assert.equal(choices.length,1,'missing or ambiguous @rpath dependency '+lib.path);target=choices[0];
   }else target=expand(lib.path,identity.target,current.executable);
   edges.push({from:identity.path,reference:lib.path,kind:lib.kind,executable:current.executable,target});
   if(system(target)){systems.add(target);continue;}
   queue.push({path:target,executable:current.executable,inherited:search});
  }
 }
 return {schemaVersion:1,purpose:'DECLARED_MACHO_DEPENDENCY_CLOSURE',architecture:process.arch,
  platform:{release:os.release(),version:os.version(),trust:'Apple system shared-cache libraries are a declared host boundary'},
  files:[...files.values()].sort((a,b)=>a.path.localeCompare(b.path,'en')),edges,systemLibraries:[...systems].sort()};
}

// The product invokes Python with -I -S: no user/site packages or environment
// search path. Preserve bytecode too; -B alone would not prevent reading it.
export function pythonStandardLibrary(executable){
 const target=fs.realpathSync(executable),match=target.match(/^(.*\/Frameworks\/Python\.framework\/Versions\/(\d+\.\d+))\/bin\/python\d+\.\d+$/);
 assert(match,'unreviewed Python installation layout: selected='+JSON.stringify(executable)+' resolved='+JSON.stringify(target));
 const prefix=match[1],root=join(prefix,'lib','python'+match[2]),files=[],extensions=[];
 const walk=(directory,rel='')=>{
  for(const name of fs.readdirSync(directory).sort()){
   const path=rel?rel+'/'+name:name;if(path==='site-packages')continue;
   const full=join(root,path),st=fs.lstatSync(full);
   if(st.isSymbolicLink()){
    const resolved=fs.realpathSync(full),sharedCore=resolved===join(prefix,'Python')&&new RegExp('^config-'+match[2].replace('.','\\.')+'-darwin/libpython'+match[2].replace('.','\\.')+'\\.(a|dylib)$').test(path);
    assert(resolved.startsWith(root+'/')||sharedCore,'Python standard-library alias escapes');
    files.push({path,type:'symlink',target:fs.readlinkSync(full),...(sharedCore?{sharedCore:fileIdentity(resolved).identity}:{})});
   }else if(st.isDirectory()){
    files.push({path,type:'directory',mode:st.mode&0o777});walk(full,path);
   }else{
    assert(st.isFile(),'Python standard-library type');const {identity}=fileIdentity(full);
    files.push({path,type:'file',bytes:identity.bytes,mode:identity.mode&0o777,sha256:identity.sha256});
    if(path.endsWith('.so'))extensions.push(full);
   }
  }
 };
 walk(root);
 const zip=join(prefix,'lib','python'+match[2].replace('.','')+'.zip');
 assert(!fs.existsSync(zip),'unreviewed Python zipped standard library');
 return {root,mode:fs.statSync(root).mode&0o777,files,absentZip:zip,siteDisabledBy:['-I','-S'],nativeExtensions:dynamicLibraryClosure(extensions)};
}
