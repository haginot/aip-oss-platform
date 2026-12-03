import test from 'node:test';
import assert from 'node:assert/strict';
import {actualSession} from '../../scripts/enterprise/fresh-authority.mjs';
import {hash} from '../../scripts/enterprise/evidence.mjs';
import {buildSessionKey} from '../../node_modules/takt/dist/core/workflow/session-key.js';
function fixture(){
 const definition={name:'review-foundation',sessionKey:'enterprise-batch-reviewer'};
 const start={step:'review-foundation',iteration:4,workflow:'enterprise-lifecycle',stack:[{workflow_ref:'bound-fixture-workflow'}],provider:'codex',model:'gpt-6-astra'};
 const key=buildSessionKey(definition,{provider:start.provider,model:start.model});
 const records=[1,2].map(phase=>({...start,type:'phase_complete',phase,status:'done',content:'unit-fixture-phase-'+phase}));
 const context={identity:{stateId:'unit-fixture-state',runSlug:'unit-fixture-run'},execution:{executionId:'unit-fixture-execution',stateId:'unit-fixture-state',runSlug:'unit-fixture-run'},sessions:{[key]:'unit-fixture-response-session'},records,
 phaseResponses:records.map(r=>({...start,executionId:'unit-fixture-execution',schemaVersion:1,purpose:'ENGINE_PHASE_RESPONSE',phase:r.phase,status:'done',stateId:'unit-fixture-state',runSlug:'unit-fixture-run',providerSessionId:'unit-fixture-response-session',resumedFrom:r.phase===2?'unit-fixture-response-session':null,sessionKey:key,contentSha256:hash(r.content)}))};
 return {context,start,definition,key};
}
test('session comes from both engine responses and exact phase content, stack and effective key',()=>{
 const {context,start,definition}=fixture();assert.equal(actualSession(context,start,definition),'unit-fixture-response-session');
});
test('missing, reset, ambiguous and mismatched phase/session evidence is rejected',()=>{
 const mutations=[
  f=>delete f.context.execution,
  f=>f.context.phaseResponses.forEach(p=>p.executionId='other-worker'),
  f=>f.context.phaseResponses[0].executionId='other-worker',
  f=>f.context.phaseResponses.forEach(p=>p.sessionKey=JSON.stringify([...JSON.parse(p.sessionKey),'unbound-mcp'])),
  f=>f.context.phaseResponses.pop(),
  f=>f.context.phaseResponses.push({...f.context.phaseResponses[0]}),
  f=>f.context.phaseResponses[1].providerSessionId='reset',
  f=>f.context.phaseResponses[1].resumedFrom='another-session',
  f=>f.context.phaseResponses[0].contentSha256=hash('changed'),
  f=>f.context.phaseResponses[0].runSlug='another-run',
  f=>f.context.phaseResponses[0].stateId='another-state',
  f=>f.context.phaseResponses[0].stack=[],
  f=>f.context.records[0].stack=[],
  f=>f.context.records[1].workflow='foreign',
  f=>f.context.sessions[f.key]='changed-store',
  f=>f.context.sessions[f.key+':codex']='ambiguous-store',
  f=>f.context.phaseResponses[0].providerSessionId='',
  f=>f.context.phaseResponses[0].sessionKey=JSON.stringify(['foreign'])
 ];
 for(const mutate of mutations){const f=fixture();mutate(f);assert.throws(()=>actualSession(f.context,f.start,f.definition));}
});
