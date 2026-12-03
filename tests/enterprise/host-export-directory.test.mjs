import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {systemDirectoryRuntime, createSystemDirectoryRuntime, verifySystemDirectoryRuntime,
  directoryEnvironment, directoryRubyFlags} from '../../scripts/enterprise/system-directory-runtime.mjs';
import {bindDirectoryReader, createDirectoryReader, DirectoryDeviceChange} from '../native-controls/host-export-directory.mjs';

const helperURL = new URL('../native-controls/host-export-directory.rb', import.meta.url);
const rawHelper = fs.readFileSync(helperURL);
const st = {dev: 1, ino: 2, mode: 0o40700, uid: 3, gid: 4, blocks: 8, isDirectory: () => true};
const snapshot = {executable: '/usr/bin/ruby', source: 'authenticated snapshot'};
function binding(runtime) {
  return {purpose: 'FRESH_ENTRY_RELEASE_SOURCE', directoryRuntime: runtime,
    files: ['tests/native-controls/host-export-directory.rb', 'tests/native-controls/host-export-directory.mjs',
      'scripts/enterprise/system-directory-runtime.mjs'].map(path => {
      const raw = fs.readFileSync(new URL('../../' + path, import.meta.url));
      return {path, bytes: raw.length, sha256: createHash('sha256').update(raw).digest('hex')};
    })};
}
function mappedDisk(helper, overrides = {}) {
  return {...fs, openSync(path, flags) {
    return fs.openSync(path instanceof URL && path.href === helperURL.href ? helper : path, flags);
  }, ...overrides};
}

// One actual probe only, explicitly selected outside node --test.
function primitiveProbe() {
  assert.equal(process.version, 'v22.23.3');
  const started = performance.now(), runtime = systemDirectoryRuntime(), initialMs = performance.now() - started;
  const manifest = binding(runtime), admission = performance.now();
  verifySystemDirectoryRuntime(runtime);
  const admissionMs = performance.now() - admission;
  const root = fs.mkdtempSync(join(process.cwd(), '.v37-fd-probe-'));
  const path = join(root, 'original'), moved = join(root, 'pinned'), helper = join(root, 'reader.rb');
  let closed = 0, reads = 0;
  try {
    fs.mkdirSync(path); fs.writeFileSync(join(path, '原本'), ''); fs.writeFileSync(helper, rawHelper);
    const expected = fs.lstatSync(path);
    const disk = mappedDisk(helper, {
      openSync(name, flags) {
        if (name instanceof URL) return fs.openSync(name.href === helperURL.href ? helper : name, flags);
        const fd = fs.openSync(name, flags);
        fs.renameSync(path, moved); fs.mkdirSync(path); fs.writeFileSync(join(path, 'PAYLOAD_SENTINEL'), '');
        return fd;
      },
      closeSync(fd) { fs.closeSync(fd); closed++; },
    });
    const reader = bindDirectoryReader(manifest, {disk, run(...args) {
      reads++; const result = spawnSync(...args);
      assert.equal(result.status, 0, result.stderr); return result;
    }});
    fs.writeFileSync(helper, "raise 'mutable pathname executed'\n");
    fs.renameSync(helper, helper + '.old'); fs.writeFileSync(helper, "raise 'replacement executed'\n");
    const enumeration = performance.now(), names = reader(path, expected, () => {});
    const enumerationMs = performance.now() - enumeration;
    assert.deepEqual(names, ['原本']);
    for (const field of ['dev', 'ino']) {
      let fd;
      const failing = {...fs, openSync(...args) { fd = fs.openSync(...args); return fd; }};
      assert.throws(() => createDirectoryReader(snapshot, failing, () => { throw Error('read reached'); })(
        path, {...fs.lstatSync(path), [field]: fs.lstatSync(path)[field] + 1}, () => {}));
      assert.throws(() => fs.fstatSync(fd), {code: 'EBADF'});
    }
    assert.equal(reads, 1); assert.equal(closed, 4); // three source FDs, one directory FD
    console.log(JSON.stringify({node: process.version, platform: process.platform, architecture: process.arch,
      ruby: runtime.executable, version: runtime.version, rootDevice: runtime.context.rootDevice,
      protection: runtime.protection, loadedFiles: runtime.files.length,
      nativeFiles: runtime.loadedClosure.files.length, initialMs, admissionMs, enumerationMs, names,
      sourceSnapshotOnly: true, replacementRead: false, preReadIdentityDeviceRefusal: true, closedOnFailure: true}));
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
}

// Synthetic immutable-host model: adversarial refusals must precede discovery.
function model(change = () => {}) {
  const base = '/System/Library/Frameworks/Ruby.framework/Versions/2.6/usr/lib/ruby/2.6.0';
  const native = base + '/universal-darwin24';
  const files = ['/sbin/mount', '/usr/bin/csrutil', '/usr/bin/ruby', base + '/fiddle.rb', base + '/json.rb',
    native + '/fiddle.bundle', native + '/json/ext/parser.bundle', native + '/json/ext/generator.bundle'];
  const state = {runs: [], flags: 'apfs, sealed, local, read-only', sip: true, authenticated: true,
    features: ['enumerator.so', 'thread.rb', 'rational.so', 'complex.so', ...files.slice(3)], paths: [base, native]};
  const disk = {
    realpathSync: path => path, existsSync: () => false,
    readdirSync: () => ['fiddle.rb', 'json.rb', 'universal-darwin24'],
    readFileSync: () => Buffer.from('protected source'), statSync: () => ({size: 16}),
    lstatSync: path => ({dev: 1, uid: 0, mode: files.includes(path) ? 0o100755 : 0o40755,
      isSymbolicLink: () => false, isDirectory: () => !files.includes(path), isFile: () => files.includes(path)}),
  };
  const options = {platform: 'darwin', arch: 'arm64', disk, identity: path => ({path, target: path}),
    closure: paths => ({architecture: 'arm64', files: paths.map(path => ({path})), systemLibraries: ['/usr/lib/libSystem.B.dylib']}),
    run(path, argv, opts) {
      state.runs.push(path); assert.deepEqual(opts.env, directoryEnvironment);
      let stdout;
      if (path === '/sbin/mount') stdout = '/dev/root on / (' + state.flags + ')\n' + (state.mount || '');
      else if (path === '/usr/bin/csrutil') stdout = argv[0] === 'status' ?
        `System Integrity Protection status: ${state.sip ? 'enabled' : 'disabled'}.\n` :
        `Authenticated Root status: ${state.authenticated ? 'enabled' : 'disabled'}.\n`;
      else {
        assert.deepEqual(argv.slice(0, 3), [...directoryRubyFlags, '-e']);
        stdout = JSON.stringify({version: '2.6.10', platform: 'universal-darwin24', pointer: 8, long: 8,
          features: state.features, paths: state.paths});
      }
      return {status: 0, signal: null, stdout};
    }};
  change({options, disk, state, base, native});
  return {bind: createSystemDirectoryRuntime(options), state, disk};
}

if (process.argv.includes('--primitive-probe')) {
  primitiveProbe();
} else {
  for (const field of ['dev', 'ino', 'mode', 'uid', 'gid']) {
    test(`FD adapter rejects changed ${field} before enumeration and closes`, () => {
      let closed = 0, runs = 0;
      const disk = {openSync: () => 42, fstatSync: () => ({...st, [field]: st[field] + 1}), closeSync: () => closed++};
      assert.throws(() => createDirectoryReader(snapshot, disk, () => runs++)('/ordinary', st, () => {}),
        field === 'dev' ? DirectoryDeviceChange : /ownership race/);
      assert.equal(runs, 0); assert.equal(closed, 1);
    });
  }
  for (const failure of ['spawn', 'timeout', 'signal', 'status', 'json', 'bytes', 'sample', 'allocation']) {
    test(`FD adapter closes on ${failure} failure`, () => {
      let closed = 0;
      const disk = {openSync: () => 42, fstatSync: () => st, closeSync: () => closed++};
      const run = (executable, argv, options) => {
        assert.equal(executable, '/usr/bin/ruby');
        assert.deepEqual(argv, [...directoryRubyFlags, '-e', snapshot.source]);
        assert.equal(options.stdio[3], 42); assert.equal(options.timeout, 5000);
        assert.equal(options.maxBuffer, 3 * 1024 ** 2); assert.deepEqual(options.env, {LC_ALL: 'C', LANG: 'C'});
        if (failure === 'spawn') throw Error('spawn');
        return {error: failure === 'timeout' ? Error('timeout') : undefined,
          signal: failure === 'signal' ? 'SIGKILL' : null, status: failure === 'status' ? 1 : 0,
          stdout: failure === 'json' ? '{' : JSON.stringify({names: [failure === 'bytes' ? '/w==' : '5pel5pys6Kqe'],
            samples: [st, {...st, ino: failure === 'sample' ? 7 : 2}]})};
      };
      assert.throws(() => createDirectoryReader(snapshot, disk, run)('/ordinary', st, () => {
        if (failure === 'allocation') throw Error('invalid allocation');
      }));
      assert.equal(closed, 1);
    });
  }
  test('FD adapter preserves Unicode and charges every handle sample', () => {
    let closed = 0;
    const samples = [], disk = {openSync: () => 42, fstatSync: () => st, closeSync: () => closed++};
    const run = () => ({signal: null, status: 0, stdout: JSON.stringify({names: ['5pel5pys6Kqe'], samples: [{...st, blocks: 64}, st]})});
    assert.deepEqual(createDirectoryReader(snapshot, disk, run)('/ordinary', st, s => samples.push(s.blocks)), ['日本語']);
    assert.deepEqual(samples, [8, 64, 8, 8]); assert.equal(closed, 1);
  });
  for (const names of [['Li4='], ['Lw=='], ['AA=='], ['YQ==', 'YQ=='], ['YQ='], [''], ['/w==']]) {
    test(`unsafe/lossy/duplicate name protocol refused: ${JSON.stringify(names)}`, () => {
      let closed = 0;
      const disk = {openSync: () => 42, fstatSync: () => st, closeSync: () => closed++};
      assert.throws(() => createDirectoryReader(snapshot, disk, () => ({status: 0, signal: null,
        stdout: JSON.stringify({names, samples: [st, st]})}))('/ordinary', st, () => {}));
      assert.equal(closed, 1);
    });
  }
  test('release binding authenticates all needed sources and requires current runtime authority', () => {
    assert.throws(() => bindDirectoryReader(), /release source binding/);
    assert.throws(() => bindDirectoryReader({purpose: 'FRESH_ENTRY_RELEASE_SOURCE', files: []}), /absent from release source/);
    for (const index of [0, 1, 2]) {
      const altered = binding(); altered.files[index].sha256 = '0'.repeat(64);
      assert.throws(() => bindDirectoryReader(altered), /source changed/);
    }
    assert.throws(() => bindDirectoryReader(binding()), /current immutable directory runtime binding/);
  });
  for (const mutation of ['same inode', 'replacement']) {
    test(`authenticated snapshot survives helper ${mutation} change; next admission refuses`, t => {
      const root = fs.mkdtempSync(join(process.cwd(), '.v37-source-test-'));
      t.after(() => fs.rmSync(root, {recursive: true, force: true}));
      const helper = join(root, 'helper.rb'); fs.writeFileSync(helper, rawHelper);
      let reads = 0, directories = 0;
      const disk = mappedDisk(helper, {fstatSync(fd) { return fd === 42 ? st : fs.fstatSync(fd); },
        closeSync(fd) { if (fd !== 42) fs.closeSync(fd); },
        openSync(path, flags) {
          if (!(path instanceof URL)) { directories++; return 42; }
          if (path.href === helperURL.href) reads++;
          return fs.openSync(path.href === helperURL.href ? helper : path, flags);
        }});
      const manifest = binding(), runtime = {executable: {target: '/usr/bin/ruby'}, architecture: 'arm64', context: {loadPaths: ['/fixed/protected']}};
      const reader = bindDirectoryReader(manifest, {disk, verifyRuntime: () => runtime, run(executable, argv, opts) {
        assert.equal(executable, '/usr/bin/ruby'); assert(argv[3].endsWith(rawHelper.toString()));
        assert(!argv.includes(helper)); assert(!argv.some(s => s.endsWith('.py')));
        assert.equal(opts.env.PATH, undefined); assert.equal(opts.env.RUBYOPT, undefined);
        return {status: 0, signal: null, stdout: JSON.stringify({names: [], samples: [st, st]})};
      }});
      const inode = fs.statSync(helper).ino;
      if (mutation === 'replacement') fs.renameSync(helper, helper + '.old');
      fs.writeFileSync(helper, "raise 'attacker'\n");
      if (mutation === 'same inode') assert.equal(fs.statSync(helper).ino, inode);
      reader('/ordinary', st, () => {}); reader('/ordinary', st, () => {});
      assert.equal(reads, 1); assert.equal(directories, 2);
      assert.throws(() => bindDirectoryReader(manifest, {disk}), /source changed/);
      assert(!fs.readdirSync(root).some(n => /pyc|__pycache__/.test(n)));
    });
  }
  for (const [name, change] of [
    ['writable root', ({state}) => { state.flags = 'apfs, local'; }],
    ['unsealed root', ({state}) => { state.flags = 'apfs, read-only'; }],
    ['SIP disabled', ({state}) => { state.sip = false; }],
    ['authenticated root disabled', ({state}) => { state.authenticated = false; }],
    ['foreign mount', ({state, base}) => { state.mount = '/dev/foreign on ' + base + '/json (apfs, local)\n'; }],
    ['alias', ({disk}) => { disk.realpathSync = p => p === '/usr/bin/ruby' ? '/mutable/ruby' : p; }],
    ...['dev', 'uid', 'mode'].flatMap(field => ['/usr/bin/ruby', '/sbin/mount', '/System/Library/Frameworks'].map(path => [
      `${path} ${field}`, ({disk}) => { const original = disk.lstatSync; disk.lstatSync = p => {
        const value = original(p); if (p === path) value[field] = field === 'mode' ? value.mode | 0o020 : 99; return value;
      }; } ])),
    ['mutable native dependency', ({disk, native}) => { const original = disk.lstatSync; disk.lstatSync = p => {
      const value = original(p); if (p === native + '/fiddle.bundle') value.mode |= 0o002; return value;
    }; }],
    ['incompatible native ABI', ({options}) => { options.closure = () => ({architecture: 'x64', files: [], systemLibraries: []}); }],
    ['foreign native closure', ({options}) => { options.closure = () => ({architecture: 'arm64', files: [], systemLibraries: ['/mutable/lib.dylib']}); }],
    ['proof unavailable', ({options}) => { options.run = () => ({status: 1, signal: null, stdout: ''}); }],
  ]) {
    test(`immutable runtime refuses ${name} before any Ruby execution`, () => {
      const x = model(change); assert.throws(x.bind); assert(!x.state.runs.includes('/usr/bin/ruby'));
    });
  }
  test('discovered user/site/relative loaders refused; immutable closure cached without Ruby rediscovery', () => {
    for (const feature of ['/Users/attacker/json.rb', 'unexpected.rb']) {
      const x = model(({state}) => state.features.push(feature)); assert.throws(x.bind, /user\/site\/environment/);
    }
    const x = model(), first = x.bind(); assert.deepEqual(x.bind(), first);
    assert.equal(x.state.runs.filter(p => p === '/usr/bin/ruby').length, 1);
    const original = x.disk.lstatSync;
    x.disk.lstatSync = p => ({...original(p), uid: p.endsWith('/json.rb') ? 501 : 0});
    assert.throws(x.bind, /mutable system/);
  });
  test('Ruby independently refuses FD identity before fdopendir and closes on failure', () => {
    const runtime = systemDirectoryRuntime();
    const prelude = '$LOAD_PATH.replace(' + JSON.stringify(runtime.context.loadPaths) + ');DIRECTORY_ARCH=' + JSON.stringify(process.arch) + ';';
    const root = fs.mkdtempSync(join(process.cwd(), '.v37-ruby-failure-'));
    try {
      for (const field of ['dev', 'ino', 'mode', 'uid', 'gid']) {
        const fd = fs.openSync(root, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
        try {
          const expected = {...fs.fstatSync(fd)}; expected[field]++;
          const code = prelude + '\nbegin\n' + rawHelper + `\nrescue => e
raise unless e.message.include?('identity/device/ownership')
begin
  IO.for_fd(3).stat
rescue Errno::EBADF
  puts 'closed before enumeration'; exit 0
end
raise 'FD leaked'
end`;
          const result = spawnSync('/usr/bin/ruby', [...directoryRubyFlags, '-e', code], {env: directoryEnvironment,
            input: JSON.stringify(expected), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe', fd], timeout: 5000, maxBuffer: 65536});
          assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /closed before enumeration/);
        } finally { fs.closeSync(fd); }
      }
    } finally { fs.rmSync(root, {recursive: true, force: true}); }
  });
  test('Ruby guards Darwin64 records, errno, both caps and closedir ownership', () => {
    const runtime = systemDirectoryRuntime();
    const prelude = '$LOAD_PATH.replace(' + JSON.stringify(runtime.context.loadPaths) + ');DIRECTORY_ARCH=' + JSON.stringify(process.arch) + ';';
    const root = fs.mkdtempSync(join(process.cwd(), '.v37-dirent-test-'));
    try {
      for (const kind of ['valid', 'fdopendir', 'errno', 'short', 'long', 'namlen', 'terminator', 'nul', 'slash', 'count', 'output', 'closedir']) {
        const fd = fs.openSync(root, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
        try {
          const code = prelude + `
require 'fiddle'; require 'json'
kind = ${JSON.stringify(kind)}
record = Fiddle::Pointer.malloc(1048)
record[0,1048] = "\\0" * 1048
name = kind == 'output' ? 'a' * 1023 : (kind == 'valid' ? [0xe5,0x8e,0x9f].pack('C*') : 'a')
reclen = ((21 + name.bytesize + 1 + 3) / 4) * 4
reclen = 20 if kind == 'short'
reclen = 1052 if kind == 'long'
namlen = kind == 'namlen' ? 1024 : name.bytesize
record[16,4] = [reclen,namlen].pack('S<S<')
record[21,name.bytesize] = name
record[21,1] = "\\0" if kind == 'nul'
record[21,1] = '/' if kind == 'slash'
record[21+name.bytesize,1] = 'x' if kind == 'terminator'
errno = Fiddle::Pointer.malloc(4)
calls = 0; closes = 0
libc = Object.new
libc.define_singleton_method(:[]) { |name| name }
Fiddle::Handle.send(:remove_const, :DEFAULT)
Fiddle::Handle.const_set(:DEFAULT, libc)
Fiddle::Function.define_singleton_method(:new) do |symbol, args, result|
  lambda do |*values|
    case symbol
    when /^fdopendir/
      kind == 'fdopendir' ? Fiddle::Pointer.new(0) : Fiddle::Pointer.new(1)
    when /^readdir/
      calls += 1
      if kind == 'errno'
        errno[0,4] = [5].pack('i'); Fiddle::Pointer.new(0)
      elsif kind == 'count' && calls <= 2
        dot = Fiddle::Pointer.malloc(24)
        dot[0,24] = [0].pack('C') * 24
        dot[16,4] = [24,calls].pack('S<S<')
        dot[21,calls] = '.' * calls
        dot
      elsif calls == 1 || ['count','output'].include?(kind)
        record
      else
        Fiddle::Pointer.new(0)
      end
    when 'closedir'
      closes += 1; IO.for_fd(3).close
      kind == 'closedir' ? -1 : 0
    when '__error' then errno
    else raise 'unexpected libc call'
    end
  end
end
begin
  eval(${JSON.stringify(rawHelper.toString())}, TOPLEVEL_BINDING)
  raise 'accepted malformed record' unless kind == 'valid'
rescue => error
  raise if kind == 'valid' || error.message == 'accepted malformed record'
  expected = {'fdopendir'=>'fdopendir failed','errno'=>'readdir failed','count'=>'count bound',
    'output'=>'output bound','closedir'=>'closedir failed'}[kind]
  raise error if expected && !error.message.include?(expected)
ensure
  raise 'double close or ownership leak' unless closes == (kind == 'fdopendir' ? 0 : 1)
  begin
    IO.for_fd(3).stat
    raise 'FD leaked'
  rescue Errno::EBADF
  end
end
`;
          const result = spawnSync('/usr/bin/ruby', [...directoryRubyFlags, '-e', code], {env: directoryEnvironment,
            input: JSON.stringify(fs.fstatSync(fd)), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe', fd],
            timeout: 5000, maxBuffer: 65536});
          assert.equal(result.status, 0, kind + ': ' + result.stderr);
          if (kind === 'valid') assert.deepEqual(JSON.parse(result.stdout).names, [Buffer.from('原').toString('base64')]);
        } finally { fs.closeSync(fd); }
      }
    } finally { fs.rmSync(root, {recursive: true, force: true}); }
  });
}
