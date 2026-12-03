// OS/root administration and the Apple shared cache are the existing host boundary.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {dirname, normalize} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {executableIdentity} from './bootstrap-executables.mjs';
import {dynamicLibraryClosure} from './executable-closure.mjs';

const framework = '/System/Library/Frameworks/Ruby.framework/Versions/2.6';
const library = framework + '/usr/lib/ruby/2.6.0';
export const directoryEnvironment = Object.freeze({LC_ALL: 'C', LANG: 'C'});
export const directoryRubyFlags = Object.freeze(['--disable-gems', '--disable-rubyopt']);
const digest = raw => createHash('sha256').update(raw).digest('hex');

// Module-only injection for refusal tests; production has no selectable paths.
export function createSystemDirectoryRuntime({disk = fs, run = spawnSync, platform = process.platform,
  arch = process.arch, identity = executableIdentity, closure = dynamicLibraryClosure} = {}) {
  let cached;
  return function bind() {
    assert.equal(platform, 'darwin', 'system directory runtime requires Darwin');
    assert(['arm64', 'x64'].includes(arch), 'unsupported directory ABI');
    const root = disk.lstatSync('/');
    function protectedPath(path, type) {
      assert(path.startsWith('/') && normalize(path) === path, 'noncanonical system path');
      assert.equal(disk.realpathSync(path), path, 'system runtime alias');
      for (let at = path; ; at = dirname(at)) {
        const st = disk.lstatSync(at);
        assert(!st.isSymbolicLink() && st.dev === root.dev && st.uid === 0 && !(st.mode & 0o022), 'mutable system runtime/closure');
        assert(at === path ? (type === 'directory' ? st.isDirectory() : st.isFile()) : st.isDirectory(), 'system runtime type');
        if (at === '/') break;
      }
      if (type !== 'directory') assert(disk.statSync(path).size <= 32 * 1024 ** 2, 'system closure file bound');
      return path;
    }
    // Bootstrap authority for these tools is the declared OS boundary. No PATH.
    const tools = ['/sbin/mount', '/usr/bin/csrutil'];
    for (const path of tools) protectedPath(path, 'file');
    function command(path, args) {
      const result = run(path, args, {env: directoryEnvironment, encoding: 'utf8', input: '',
        timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024});
      assert.ifError(result.error);
      assert(result.status === 0 && result.signal === null, 'system runtime proof unavailable');
      return result.stdout;
    }
    const mounts = command(tools[0], []).trim().split('\n');
    assert(mounts.length <= 1024, 'mount proof bound');
    const entries = mounts.map(line => {
      const match = line.match(/^.+ on (\/.*) \(([^)]+)\)$/);
      assert(match, 'unrecognized mount proof');
      return {path: match[1], flags: match[2].split(', ')};
    });
    const roots = entries.filter(e => e.path === '/');
    assert(roots.length === 1 && ['apfs', 'sealed', 'read-only'].every(f => roots[0].flags.includes(f)), 'sealed read-only root required');
    for (const entry of entries) if (entry.path !== '/') {
      assert(!['/usr/bin', '/sbin', '/usr/lib', '/System/Library'].some(p =>
        p === entry.path || p.startsWith(entry.path + '/') || entry.path.startsWith(p + '/')), 'foreign system runtime mount');
    }
    assert(/^System Integrity Protection status: enabled\.\s*$/.test(command(tools[1], ['status'])), 'SIP enabled proof required');
    assert(/^Authenticated Root status: enabled\.?\s*$/.test(command(tools[1], ['authenticated-root', 'status'])), 'authenticated root proof required');
    protectedPath('/usr/bin/ruby', 'file');
    protectedPath(library, 'directory');
    const candidates = disk.readdirSync(library);
    assert(candidates.length <= 1024, 'system load path bound');
    const native = candidates.filter(n => /^universal-darwin\d+$/.test(n));
    assert.equal(native.length, 1, 'fixed native Ruby load path required');
    const loadPaths = [library, library + '/' + native[0]];
    loadPaths.forEach(p => protectedPath(p, 'directory'));
    // All possible requires are in immutable directories with no child mounts,
    // established BEFORE Ruby discovery. No full standard-library inventory.
    const initial = [loadPaths[1] + '/fiddle.bundle',
      loadPaths[1] + '/json/ext/parser.bundle', loadPaths[1] + '/json/ext/generator.bundle'];
    initial.forEach(p => protectedPath(p, 'file'));
    const context = {rootDevice: root.dev, loadPaths};
    if (cached) {
      assert.deepEqual(context, cached.context, 'system runtime context changed');
      for (const file of cached.files) protectedPath(file.path, 'file');
      checkClosure(cached.nativeClosure); checkClosure(cached.loadedClosure);
      return structuredClone(cached);
    }
    const executable = identity('/usr/bin/ruby');
    const nativeClosure = closure(['/usr/bin/ruby', ...initial, ...tools]);
    checkClosure(nativeClosure);
    const discovery = '$LOAD_PATH.replace(' + JSON.stringify(loadPaths) + ');' + `require 'fiddle'; require 'json';
puts JSON.generate({version:RUBY_VERSION,platform:RUBY_PLATFORM,pointer:Fiddle::SIZEOF_VOIDP,
  long:Fiddle::SIZEOF_LONG,features:$LOADED_FEATURES,paths:$LOAD_PATH})`;
    const discovered = JSON.parse(command('/usr/bin/ruby', [...directoryRubyFlags, '-e', discovery]));
    assert.equal(discovered.version, '2.6.10', 'unreviewed system Ruby');
    assert.equal(discovered.pointer, 8, 'Darwin64 pointer ABI');
    assert.equal(discovered.long, 8, 'Darwin64 long ABI');
    assert(arch === 'arm64' ? /(?:arm64|universal).*darwin/.test(discovered.platform) : /(?:x86_64|universal).*darwin/.test(discovered.platform), 'Ruby architecture differs');
    assert.deepEqual(discovered.paths, loadPaths, 'Ruby loader escaped fixed paths');
    assert(Array.isArray(discovered.features) && discovered.features.length <= 128, 'loaded closure bound');
    const builtins = ['enumerator.so', 'thread.rb', 'rational.so', 'complex.so'];
    const files = [], natives = [];
    for (const path of discovered.features) {
      if (builtins.includes(path)) continue;
      assert(loadPaths.some(p => path.startsWith(p + '/')), 'Ruby user/site/environment feature refused');
      protectedPath(path, 'file');
      const raw = disk.readFileSync(path);
      files.push({path, bytes: raw.length, sha256: digest(raw)});
      if (path.endsWith('.bundle')) natives.push(path);
      else assert(path.endsWith('.rb'), 'unknown Ruby feature type');
    }
    for (const required of ['fiddle.rb', 'json.rb']) assert(files.some(f => f.path === library + '/' + required), 'required Ruby source missing');
    for (const path of initial) assert(natives.includes(path), 'required Ruby native feature missing');
    const loadedClosure = closure(natives); checkClosure(loadedClosure);
    cached = {schemaVersion: 1, purpose: 'IMMUTABLE_SYSTEM_DIRECTORY_RUNTIME', platform, architecture: arch,
      context, executable, version: discovered.version, rubyPlatform: discovered.platform,
      abi: 'Darwin64-dirent-ino64-le-8-8-2-2-1-name1024', flags: [...directoryRubyFlags],
      environment: {...directoryEnvironment}, builtins: discovered.features.filter(p => builtins.includes(p)).sort(),
      files: files.sort((a, b) => a.path.localeCompare(b.path, 'en')), nativeClosure, loadedClosure,
      proofTools: tools.map(identity), protection: 'same root device; APFS sealed read-only; SIP and authenticated root enabled',
      hostBoundary: 'OS/root administrator and Apple system shared-cache libraries'};
    return structuredClone(cached);

    function checkClosure(value) {
      assert.equal(value.architecture, arch, 'native closure architecture differs');
      for (const file of value.files) protectedPath(file.path, 'file');
      for (const path of value.systemLibraries) {
        assert(path.startsWith('/usr/lib/') || path.startsWith('/System/Library/'), 'foreign shared-cache dependency');
        if (disk.existsSync(path)) protectedPath(disk.realpathSync(path), 'file');
      }
    }
  };
}
export const systemDirectoryRuntime = createSystemDirectoryRuntime();
export function verifySystemDirectoryRuntime(expected) {
  assert.equal(expected?.purpose, 'IMMUTABLE_SYSTEM_DIRECTORY_RUNTIME', 'current immutable directory runtime binding required');
  assert.deepEqual(systemDirectoryRuntime(), expected, 'system directory runtime changed');
  return expected;
}
