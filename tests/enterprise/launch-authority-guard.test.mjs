import test from 'node:test';
import assert from 'node:assert/strict';
import {validateLaunchReview,inspectBootstrap} from '../../scripts/enterprise/fresh-bootstrap.mjs';
test('historical schema-2 review and caller-supplied schema-3 approval cannot authorize current launch',async()=>{
 await assert.rejects(()=>validateLaunchReview('/does-not-exist',{schemaVersion:2}),/legacy review is not current authority/);
 await assert.rejects(()=>validateLaunchReview('/does-not-exist',{schemaVersion:3,verdict:'APPROVE'}),/FRESH_REGULAR_ENTERPRISE_LAUNCH/);
 await assert.rejects(()=>validateLaunchReview('/does-not-exist',{schemaVersion:3,purpose:'FRESH_REGULAR_ENTERPRISE_LAUNCH',verdict:'APPROVE'}),/reviewed source digest required/);
 const result=inspectBootstrap();assert.equal(result.status,'BLOCKED_NOT_IMPLEMENTED');
 assert(result.prerequisites.some(s=>s.includes('portable terminal')));
 assert(!result.prerequisites.some(s=>s.includes('5149')||s.includes('zero-skip')));
});
