import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {machoDependencies,dynamicLibraryClosure,nativeMachOSlice} from '../../scripts/enterprise/executable-closure.mjs';
const arm = 0x0100000c, intel = 0x01000007;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function thin(commands, cpu=arm, {subtype=0, little=true, wide=true}={}) {
 const write = little ? 'writeUInt32LE' : 'writeUInt32BE';
 const bytes = commands.map(([command, value]) => {
  const text = Buffer.from(value + '\0'), size = Math.ceil((12 + text.length) / 8) * 8;
  const data = Buffer.alloc(size);
  data[write](command, 0); data[write](size, 4); data[write](12, 8); text.copy(data, 12);
  return data;
 });
 const header = Buffer.alloc(wide ? 32 : 28);
 header[write](wide ? 0xfeedfacf : 0xfeedface, 0); header[write](cpu, 4); header[write](subtype, 8);
 header[write](bytes.length, 16); header[write](bytes.reduce((sum, data) => sum + data.length, 0), 20);
 return Buffer.concat([header, ...bytes]);
}

function fatFixture(slices, {little=false, wide=false, reverse=false}={}) {
 const stride = wide ? 32 : 20, table = Buffer.alloc(8 + stride * slices.length);
 const write = little ? 'writeUInt32LE' : 'writeUInt32BE';
 const write64 = little ? 'writeBigUInt64LE' : 'writeBigUInt64BE';
 table[write](wide ? 0xcafebabf : 0xcafebabe, 0); table[write](slices.length, 4);
 let offset = table.length;
 const records = slices.map(({cpu, subtype, data}, index) => {
  const p = 8 + stride * (reverse ? slices.length - index - 1 : index), size = data.length;
  table[write](cpu, p); table[write](subtype, p + 4);
  if (wide) {
   table[write64](BigInt(offset), p + 8); table[write64](BigInt(size), p + 16);
  } else {
   table[write](offset, p + 8); table[write](size, p + 12);
  }
  const record = {offset, size, cpu, subtype, sha256: sha(data)};
  offset += size;
  return record;
 });
 return {raw: Buffer.concat([table, ...slices.map(s => s.data)]), records};
}
const fixtureSlice = (cpu, subtype, path, options={}) => ({cpu, subtype,
 data: thin([[0xc, path]], cpu, {...options, subtype})});
const expectedLibrary = path => ({libraries: [{kind: 0xc, path}], rpaths: []});
test('real loader command kinds and rpaths survive parsing exactly',()=>{
 const b=thin([[0xc,'/usr/lib/libSystem.B.dylib'],[0x80000018,'@rpath/weak.dylib'],[0x8000001f,'@loader_path/reexport.dylib'],[0x80000023,'@executable_path/upward.dylib'],[0x8000001c,'@loader_path']]);
 assert.deepEqual(machoDependencies(b,'arm64'),{libraries:[
 {path:'/usr/lib/libSystem.B.dylib',kind:0xc},{path:'@rpath/weak.dylib',kind:0x80000018},
 {path:'@loader_path/reexport.dylib',kind:0x8000001f},{path:'@executable_path/upward.dylib',kind:0x80000023}],rpaths:['@loader_path']});
});
test('malformed Mach-O and injected loader environment are refused',()=>{
 const b=thin([[0xc,'/usr/lib/libSystem.B.dylib']]);
 const bad=[];
 const edit=(offset,value)=>{const x=Buffer.from(b);x.writeUInt32LE(value,offset);bad.push(x);};
 edit(20,0x7fffffff);edit(36,4);edit(40,0);edit(16,2);edit(20,b.length);
 const noZero=Buffer.from(b);noZero.fill(65,44);bad.push(noZero);
 for(const x of bad)assert.throws(()=>machoDependencies(x,'arm64'));
 assert.throws(()=>machoDependencies(thin([[0x27,'DYLD_INSERT_LIBRARIES=/tmp/foreign']]),'arm64'),/DYLD/);
 assert.throws(()=>machoDependencies(b,'x64'),/architecture differs/);
 assert.throws(()=>machoDependencies(Buffer.alloc(32),'arm64'),/format/);
});
test('fat binary selects only one bounded matching architecture',()=>{
 const b=thin([]),head=Buffer.alloc(28);head.writeUInt32BE(0xcafebabe);head.writeUInt32BE(1,4);head.writeUInt32BE(0x0100000c,8);head.writeUInt32BE(28,16);head.writeUInt32BE(b.length,20);
 assert.deepEqual(machoDependencies(Buffer.concat([head,b]),'arm64'),{libraries:[],rpaths:[]});
 const x=Buffer.concat([head,b]);x.writeUInt32BE(0xffffffff,16);assert.throws(()=>machoDependencies(x,'arm64'),/bounds/);
 assert.throws(()=>machoDependencies(Buffer.concat([head,b]),'x64'),/missing or ambiguous/);
});

test('real filesystem library closure detects changed bytes and loader resolution', {skip: process.platform !== 'darwin'}, t=>{
 const hostThin = commands => thin(commands, process.arch === 'x64' ? intel : arm);
 const v=fs.statfsSync(tmpdir());assert(v.bavail*v.bsize>=128*1024**2+1024**2,'fixture reserve');
 const root=fs.mkdtempSync(join(tmpdir(),'macho-closure-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const exe=join(root,'program'),lib=join(root,'lib.dylib');
 fs.writeFileSync(lib,hostThin([]));fs.writeFileSync(exe,hostThin([[0xc,'@loader_path/lib.dylib']]));
 const original=dynamicLibraryClosure([exe]);assert.equal(original.files.length,2);assert.equal(original.edges[0].target,lib);
 fs.appendFileSync(lib,'changed');assert.notDeepEqual(dynamicLibraryClosure([exe]),original);
 fs.unlinkSync(lib);assert.throws(()=>dynamicLibraryClosure([exe]),/ENOENT/);
 fs.writeFileSync(exe,hostThin([[0xc,'@unknown/lib.dylib']]));assert.throws(()=>dynamicLibraryClosure([exe]),/unknown dynamic-library token/);
 fs.writeFileSync(exe,hostThin([[0xc,'/usr/lib/../../missing-not-system/lib.dylib']]));
 assert.throws(()=>dynamicLibraryClosure([exe]),/ENOENT/,'lexical system prefix must not hide an external dependency');
});

test('buffered arm64 and x64 thin files and all four fat encodings', () => {
 for (const [arch, cpu] of [['arm64', arm], ['x64', intel]]) {
  for (const little of [false, true]) {
   const target = fixtureSlice(cpu, 0, '/target', {little});
   const other = fixtureSlice(7, 3, '/i386', {little, wide: false});
   assert.deepEqual(machoDependencies(target.data, arch), expectedLibrary('/target'));
   for (const wide of [false, true]) {
    const {raw} = fatFixture([other, target], {wide, little});
    assert.deepEqual(machoDependencies(raw, arch), expectedLibrary('/target'));
   }
  }
 }
 for (const arch of ['ia32', 'ppc', 'constructor']) {
  assert.throws(() => machoDependencies(thin([]), arch), /unsupported executable architecture/);
 }
});

test('same-CPU choices follow the witnessed subtype and bytes in either table order', () => {
 for (const [arch, cpu, first, second] of [['arm64', arm, 0x80000002, 0x8000000c], ['x64', intel, 3, 8]]) {
  const slices = [fixtureSlice(cpu, first, '/first'), fixtureSlice(cpu, second, '/second')];
  for (const reverse of [false, true]) {
   const {raw, records} = fatFixture(slices, {reverse});
   assert.throws(() => machoDependencies(raw, arch), /native selector required/);
   assert.deepEqual(machoDependencies(raw, arch, () => records[0]), expectedLibrary('/first'));
   assert.deepEqual(machoDependencies(raw, arch, () => records[1]), expectedLibrary('/second'));
  }
 }
});

test('missing, stale, incompatible and partial native witnesses fail closed', () => {
 const {raw, records: [choice]} = fatFixture([fixtureSlice(arm, 2, '/first')]);
 const parse = witness => machoDependencies(raw, 'arm64', () => witness);
 for (const change of [{offset: 0}, {size: choice.size - 1}, {cpu: intel}, {subtype: 0x80000002}]) {
  assert.throws(() => parse({...choice, ...change}), /native slice does not match/);
 }
 for (const missing of [null, undefined, {}, []]) assert.throws(() => parse(missing), /native slice does not match/);
 assert.throws(() => parse({...choice, sha256: undefined}), /native slice bytes differ/);
 raw[raw.length - 1] ^= 1;
 assert.throws(() => parse(choice), /native slice bytes differ/);
 assert.throws(() => machoDependencies(raw, 'arm64', () => {throw Error('selector unavailable');}), /selector unavailable/);
});

test('invalid entries in any part of the universal table are refused before selection', () => {
 const slices = [fixtureSlice(arm, 2, '/first'), fixtureSlice(intel, 3, '/second')];
 const {raw, records: [first, second]} = fatFixture(slices);
 function refused(input, message) {
  assert.throws(() => machoDependencies(input, 'arm64', () => assert.fail('unexpected selector call')), message);
 }
 function corrupt(p, value, message) {
  const copy = Buffer.from(raw); copy.writeUInt32BE(value, p); refused(copy, message);
 }
 corrupt(4, 0, /architecture table/); corrupt(4, 65, /architecture table/);
 refused(raw.subarray(0, 32), /architecture table/);
 corrupt(16, 47, /slice bounds/); corrupt(36, raw.length, /slice bounds/); corrupt(40, 0, /slice bounds/);
 corrupt(20, first.size + 1, /overlapping/); corrupt(44, 30, /alignment/);
 corrupt(28, arm, /record and Mach-O header differ/); corrupt(32, 2, /record and Mach-O header differ/);
 corrupt(second.offset, 0, /unsupported executable format/);
 const malformed = Buffer.from(raw); malformed.writeUInt32LE(0xffffffff, second.offset + 36);
 refused(malformed, /load command bounds/);
 const short = Buffer.from(raw); short.writeUInt32BE(0xcefaedfe, second.offset);
 refused(short, /inconsistent Mach-O ABI/);
 refused(fatFixture([slices[0], fixtureSlice(7, 3, '/wrong-width')]).raw, /inconsistent Mach-O ABI/);
 const duplicate = Buffer.from(raw); duplicate.copy(duplicate, 28, 8, 28);
 refused(duplicate, /duplicate fat architecture/);
 refused(fatFixture([slices[0], slices[0]]).raw, /duplicate fat architecture/);
 for (const at of [16, 24]) {
  const {raw: wide} = fatFixture(slices, {wide: true}); wide.writeBigUInt64BE(2n ** 53n + 1n, at);
  refused(wide, /slice bounds/);
 }
 const {raw: reserved} = fatFixture(slices, {wide: true}); reserved.writeUInt32BE(1, 36);
 refused(reserved, /reserved/);
});

test('native selectors bind the four system executables to the bytes used for closure', {skip: process.platform !== 'darwin'}, t => {
 const paths = ['/bin/sh', '/bin/ps', '/usr/sbin/sysctl', '/usr/bin/sandbox-exec'];
 const closure = dynamicLibraryClosure(paths);
 for (const path of paths) {
  const fd = fs.openSync(path, 'r');
  try {
   assert(fs.fstatSync(fd).size <= 4 * 1024 ** 2, 'system fixture bound');
   const input = fs.readFileSync(fd), witness = nativeMachOSlice(fd);
   const {offset, size, sha256} = witness, slice = input.subarray(offset, offset + size);
   assert.equal(slice.length, size); assert.equal(sha(slice), sha256);
   assert.equal(slice.readUInt32LE(4), witness.cpu); assert.equal(slice.readUInt32LE(8), witness.subtype);
   const libraries = closure.edges.filter(e => e.from === path).map(e => ({kind: e.kind, path: e.reference}));
   assert.deepEqual(machoDependencies(slice).libraries, libraries);
   const identity = closure.files.find(f => f.path === path);
   assert.equal(identity.sha256, sha(input)); assert.equal(identity.bytes, input.length);
   t.diagnostic(JSON.stringify({identity, witness, libraries}));
  } finally {fs.closeSync(fd);}
 }
});

test('a real native refusal and selector self-inspection produce no dependencies', {skip: process.platform !== 'darwin'}, () => {
 for (const [path, message] of [[import.meta.filename, /native Mach-O selector failed/],
                                ['/usr/bin/osascript', /cannot execute the inspected file/]]) {
  const fd = fs.openSync(path, 'r');
  try {assert.throws(() => nativeMachOSlice(fd), message);} finally {fs.closeSync(fd);}
 }
});
