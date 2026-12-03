import assert from 'node:assert/strict';
// This is a combined stdout/stderr class bound, not an artifact or domain quota.
export const freshSuiteOutputPolicy=Object.freeze({schemaVersion:1,purpose:'FRESH_SUITE_OUTPUT_BOUND',combinedBytes:4*1024**2});
export function validateSuiteOutput(policy,capture,stdout,stderr){
 assert.deepEqual(policy,freshSuiteOutputPolicy,'current fresh suite output policy required');
 assert(capture?.complete===true,'incomplete suite output cannot pass');
 assert.equal(capture.limit,policy.combinedBytes,'suite output limit changed');
 for(const [name,raw] of [['stdout',stdout],['stderr',stderr]]){
  assert(Buffer.isBuffer(raw));
  assert.equal(capture.observedBytes?.[name],raw.length,'suite observed output differs');
  assert.equal(capture.retainedBytes?.[name],raw.length,'suite retained output differs');
 }
 assert(stdout.length+stderr.length<=policy.combinedBytes,'suite output exceeds combined bound');
}
