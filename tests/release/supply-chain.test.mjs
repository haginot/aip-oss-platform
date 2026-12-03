import test from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {scanSecrets,validateRuntimePackage,collectAudits} from '../../scripts/release/supply-chain.mjs';
test('secret scanner rejects actual key-shaped content and undistributed env file',()=>{const d=mkdtempSync(join(tmpdir(),'aip-secret-negative-'));try{writeFileSync(join(d,'key.txt'),'AK'+'IA'+'A'.repeat(16));writeFileSync(join(d,'.env'),'synthetic=1');assert.deepEqual(scanSecrets(d).map(f=>f.rule).sort(),['aws-key','environment-file']);}finally{rmSync(d,{recursive:true,force:true});}});

test('runtime redistribution policy rejects unknown/prohibited license',()=>{const good={integrity:'sha512-synthetic',resolved:'https://registry.npmjs.org/pkg',license:'MIT'};validateRuntimePackage('fixture',good);for(const license of [undefined,'Proprietary'])assert.throws(()=>validateRuntimePackage('fixture',{...good,license}),/unresolved\/prohibited/);});

const clean = {
 auditReportVersion: 2, vulnerabilities: {},
 metadata: {vulnerabilities: {info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0},
  dependencies: {prod: 1, dev: 0, optional: 0, peer: 0, peerOptional: 0, total: 1}}
};
const emit = data => `console.log(${JSON.stringify(JSON.stringify(data))});`;

function fixture(t, all, runtime) {
 const out = mkdtempSync(join(tmpdir(), 'release-audit-'));
 const path = process.env.PATH;
 t.after(() => { process.env.PATH = path; rmSync(out, {recursive: true, force: true}); });
 process.env.PATH = out;
 if (all !== null) writeFileSync(join(out, 'npm'), `#!${process.execPath}\nif (process.argv.includes('--omit=dev')) {${runtime}} else {${all}}\n`, {mode: 0o700});
 return {run: () => collectAudits(out), record: scope => JSON.parse(readFileSync(join(out, `audit-${scope}.json`)))};
}

test('both successful processes retain independent reports', t => {
 const audit = fixture(t, emit(clean), emit(clean));
 audit.run();
 for (const scope of ['all', 'runtime']) {
  const record = audit.record(scope);
  assert.deepEqual(record.argv, ['npm', 'audit', '--json', ...(scope === 'runtime' ? ['--omit=dev'] : [])]);
  assert.equal(record.exitCode, 0);
  assert.equal(record.failure, null);
  assert.deepEqual(record.metadata, clean.metadata);
  assert.equal(record.stdout.bytes, Buffer.byteLength(JSON.stringify(clean)) + 1);
 }
});

for (const severity of ['high', 'critical']) test(`rejects ${severity} findings and retains both reports`, t => {
 const report = structuredClone(clean);
 report.vulnerabilities.pg = {severity};
 Object.assign(report.metadata.vulnerabilities, {[severity]: 1, total: 1});
 const audit = fixture(t, emit(report) + 'process.exitCode = 1;', emit(report));
 assert.throws(audit.run, /all: vulnerability threshold exceeded; runtime: vulnerability threshold exceeded/);
 assert.equal(audit.record('all').exitCode, 1);
 assert.equal(audit.record('runtime').exitCode, 0);
 assert.deepEqual(audit.record('runtime').vulnerabilities, report.vulnerabilities);
});

for (const [name, command, message] of [
 ['registry error', emit({...clean, error: {code: 'E503'}}), /registry error/],
 ['malformed JSON', `console.log('invalid JSON confidential-marker');`, /did not return JSON/],
 ['missing stdout', '', /did not return JSON/],
 ['missing counts', emit({...clean, metadata: {}}), /missing audit counts/],
 ['contradictory counts', emit({...clean, vulnerabilities: {example: {severity: 'high'}}}), /inconsistent/],
 ['unsuccessful exit with clean report', emit(clean) + 'process.exitCode=7;', /audit command failed/],
 ['signal', `process.kill(process.pid, 'SIGTERM');`, /audit process failed/],
 ['timeout', 'setInterval(() => {}, 60000);', /audit process failed/]
]) test(`fails closed on ${name}`, t => {
 const diagnostic = `process.stderr.write('npm error E503 https://user:confidential-marker@example.com/ ' + 'x'.repeat(5000));`;
 const audit = fixture(t, emit(clean), diagnostic + command);
 assert.throws(audit.run, message);
 const record = audit.record('runtime');
 assert.doesNotMatch(JSON.stringify(record), /confidential-marker/);
 assert.match(record.stderr.sample, /npm error E503/);
 assert.equal(record.stderr.truncated, true);
 assert.ok(record.stderr.bytes > 5000 && record.stderr.sample.length <= 4096);
 assert.equal(audit.record('all').failure, null);
 if (name === 'timeout') assert.equal(record.processError, 'ETIMEDOUT');
 if (name === 'signal') assert.equal(record.signal, 'SIGTERM');
 if (name.startsWith('unsuccessful')) assert.equal(record.exitCode, 7);
});

test('missing npm records the OS error for each attempt', t => {
 const audit = fixture(t, null, null);
 assert.throws(audit.run, /audit process failed/);
 for (const scope of ['all', 'runtime']) {
  assert.equal(audit.record(scope).processError, 'ENOENT');
  assert.equal(audit.record(scope).exitCode, null);
 }
});
