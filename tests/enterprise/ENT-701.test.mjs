import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readdirSync} from 'node:fs';
import {randomBytes,randomUUID} from 'node:crypto';
import {tokenDigest} from '../../src/contracts.mjs';
import {lifecycleDefinitions} from '../../src/enterprise/lifecycle.mjs';
import {scope as baseScope} from '../../scripts/enterprise/fixture.mjs';
import {lifecycleEnvironment,create,read,walk,perform,eligible,rejects,setRoles,consent,qualify,performerRoles,startRoles,scenarios,PERFORMERS,CREATOR,WORKER} from './lifecycle-harness.mjs';
import {flowConfig,flowSteps,prepareFlow,runFlow,readCase} from './cross-domain/flow-harness.mjs';

// ENT-701: every lifecycle use case is executed by its applicant, approvers, an auditor
// and outsiders in one shared environment; concurrency, expiry, cancellation, restart,
// unknown delivery outcomes and tenant isolation are checked across all of them; and the
// five cross-department flows run end to end.
const FUTURE='2099-12-31T00:00:00Z',CLASSIFICATIONS=['CONFIDENTIAL','STRICT','RESTRICTED'],AUDITOR='auditor';
const definitions=[...lifecycleDefinitions.values()].sort((a,b)=>a.issueId.localeCompare(b.issueId,'en',{numeric:true}));
const FLOWS=['lead-to-cash','procure-to-pay','hire-to-exit','publish-correct-withdraw','incident-recover-report'];
const root=new URL('../../',import.meta.url);

async function addAuditor(env){
 const {f}=env;await f.owner.query("INSERT INTO principals(id,tenant,stores,operations) SELECT $1,tenant,stores,operations FROM principals WHERE id='manager'",[AUDITOR]);
 const token=randomBytes(32).toString('hex');f.credentials[AUDITOR]={token};await f.owner.query("INSERT INTO sessions VALUES($1,$2,now()+interval '4 hours')",[tokenDigest(token),AUDITOR]);
 await f.owner.query('INSERT INTO enterprise_grants(principal,scopes,operations,fields) VALUES($1,$2,$3,$4)',[AUDITOR,JSON.stringify(CLASSIFICATIONS.map(classification=>({...baseScope,classification}))),JSON.stringify(['audit']),JSON.stringify(['PUBLIC','INTERNAL','CONFIDENTIAL','STRICT','RESTRICTED'])]);
}
// Switches the shared environment to definition d: roles, consents and qualifications.
async function use(env,d){
 const e={...env,d,scope:{...baseScope,classification:d.governance.classification}};
 for(const who of PERFORMERS)await setRoles(e,who,performerRoles(d));await setRoles(e,CREATOR,startRoles(d));
 for(const c of d.controls){
  if(c.type==='consent')for(const s of [d.fixture.attributes[c.subjectAttribute]].flat().filter(Boolean))await consent(e,s,c.purpose,'GRANTED');
  if(c.type==='qualification')for(const who of PERFORMERS)await qualify(e,who,c.qualification,FUTURE);
 }
 return e;
}
const holds=(roles,stage)=>!stage.roles?.length||stage.roles.some(r=>roles.includes(r));
const lacking=(e,stage)=>[...(holds(startRoles(e.d),stage)?[]:[CREATOR]),'operator'];

test('ENT-701 all use cases, roles, abnormal paths and cross-department flows',async t=>{
 const env=await lifecycleEnvironment(definitions[0]);const completed=new Map();
 try{
  await addAuditor(env);
  await t.test('ENT-701 AC-01 every use case is run by its applicant, approvers, an auditor and outsiders',async t=>{
   for(const d of definitions)await t.test(`${d.issueId} applicant approver auditor outsider`,async()=>{
    const e=await use(env,d),id=await create(e);let denials=0;
    if(startRoles(d).length)await rejects(env.f.call('operator','lifecycleCreate',{id:randomUUID(),definition:d.id,scope:e.scope,title:'越権起案',content:'越権',attributes:d.fixture.attributes}),'PERMISSION_DENIED');
    for(const who of ['other','tenant2'])await rejects(read(e,id,who),'NOT_FOUND');
    for(let i=0;i<30;i++){
     const x=await read(e,id);if(x.status!=='ACTIVE')break;const stage=d.stages.find(s=>s.id===x.stage.id);
     if(stage.kind!=='effect'){
      for(const who of lacking(e,stage)){
       const body=stage.kind==='approval'?['lifecycleApprove',{id,revision:x.revision,stage:stage.id,decision:'APPROVE'}]:['lifecycleAdvance',{id,revision:x.revision,stage:stage.id,note:'権限外の操作'}];
       await rejects(env.f.call(who,...body),['PERMISSION_DENIED','NOT_FOUND']);denials++;
      }
      if(stage.kind==='approval'){await rejects(env.f.call(CREATOR,'lifecycleApprove',{id,revision:x.revision,stage:stage.id,decision:'APPROVE'}),'PERMISSION_DENIED');denials++;}
      assert.equal((await read(e,id)).revision,x.revision,'a denied command changed the case');
     }
     await perform(e,id);
    }
    const done=await read(e,id);assert.equal(done.status,'COMPLETED',`${d.issueId} did not complete`);
    const audit=await env.f.call(AUDITOR,'lifecycleAudit',{id});assert.equal(audit.chain.verified,true);assert.equal(audit.status,'COMPLETED');
    assert.ok(audit.events.some(v=>v.operation==='lifecycleCreate'&&v.subject===CREATOR),'creation is attributed to the applicant');
    for(const v of done.approvals)assert.ok(audit.events.some(ev=>ev.operation==='lifecycleApprove'&&ev.subject===v.actor),`approval by ${v.actor} is in the audit chain`);
    assert.ok(!JSON.stringify(audit).includes(done.content),'the auditor receives no case content');
    await rejects(env.f.call(AUDITOR,'lifecycleRead',{id,purpose:d.governance.purpose}),'PERMISSION_DENIED');
    completed.set(d.issueId,{id,revision:done.revision,history:done.history,denials});
   });
   assert.equal(completed.size,definitions.length);
  });
  await t.test('ENT-701 AC-02 concurrent approval, expiry, cancellation, restart, unknown delivery and tenant isolation across all use cases',async t=>{
   await t.test('concurrent approvals of one revision commit exactly once',async()=>{
    for(const d of definitions.filter(d=>d.stages.some(s=>s.kind==='approval'))){
     const e=await use(env,d),id=await create(e),approval=d.stages.find(s=>s.kind==='approval');const x=await walk(e,id,{until:approval.id});
     const who=eligible(e,x,approval);if(who.length<2)continue;
     const results=await Promise.allSettled(who.slice(0,2).map(w=>env.f.call(w,'lifecycleApprove',{id,revision:x.revision,stage:approval.id,decision:'APPROVE'})));
     const outcome=`${d.issueId} ${results.map(r=>r.status==='fulfilled'?'ok':r.reason.code).join(',')}`;
     // The loser is refused on revision (CONFLICT) or, when a quorum of one already moved the
     // case past the stage, on stage (INVALID_STATE); either way exactly one approval commits.
     assert.equal(results.filter(r=>r.status==='fulfilled').length,1,outcome);assert.ok(['CONFLICT','STALE_APPROVAL','INVALID_STATE'].includes(results.find(r=>r.status==='rejected').reason.code),outcome);
     assert.equal((await read(e,id)).revision,x.revision+1,d.issueId);
    }
   });
   await t.test('expired validity and deadline values block the guarded stages',async()=>{
    for(const d of definitions)for(const c of d.controls.filter(c=>['validity','deadline'].includes(c.type)))await scenarios[c.type](await use(env,d),c);
   });
   await t.test('cancellation and restart: a cancelled case survives a restart and accepts no further command',async()=>{
    const cancelled=[];
    for(const d of definitions){const e=await use(env,d),id=await create(e);const x=await read(e,id);await env.f.call(CREATOR,'lifecycleCancel',{id,revision:x.revision,reason:'部門横断検証のため取消'});cancelled.push([e,id,x]);}
    env.restart();
    for(const [e,id,x] of cancelled){const y=await read(e,id);assert.equal(y.status,'CANCELLED',e.d.issueId);
     await rejects(env.f.call(PERFORMERS[0],'lifecycleAdvance',{id,revision:y.revision,stage:x.stage.id,note:'取消後の操作'}),['INVALID_STATE','PERMISSION_DENIED','CONFLICT']);assert.equal((await read(e,id)).revision,y.revision);}
   });
   await t.test('an unknown delivery outcome is reconciled once and never resent blindly',async()=>{
    for(const d of definitions.filter(d=>d.stages.some(s=>s.kind==='effect'))){
     const e=await use(env,d),effect=d.stages.find(s=>s.kind==='effect'),id=await create(e);await walk(e,id,{until:effect.id});await perform(e,id,{dispatch:false});
     env.effects.fault('lost-ack');assert.equal((await env.f.kernel.enterpriseLifecycleWork(env.f.credentials[WORKER],{id,stage:effect.id,mode:'dispatch'})).state,'UNKNOWN',d.issueId);
     await rejects(env.f.call(CREATOR,'lifecycleCancel',{id,revision:(await read(e,id)).revision,reason:'結果不明中の取消'}),'INVALID_STATE');
     assert.equal((await env.f.kernel.enterpriseLifecycleWork(env.f.credentials[WORKER],{id,stage:effect.id,mode:'reconcile'})).state,'ACCEPTED',d.issueId);
     const operationId=(await read(e,id)).effects.find(v=>v.stage===effect.id).operationId;assert.equal((await env.effects.ledger()).filter(r=>r.id===operationId)[0].applications,1,d.issueId);
    }
   });
   await t.test('another tenant neither lists nor reads any use case',async()=>{
    for(const d of definitions){const e=await use(env,d),{id}=completed.get(d.issueId);
     await rejects(read(e,id,'tenant2'),'NOT_FOUND');await rejects(env.f.call('tenant2','lifecycleAudit',{id}),'NOT_FOUND');
     const list=await env.f.call('tenant2','lifecycleList',{definition:d.id,purpose:d.governance.purpose}).catch(error=>({items:[],code:error.code}));assert.ok(!JSON.stringify(list).includes(id),d.issueId);}
   });
  });
  await t.test('ENT-701 AC-03 lead-to-cash, procure-to-pay, hire-to-exit, publish-correct-withdraw and incident-recover-report run across departments',async t=>{
   const tests=readdirSync(new URL('tests/enterprise/cross-domain/',root));
   for(const name of FLOWS)await t.test(`${name} end to end`,async()=>{
    const flow=flowConfig(name),steps=flowSteps(flow);assert.ok(steps.length>=3);assert.ok(new Set(steps.map(s=>s.department)).size>=2);
    for(const file of [`${name}.test.mjs`,`${name}.browser.test.mjs`])assert.ok(tests.includes(file),file);
    await prepareFlow(env,flow);const {journey,cases}=await runFlow(env,flow,steps);
    for(let i=1;i<steps.length;i++){const x=await readCase(env,steps[i],cases[i]);assert.equal(x.handoff.upstream,cases[i-1]);assert.equal(x.handoff.journey,journey);}
    assert.equal((await env.f.call(steps[0].desk,'controlRead',{id:journey,purpose:'summary'})).data.steps.length,steps.length-1);
   });
   assert.ok(existsSync(new URL('config/enterprise/flows/hire-to-exit.json',root)));
  });
  await t.test('positive ENT-701 every use case is stored as completed with its approvals and effects',async()=>{
   for(const d of definitions){const e=await use(env,d),{id,revision}=completed.get(d.issueId),x=await read(e,id);
    assert.equal(x.status,'COMPLETED',d.issueId);assert.equal(x.revision,revision,d.issueId);
    for(const v of x.effects)assert.equal(v.state,'ACCEPTED',d.issueId);}
  });
  await t.test('negative-authorization ENT-701 the auditor, other departments and denied principals cannot act on any use case',async()=>{
   let denials=0;for(const v of completed.values())denials+=v.denials;assert.ok(denials>=definitions.length*2,'each use case recorded denied commands');
   for(const d of definitions){const e=await use(env,d),{id,revision}=completed.get(d.issueId);
    await rejects(env.f.call(AUDITOR,'lifecycleCancel',{id,revision,reason:'監査人の操作'}),'PERMISSION_DENIED');
    await rejects(env.f.call(AUDITOR,'lifecycleAdvance',{id,revision,stage:d.stages[1].id,note:'監査人の操作'}),'PERMISSION_DENIED');
    await rejects(env.f.call('other','lifecycleAudit',{id}),['NOT_FOUND','PERMISSION_DENIED']);await rejects(env.f.call('reader','lifecycleAudit',{id}),['NOT_FOUND','PERMISSION_DENIED']);
    assert.equal((await read(e,id)).revision,revision,d.issueId);}
  });
  await t.test('persistence ENT-701 histories and the audit chain are unchanged after a restart',async()=>{
   env.restart();
   for(const d of definitions){const e=await use(env,d),{id,revision,history}=completed.get(d.issueId),x=await read(e,id);assert.equal(x.revision,revision,d.issueId);assert.deepEqual(x.history,history,d.issueId);}
   const sample=definitions.filter((_,i)=>i%10===0);for(const d of sample)assert.equal((await env.f.call(AUDITOR,'lifecycleAudit',{id:completed.get(d.issueId).id})).chain.verified,true);
  });
  await t.test('failure-recovery ENT-701 aborted approvals and lost deliveries recover without duplicates',async()=>{
   for(const d of definitions.filter(d=>d.stages.some(s=>s.kind==='approval'))){
    const e=await use(env,d),approval=d.stages.find(s=>s.kind==='approval'),id=await create(e);const x=await walk(e,id,{until:approval.id});const who=eligible(e,x,approval)[0],key=randomUUID();
    const body={id,revision:x.revision,stage:approval.id,decision:'APPROVE'};env.inject('enterprise-before-audit');
    await rejects(env.f.kernel.enterprise(env.f.credentials[who],{operation:'lifecycleApprove',body,key}),'UNAVAILABLE');assert.equal((await read(e,id)).revision,x.revision,d.issueId);
    await env.f.kernel.enterprise(env.f.credentials[who],{operation:'lifecycleApprove',body,key});await env.f.kernel.enterprise(env.f.credentials[who],{operation:'lifecycleApprove',body,key});
    const y=await read(e,id);assert.equal(y.revision,x.revision+1,d.issueId);assert.equal(y.approvals.filter(v=>v.actor===who&&v.stage===approval.id).length,1,d.issueId);
   }
   const audit=await env.f.call(AUDITOR,'lifecycleAudit',{id:completed.get(definitions[0].issueId).id});assert.equal(audit.chain.verified,true);
   await env.f.owner.query('ALTER TABLE audit DISABLE TRIGGER USER');await env.f.owner.query("UPDATE audit SET hash='tampered' WHERE sequence=(SELECT max(sequence) FROM audit)");await env.f.owner.query('ALTER TABLE audit ENABLE TRIGGER USER');
   await rejects(env.f.call(AUDITOR,'lifecycleAudit',{id:completed.get(definitions[0].issueId).id}),'INCONSISTENT_STATE');
  });
 }finally{await env.close();}
});
