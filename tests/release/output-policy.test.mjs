import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read = path => JSON.parse(readFileSync(path, 'utf8'));

// V322 regression: the adapter-replacement suite rewrote the protected historical
// adapter-trace.json, so a fresh baseline saw its materialized inputs change.
test('verification outputs are declared and never overwrite protected originals', () => {
  const plan = read('verification/plan.json');
  const declared = new Set(read('config/fresh-output-paths.json').paths);
  const protectedPaths = read('work/enterprise/plan.json').protectedFiles.map(entry => entry.path);
  const outputs = plan.suites.flatMap(suite => suite.outputs.map(path => ({suite: suite.id, path})));

  assert.ok(protectedPaths.includes('evidence/generated/release/adapter-trace.json'));
  for (const {suite, path} of outputs) {
    assert.ok(!protectedPaths.includes(path), `${suite} writes protected original ${path}`);
    assert.ok(declared.has(path), `${suite} output ${path} is not declared in config/fresh-output-paths.json`);
  }
  const adapter = plan.suites.find(suite => suite.id === 'adapter-replacement');
  assert.ok(adapter.outputs.includes('evidence/generated/release/adapter-trace-current.json'));
});

test('adapter release test writes its fresh trace to the declared output', () => {
  const source = readFileSync('tests/release/adapter.test.mjs', 'utf8');
  assert.match(source, /join\(output,'adapter-trace-current\.json'\)/);
  assert.doesNotMatch(source, /join\(output,'adapter-trace\.json'\)/);
});
