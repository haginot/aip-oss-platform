import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';
import { root, manifest, prepare, verifyUpstream, hashFile, originalUpstream } from '../../scripts/native-controls/patch.mjs';
import { verifyCopy, boundedSpawn } from '../../scripts/native-controls/run-bounded.mjs';
import { fixture, put, runtime, verifyRuntime } from './helpers.mjs';

test('hash-pinned recipe rejects wrong versions, changed upstream, existing targets and changed runtimes', () => {
  const expected = verifyRuntime();
  const upstream = originalUpstream();
  const base = fixture('patch'), source = join(base, 'source');
  // The positive case is the one full owned copy created by verifyRuntime.
  // Invalid-source cases only need the complete pinned preflight input set:
  // they must reject before prepare can copy any bytes to a destination.
  for (const name of ['package.json', ...Object.keys(manifest.files)]) {
    put(join(source, name), fs.readFileSync(join(upstream, name), 'utf8'));
  }
  const copy = runtime;
  const receipt = JSON.parse(fs.readFileSync(join(copy, 'native-controls-receipt.json')));
  assert.deepEqual(verifyCopy(copy), expected);
  assert.equal(receipt.runtime['dist/infra/task/process.js'], manifest.files['dist/infra/task/process.js']);
  assert.notEqual(receipt.runtime['dist/infra/task/project-execution-lock.js'], manifest.files['dist/infra/task/project-execution-lock.js']);
  assert.throws(() => prepare(upstream, copy), /already exists/);
  const packagePath = join(source, 'package.json'), original = fs.readFileSync(packagePath, 'utf8');
  put(packagePath, JSON.stringify({ version: '0.71.1' }));
  assert.throws(() => prepare(source, join(base, 'wrong-version')), /Unsupported TAKT version/);
  assert(!fs.existsSync(join(base, 'wrong-version')));
  put(packagePath, original);
  const worker = 'dist/features/web-ui/central-worker.js';
  fs.appendFileSync(join(source, worker), '\n// unexpected change');
  assert.throws(() => prepare(source, join(base, 'wrong-hash')), /Upstream hash mismatch/);
  assert(!fs.existsSync(join(base, 'wrong-hash')));
  const unpinned = 'dist/core/workflow/session-key.js';
  fs.appendFileSync(join(copy, unpinned), '\n// changed outside narrow pins');
  assert.throws(() => verifyCopy(copy), /Full executing runtime mismatch/);
  fs.copyFileSync(join(upstream, unpinned), join(copy, unpinned));
  fs.appendFileSync(join(copy, worker), '\n// unexpected change');
  assert.throws(() => verifyCopy(copy), /Runtime hash mismatch/);
  fs.rmSync(base, {recursive:true});
  for (const [name, hash] of Object.entries(manifest.files)) assert.equal(hashFile(join(upstream, name)), hash);
});

test('bounded launcher refuses ordinary directories before executing anything', { skip: process.platform !== 'darwin' }, () => {
  const base = fixture('not-a-mount');
  assert.throws(() => boundedSpawn({ volume: base, cwd: base, args: ['-e', 'process.exit(99)'] }), /mounted volume/);
  assert(!fs.existsSync(join(base, 'logs')));
});
