import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {parseTap} from '../../scripts/enterprise/evidence.mjs';
import {root,plan,ledger,issueState,descendants,releaseDigest} from '../../scripts/enterprise/accept.mjs';
import {readRegisters,deploymentReadiness} from '../../scripts/enterprise/deployment-check.mjs';
import {lifecycleDefinitions} from '../../src/enterprise/lifecycle.mjs';

// ENT-705 final audit. It does not run the leaf suites again: it checks that every leaf
// has a receipt from real runs on a clean commit, that a separate reviewer approved that
// exact receipt, that the leaf's own inputs have not changed since, and that nothing
// unimplemented, unexecuted or unconnected is counted as a pass.
const sha=value=>createHash('sha256').update(value).digest('hex');
const git=(...args)=>spawnSync('git',args,{cwd:root,encoding:'utf8'}).stdout.trim();
const p=plan(),l=ledger(),head=git('rev-parse','HEAD');
const leaves=p.issues.filter(i=>i.suites?.length&&i.id!=='ENT-705');
const receiptOf=id=>JSON.parse(readFileSync(join(root,l.issues[id].receipt),'utf8'));
// A suite result counts only when its TAP file is the one the receipt hashed and still parses.
function checkResult(result){
 assert.equal(result.status,'passed',`${result.suiteId} did not pass`);
 const tap=readFileSync(join(root,result.tapFile),'utf8');assert.equal(sha(tap),result.stdoutSha256,`${result.suiteId} TAP changed after the run`);
 const parsed=parseTap(tap,result.requiredAssertions);assert.equal(parsed.passed,result.passed);
}

test('ENT-705 final audit of the enterprise plan',async t=>{
 await t.test(`all-146-predecessor-leaf-evidence-current every predecessor leaf in the current plan (${leaves.length}) is verified on its latest receipt and unchanged since`,()=>{
  const missing=[];
  for(const issue of leaves){
   const state=issueState(p,l,issue.id,head);if(state!=='VERIFIED'){missing.push(`${issue.id}:${state}`);continue;}
   const entry=l.issues[issue.id];assert.equal(sha(readFileSync(join(root,entry.receipt))),entry.receiptSha256,`${issue.id} receipt changed`);
   assert.equal(entry.review.verdict,'APPROVE');assert.equal(sha(readFileSync(join(root,entry.review.path),'utf8')),entry.review.sha256,`${issue.id} review changed`);
   const receipt=receiptOf(issue.id),own=receipt.results.filter(r=>r.issueId===issue.id);
   assert.deepEqual(own.map(r=>r.suiteId).sort(),issue.suites.map(s=>s.id).sort(),`${issue.id} receipt does not cover every suite`);
   for(const r of own){checkResult(r);assert.deepEqual(r.requiredAssertions,issue.suites.find(s=>s.id===r.suiteId).requiredAssertions,`${r.suiteId} required assertions changed`);}
  }
  assert.deepEqual(missing,[],'leaves without current verified evidence');
 });
 await t.test('all-117-browser-traces every browser suite in the plan passed in real Chromium within a verified receipt',()=>{
  const browser=leaves.flatMap(i=>i.suites.filter(s=>s.path.includes('.browser.')).map(s=>({issue:i.id,suite:s})));
  t.diagnostic(`browser suites ${browser.length}`);assert.ok(browser.length>=117);
  for(const {issue,suite} of browser){const r=receiptOf(issue).results.find(x=>x.suiteId===suite.id);assert.ok(r,`${suite.id} missing`);checkResult(r);}
 });
 await t.test('all-5-cross-domain-traces the five cross-department flows passed through API and screen',()=>{
  const flows=['lead-to-cash','procure-to-pay','hire-to-exit','publish-correct-withdraw','incident-recover-report'];
  const suites=p.issues.find(i=>i.id==='ENT-701').suites;
  for(const flow of flows)for(const kind of ['test','browser.test']){
   const suite=suites.find(s=>s.path===`tests/enterprise/cross-domain/${flow}.${kind}.mjs`);assert.ok(suite,`${flow} ${kind} not in the plan`);
   checkResult(receiptOf('ENT-701').results.find(x=>x.suiteId===suite.id));
  }
 });
 await t.test('original-store-regression-current the original store demo and foundation suites pass on this commit',()=>{
  for(const file of ['tests/demo/store.test.mjs','tests/demo/retrieval.test.mjs','tests/bcp/exercise.test.mjs']){
   const r=spawnSync(process.execPath,['--test','--test-reporter=tap',file],{cwd:root,encoding:'utf8',env:{...process.env,NODE_TEST_CONTEXT:undefined},maxBuffer:64*1024*1024});
   assert.equal(r.status,0,`${file} failed`);parseTap(r.stdout);
  }
 });
 await t.test('exact-release-digest the recorded release digest equals the digest of this commit and every verified receipt is for released source',()=>{
  const release=JSON.parse(readFileSync(join(root,'work/enterprise/release.json'),'utf8')),current=releaseDigest('HEAD');
  assert.equal(release.digest,current.digest,'source changed after the release was recorded');assert.equal(release.files,current.files);
  for(const issue of leaves){const commit=l.issues[issue.id].review.commit;assert.equal(git('diff','--name-only',commit,head,'--',...issue.suites.map(s=>s.path)),'',`${issue.id} suites changed after review`);}
 });
 await t.test('no-unimplemented-or-unconnected-capability-as-pass nothing unexecuted, skipped or unconnected is counted as passed',()=>{
  for(const issue of leaves)for(const s of issue.suites)assert.ok(existsSync(join(root,s.path)),`${s.path} missing`);
  const skipped=leaves.flatMap(i=>i.suites).filter(s=>s.path.endsWith('.mjs')&&/\b(?:test|it|describe)\.(?:skip|todo)\(|\{\s*(?:skip|todo)\s*:/.test(readFileSync(join(root,s.path),'utf8')));
  assert.deepEqual(skipped.map(s=>s.path),[]);
  const readiness=deploymentReadiness(readRegisters(new URL('../../',import.meta.url)),[...lifecycleDefinitions.keys()]);
  assert.equal(readiness.ready,false,'production connections are not verified here and must not read as ready');
  for(const parent of p.issues.filter(i=>i.children?.length)){
   if(issueState(p,l,parent.id,head)!=='VERIFIED')continue;
   assert.deepEqual(descendants(p,parent.id).filter(c=>issueState(p,l,c,head)!=='VERIFIED'),[],`${parent.id} closed before its descendants`);
  }
 });
 await t.test('demo-and-deployment-limitations-indexed limitations, deployment prerequisites and demo scenarios are indexed',()=>{
  const index=readFileSync(join(root,'docs/LIMITATIONS.md'),'utf8');
  for(const link of ['DEPLOYMENT_PREREQUISITES.md'])assert.ok(index.includes(link));
  for(const topic of ['ENT-703','ENT-701','verify.mjs','rejected-regeneration'])assert.ok(index.includes(topic),topic);
  assert.ok(existsSync(join(root,'docs/DEMO_SCENARIOS.md')));
  const prerequisites=readRegisters(new URL('../../',import.meta.url)).prerequisites.prerequisites;
  for(const item of prerequisites)assert.ok(readFileSync(join(root,'docs/DEPLOYMENT_PREREQUISITES.md'),'utf8').includes('`'+item.id+'`'),item.id);
 });
});
