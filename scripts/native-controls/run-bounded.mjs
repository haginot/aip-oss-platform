// macOS launch boundary. The filesystem enforces capacity; no du polling.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { manifest, hashFile, patchSources, sha256, verifyUpstream, originalUpstream } from './patch.mjs';
import {runtimeTree} from './runtime-tree.mjs';
import { fileLimitCommand } from './file-limit.mjs';
import {inspectHardDomain} from './hard-quota.mjs';
import {quotaHeadPath,verifyQuotaCapacity,readQuotaHeadAt} from './quota-head.mjs';
import {readSourceStorage} from './source-storage.mjs';

// /bin/ps is the sealed-system, setuid Apple process inspector used by TAKT's
// unchanged identity module. Seatbelt otherwise refuses this exec. Exempt only
// this read-only executable; shells, Node, workers and gates retain the policy.
// This uses the process-exec/no-sandbox form in Apple's shipped system profiles.
export const boundedPolicy = `(version 1)
(allow default)
(deny file-write*)
(allow file-write* (literal "/dev/null") (subpath (param "ROOT")))
(allow process-exec (literal "/bin/ps") (with no-sandbox))`;

export function verifyCopy(runtime) {
  const source = originalUpstream();
  const receipt = JSON.parse(fs.readFileSync(join(runtime, 'native-controls-receipt.json')));
  assert.equal(receipt.version, manifest.version);
  assert.deepEqual(receipt.source, manifest.files);
  const originals = Object.fromEntries(['dist/features/web-ui/central-worker.js', 'dist/core/workflow/quality-gates/commandGateRunner.js', 'dist/infra/task/project-execution-lock.js']
    .map(name => [name, fs.readFileSync(join(source, name), 'utf8')]));
  const expected = { ...manifest.files, ...Object.fromEntries(Object.entries(patchSources(originals)).map(([k, v]) => [k, sha256(v)])) };
  assert.deepEqual(receipt.runtime, expected, 'Runtime receipt does not match this repair');
  for (const [name, hash] of Object.entries(expected)) assert.equal(hashFile(join(runtime, name)), hash, `Runtime hash mismatch: ${name}`);
  const complete = new Map(runtimeTree(source).entries.map(e => [e.path, e]));
  for (const [path, content] of Object.entries(patchSources(originals)))
    complete.set(path, {path, type: 'file', sha256: sha256(content), bytes: Buffer.byteLength(content)});
  const actual = runtimeTree(runtime).entries.filter(e => e.path !== 'native-controls-receipt.json');
  const order = (a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  assert.deepEqual(actual.sort(order), [...complete.values()].sort(order), 'Full executing runtime mismatch');
  return expected;
}

export function boundedSpawn({ volume, writeRoot = volume, cwd, args, environment = {} }) {
  assert.equal(process.platform, 'darwin', 'Hard confinement currently requires macOS');
  volume = fs.realpathSync(volume);
  writeRoot = fs.realpathSync(writeRoot);
  cwd = fs.realpathSync(cwd);
  assert(writeRoot === volume || writeRoot.startsWith(volume + '/'), 'Writable root must be on bounded volume');
  assert.equal(fs.statSync(writeRoot).dev, fs.statSync(volume).dev, 'Writable root must share bounded device');
  assert(cwd === writeRoot || cwd.startsWith(writeRoot + '/'), 'Execution directory must be inside writable root');
  const planPath=join(cwd,'work/enterprise/plan.json');
  const fresh=fs.existsSync(planPath)&&JSON.parse(fs.readFileSync(planPath)).entryMode==='fresh-project';
  let quotaProfile;
  let quotaExternal;
  if(fresh){
    const path=join(writeRoot,'global/enterprise-quotas',sha256(cwd),'profile.json');
    const st=fs.lstatSync(path);assert(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size<=64*1024&&st.uid===process.getuid()&&(st.mode&0o077)===0,'owner quota profile required');
    const profileRaw=fs.readFileSync(path);quotaProfile=JSON.parse(profileRaw);assert.equal(quotaProfile.project,cwd,'quota launch project');
    assert.equal(quotaProfile.schemaVersion,2,'external quota authority required');verifyQuotaCapacity(quotaProfile.capacity);
    quotaExternal=quotaHeadPath(cwd,quotaProfile.capacity);
    readQuotaHeadAt(quotaExternal,{purpose:'EXTERNAL_QUOTA_GENESIS',project:cwd,profileSha256:sha256(profileRaw),capacity:quotaProfile.capacity});
    assert.equal(quotaProfile.sourceSha256,sha256(readSourceStorage(join(cwd,'evidence/fresh-release/source.json'))),'quota launch source');
    assert.deepEqual(Object.keys(quotaProfile.domains).sort(),['diagnostic','metadata','output','provider','scratch','source']);
    const observed=Object.entries(quotaProfile.domains).map(([role,d])=>{
      assert(d.path.startsWith(writeRoot+'/'),'quota mount outside reserved write domain');
      return {role,...inspectHardDomain(d)};
    });
    assert.equal(new Set(observed.map(d=>d.device)).size,6,'independent class mounts required');
    assert.equal(fs.statSync(cwd).dev,quotaProfile.domains.source.device,'project outside source quota');
    assert.equal(fs.statSync(join(cwd,'evidence/enterprise')).dev,quotaProfile.domains.output.device,'product output outside quota');
  }else assert.equal(fs.statSync(cwd).dev, fs.statSync(volume).dev, 'Execution directory must share bounded device');
  assert.notEqual(fs.statSync(volume).dev, fs.statSync(dirname(volume)).dev, 'Root must be a mounted volume');
  const stats = fs.statfsSync(volume);
  const capacityBytes = stats.blocks * stats.bsize;
  assert(capacityBytes > 0 && capacityBytes <= 20 * 1024 ** 3, 'Volume exceeds 20 GiB');
  assert(stats.bavail * stats.bsize >= 8 * 1024 ** 2, 'Bounded volume lacks startup reserve');
  if(quotaProfile)assert(Object.values(quotaProfile.domains).reduce((n,d)=>n+d.bytes,0)<=capacityBytes,'quota suballocations exceed parent hard capacity');
  for (const name of ['home', 'global', 'tmp', 'logs']) {
    const path = join(writeRoot, name);
    if(!quotaProfile)fs.mkdirSync(path, { recursive: true, mode: 0o700 });
    assert.equal(fs.realpathSync(path), path, 'Runtime directory must not be a symlink');
    const role={home:'provider',global:'metadata',tmp:'scratch',logs:'diagnostic'}[name];
    assert.equal(fs.statSync(path).dev,quotaProfile?quotaProfile.domains[role].device:fs.statSync(volume).dev, 'Runtime directory must share assigned bounded device');
  }
  const homeRegistry = join(writeRoot, 'home/.takt');
  if (!fs.existsSync(homeRegistry)) fs.symlinkSync(join(writeRoot, 'global'), homeRegistry, 'dir');
  assert.equal(fs.realpathSync(homeRegistry), fs.realpathSync(join(writeRoot, 'global')), 'HOME registry mismatch');
  assert(Object.keys(environment).every(k => k === 'TAKT_MOCK_SCENARIO'), 'Unsupported environment override');
  if (environment.TAKT_MOCK_SCENARIO) assert(fs.realpathSync(environment.TAKT_MOCK_SCENARIO).startsWith(writeRoot + '/'));
  const env = { PATH: process.env.PATH, LANG: 'en_US.UTF-8', SHELL: '/bin/sh',
    HOME: join(writeRoot, 'home'), CFFIXED_USER_HOME: join(writeRoot, 'home'),
    TAKT_CONFIG_DIR: join(writeRoot, 'global'), TMPDIR: join(writeRoot, 'tmp'), TMP: join(writeRoot, 'tmp'), TEMP: join(writeRoot, 'tmp'), ...environment };
  const logPath = join(writeRoot, 'logs', `launch-${Date.now()}-${process.pid}.log`);
  const fd = fs.openSync(logPath, 'wx', 0o600);
  // Descendants inherit the kernel policy even if the launcher dies or they detach.
  let child;
  const limited = fileLimitCommand(process.execPath, args);
  // Only the trusted owner can append the separately reserved head. Every
  // provider/gate receives a nested policy denying this external path.
  const policy=quotaExternal?boundedPolicy+'\n(allow file-write* (subpath (param "QUOTA_HEAD")))':boundedPolicy;
  const quotaArgs=quotaExternal?['-D','QUOTA_HEAD='+quotaExternal]:[];
  try { child = spawn('/usr/bin/sandbox-exec', ['-p', policy, '-D', 'ROOT=' + writeRoot,...quotaArgs, limited.executable, ...limited.args],
    { cwd, env, stdio: ['ignore', fd, fd] }); }
  finally { fs.closeSync(fd); }
  child.completion = new Promise((done, fail) => {
    child.once('error', fail);
    child.once('close', (code, signal) => done({ code, signal, capacityBytes, logPath }));
  });
  return child;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [volume, runtime, writeRoot, cwd, ...args] = process.argv.slice(2);
    assert(volume && runtime && writeRoot && cwd, 'Usage: node run-bounded.mjs VOLUME COPIED_TAKT WRITE_ROOT PROJECT [TAKT args...]');
    if (fs.existsSync(join(resolve(runtime),'fresh-runtime-receipt.json'))) {
      const {verifyFreshRuntime}=await import('./fresh-runtime.mjs');verifyFreshRuntime(resolve(runtime));
    } else verifyCopy(resolve(runtime));
    const child = boundedSpawn({ volume, writeRoot, cwd, args: [join(resolve(runtime), 'bin/takt'), ...args] });
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal));
    const result = await child.completion;
    console.log(JSON.stringify(result));
    process.exitCode = result.code ?? 1;
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
