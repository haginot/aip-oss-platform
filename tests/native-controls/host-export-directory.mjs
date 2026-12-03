import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {verifySystemDirectoryRuntime, directoryRubyFlags, directoryEnvironment} from '../../scripts/enterprise/system-directory-runtime.mjs';

const fields = ['dev', 'ino', 'mode', 'uid', 'gid'];
export class DirectoryDeviceChange extends Error {
  constructor(sample) { super('directory device changed before enumeration'); this.sample = sample; }
}

// Module-only dependency injection for adversarial tests, never a CLI hook.
export function createDirectoryReader(binding, disk = fs, run = spawnSync) {
  // Copy primitives now; neither source buffers nor runtime objects are consulted
  // again during enumeration. The production caller authenticates these once/count.
  const executable = binding.executable, source = String(binding.source);
  return (path, expected, observe) => {
    let fd;
    try {
      fd = disk.openSync(path, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
      const before = disk.fstatSync(fd);
      assert(before.isDirectory(), 'directory handle type changed');
      if (before.dev !== expected.dev) throw new DirectoryDeviceChange(before);
      for (const key of fields) assert.equal(before[key], expected[key], 'directory handle ownership race');
      observe(before);
      const result = run(executable, [...directoryRubyFlags, '-e', source], {
        input: JSON.stringify(Object.fromEntries(fields.map(k => [k, before[k]]))),
        encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 3 * 1024 ** 2,
        stdio: ['pipe', 'pipe', 'pipe', fd], env: directoryEnvironment,
      });
      assert.ifError(result.error);
      assert.equal(result.signal, null, 'directory helper signal');
      assert.equal(result.status, 0, 'directory helper rejected inherited handle');
      const value = JSON.parse(result.stdout);
      assert(Array.isArray(value.names) && value.names.length <= 65536 && value.samples?.length === 2, 'directory helper protocol');
      for (const sample of value.samples) {
        for (const key of fields) assert.equal(sample[key], before[key], 'directory helper identity race');
        observe({...before, ...sample});
      }
      const names = value.names.map(encoded => {
        assert(typeof encoded === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(encoded), 'directory name encoding');
        const raw = Buffer.from(encoded, 'base64'), name = raw.toString('utf8');
        assert.equal(raw.toString('base64'), encoded, 'directory name encoding');
        assert(Buffer.from(name).equals(raw), 'unrepresentable directory name');
        assert(name && name !== '.' && name !== '..' && !name.includes('/') && !name.includes('\0'), 'unsafe directory name');
        return name;
      });
      assert.equal(new Set(names).size, names.length, 'duplicate directory name');
      const after = disk.fstatSync(fd);
      for (const key of fields) assert.equal(after[key], before[key], 'directory handle ownership race');
      observe(after);
      return names.sort();
    } finally { if (fd !== undefined) disk.closeSync(fd); }
  };
}

// Once per count, under the caller's release-source/executable supervision.
export function bindDirectoryReader(manifest, {disk = fs, verifyRuntime = verifySystemDirectoryRuntime, run = spawnSync} = {}) {
  assert.equal(manifest?.purpose, 'FRESH_ENTRY_RELEASE_SOURCE', 'release source binding required');
  let source;
  for (const path of ['tests/native-controls/host-export-directory.rb', 'tests/native-controls/host-export-directory.mjs',
    'scripts/enterprise/system-directory-runtime.mjs']) {
    const entry = manifest.files.find(e => e.path === path);
    assert(entry, 'directory helper absent from release source');
    assert(Number.isSafeInteger(entry.bytes) && entry.bytes > 0 && entry.bytes <= 65536, 'directory helper source bound');
    const url = new URL('../../' + path, import.meta.url);
    const fd = disk.openSync(url, 'r');
    let raw;
    try {
      assert.equal(disk.fstatSync(fd).size, entry.bytes, 'directory helper source changed');
      raw = Buffer.alloc(entry.bytes + 1);
      const length = disk.readSync(fd, raw, 0, raw.length, 0);
      assert.equal(length, entry.bytes, 'directory helper source changed');
      raw = raw.subarray(0, length);
    } finally { disk.closeSync(fd); }
    assert.equal(raw.length, entry.bytes, 'directory helper source changed');
    assert.equal(createHash('sha256').update(raw).digest('hex'), entry.sha256, 'directory helper source changed');
    if (path.endsWith('.rb')) {
      source = raw.toString('utf8');
      assert(Buffer.from(source).equals(raw), 'directory source encoding');
    }
  }
  const runtime = verifyRuntime(manifest.directoryRuntime);
  const prelude = '$LOAD_PATH.replace(' + JSON.stringify(runtime.context.loadPaths) + ');' +
    'DIRECTORY_ARCH=' + JSON.stringify(runtime.architecture) + ';';
  return createDirectoryReader({executable: runtime.executable.target, source: prelude + source}, disk, run);
}
