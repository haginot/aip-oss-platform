import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {dirname, resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {verifySystemDirectoryRuntime, directoryEnvironment, directoryRubyFlags} from '../../scripts/enterprise/system-directory-runtime.mjs';

export const coordinationSources = Object.freeze(['tests/native-controls/fixture-coordination.mjs',
  'tests/native-controls/fixture-coordination.rb', 'scripts/enterprise/system-directory-runtime.mjs']);
const fields = ['dev', 'ino', 'mode', 'uid', 'gid'];
const identity = st => fields.map(key => st[key]);
const sha = raw => createHash('sha256').update(raw).digest('hex');

export function coordinationAuthority(manifest, readSource) {
  assert.equal(manifest?.purpose, 'FRESH_ENTRY_RELEASE_SOURCE', 'coordination release binding required');
  const files = coordinationSources.map(path => {
    assert.equal(manifest.files.filter(e => e.path === path).length, 1, 'ambiguous coordination source');
    const entry = manifest.files.find(e => e.path === path);
    assert(entry && Number.isSafeInteger(entry.bytes) && entry.bytes > 0 && entry.bytes <= 65536, 'coordination source binding absent');
    const raw = readSource(path);
    assert.equal(raw.length, entry.bytes, 'coordination source changed');
    assert.equal(sha(raw), entry.sha256, 'coordination source changed');
    return {...entry};
  });
  assert.equal(manifest.directoryRuntime?.purpose, 'IMMUTABLE_SYSTEM_DIRECTORY_RUNTIME');
  return {purpose: 'SOURCE_BOUND_FIXTURE_COORDINATION', runtime: structuredClone(manifest.directoryRuntime), files};
}

export function bindFixtureCoordination(authority) {
  assert.equal(authority?.purpose, 'SOURCE_BOUND_FIXTURE_COORDINATION', 'coordination authority required');
  const manifest = {purpose: 'FRESH_ENTRY_RELEASE_SOURCE', files: authority.files, directoryRuntime: authority.runtime};
  const sources = new Map();
  coordinationAuthority(manifest, path => {
    const fd = fs.openSync(new URL('../../' + path, import.meta.url), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const st = fs.fstatSync(fd);
      assert(st.isFile() && st.size > 0 && st.size <= 65536, 'coordination source bound');
      const raw = Buffer.alloc(st.size + 1), length = fs.readSync(fd, raw, 0, raw.length, 0);
      assert.equal(length, st.size, 'coordination source changed');
      sources.set(path, raw.subarray(0, length));
      return sources.get(path);
    } finally { fs.closeSync(fd); }
  });
  const runtime = verifySystemDirectoryRuntime(authority.runtime);
  const source = sources.get('tests/native-controls/fixture-coordination.rb').toString('utf8');
  return createFixtureCoordination({executable: runtime.executable.target,
    source: '$LOAD_PATH.replace(' + JSON.stringify(runtime.context.loadPaths) + ');' + source});
}

// Module-only primitive injection, never accepted by the public census or the
// generated adapter. Leases are closure capabilities, not JSON/PID assertions.
export function createFixtureCoordination({executable, source}, run = spawnSync) {
  return function open(root) {
    assert.equal(resolve(root), root, 'canonical reservation required');
    assert.equal(fs.realpathSync(root), root, 'reservation alias');
    const fd = fs.openSync(root, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    const expected = identity(fs.fstatSync(fd));
    let closed = false, mode = null;
    function check() {
      assert(!closed, 'closed lease');
      const st = fs.fstatSync(fd);
      assert(st.isDirectory() && st.dev === fs.statSync(dirname(root)).dev, 'foreign reservation device');
      assert.equal(fs.realpathSync(root), root, 'reservation alias');
      assert.deepEqual(identity(st), expected, 'lease identity changed');
      assert.deepEqual(identity(fs.lstatSync(root)), expected, 'reservation inode replaced');
    }
    function command(action, argv = null, input = null, timeout = 5000) {
      check();
      const request = JSON.stringify({action, identity: expected, path: root, argv, input, timeout});
      assert(Buffer.byteLength(request) <= 4 * 1024 ** 2, 'coordination request bound');
      const result = run(executable, [...directoryRubyFlags, '-e', source], {
        input: request, encoding: 'utf8', env: directoryEnvironment, detached: true,
        // Internal command deadline and group cleanup precede the transport cap.
        timeout: timeout + 5000, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 ** 2,
        stdio: ['pipe', 'pipe', 'pipe', fd],
      });
      assert.ifError(result.error);
      assert.equal(result.signal, null, 'coordination helper signal');
      assert.equal(result.status, 0, 'coordination helper refused: ' + result.stderr);
      const value = JSON.parse(result.stdout);
      assert.equal(value.action, action, 'coordination protocol');
      assert.deepEqual(value.identity, expected, 'forged coordination lease');
      check();
      return value;
    }
    try { check(); } catch (error) { fs.closeSync(fd); throw error; }
    return Object.freeze({
      shared() { assert.equal(mode, null, 'recursive lease'); command('shared'); mode = 'shared'; },
      exclusive() { assert.equal(mode, null, 'recursive lease'); command('exclusive'); mode = 'exclusive'; },
      unlock() { assert(mode, 'unheld lease'); command('unlock'); mode = null; },
      checkExclusive() { check(); assert.equal(mode, 'exclusive', 'exclusive fixture lease required'); },
      execute(file, args, settings) {
        check(); assert.equal(mode, 'exclusive', 'exclusive mutation lease required');
        const value = command('execute', [file, ...args], settings.input ?? '', settings.timeout);
        assert.equal(value.signal, null, 'fixture command signal');
        const stdout = Buffer.from(value.stdout, 'base64').toString('utf8');
        const stderr = Buffer.from(value.stderr, 'base64').toString('utf8');
        if (value.exit !== 0) throw Object.assign(Error('fixture command failed'), {status: value.exit, stderr, stdout});
        return stdout;
      },
      close() { if (!closed) { closed = true; mode = null; fs.closeSync(fd); } },
    });
  };
}

export function coordinatedVolume(original, fixture, reservation, authority) {
  // Authenticate even if a caller provides a lifecycle-unit-test host.
  const open = bindFixtureCoordination(authority);
  return createCoordinatedVolume(original, fixture, reservation, open);
}

// Module-only lifecycle test seam; the generated adapter always authenticates.
export function createCoordinatedVolume(original, fixture, reservation, open) {
  const system = {fs, fixture, platform: process.platform};
  const invoke = async (name, run, host = system) => {
    const lease = open(reservation);
    let running = false;
    const disk = new Proxy(host.fs, {get(target, key) {
      if (['mkdirSync', 'rmSync', 'rmdirSync', 'writeFileSync'].includes(key)) return (...args) => {
        lease.checkExclusive(); return target[key](...args);
      };
      return target[key];
    }});
    const bound = {...host, fs: disk,
      fixture: name => { lease.checkExclusive(); return host.fixture(name); },
      execFileSync: (...args) => {
        lease.checkExclusive();
        return host === system ? lease.execute(...args) : host.execFileSync(...args);
      }};
    try {
      lease.exclusive();
      return await original[name](async context => {
        assert(!running, 'recursive fixture callback'); running = true;
        lease.unlock();
        try { return await run(context); }
        finally { running = false; lease.exclusive(); }
      }, bound);
    } finally { lease.close(); }
  };
  return Object.freeze({withVolume: (run, host) => invoke('withVolume', run, host),
    withBoundedVolume: (run, host) => invoke('withBoundedVolume', run, host)});
}
