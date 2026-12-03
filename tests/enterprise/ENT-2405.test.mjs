import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {planningEnvironment,defineOntology,seedMasters,seedRevenue,seedHeadcount,scenarioSetup,compareBody,createBudgets,rejects,tag,lineage,PURPOSES,
 PLANNER,APPROVER,ANALYST,HR_ONLY,OUTSIDER,FIN,SALES} from './planning-harness.mjs';

// ENT-2405: approval of a chosen initiative and reflection of the approved version into change proposals only.
test('ENT-2405 approval and reflection contract',async t=>{
 const env=await planningEnvironment();
 try{
  await defineOntology(env);await seedMasters(env);const truth=await seedRevenue(env);await seedHeadcount(env);
  const {jobs}=await scenarioSetup(env);const {sales}=await createBudgets(env);
  const cmp=await env.call(ANALYST,'scenarioCompare',compareBody(jobs));
  const changes=(value=1600,line='biz-saas:prod-basic:smb')=>({budget:{budget:sales.id,lines:[{key:line,field:'units',value}]},headcount:{additions:[{business:'biz-saas',skill:'engineer',count:2,from:'2027-01'}]}});
  const propose=(extra={})=>env.call(ANALYST,'decisionPropose',{id:'dec-'+tag(),scope:FIN,comparison:cmp.id,choice:'ini-hire-early',basis:'利益目標の達成確率は下がるが人員不足を解消',constraints:['採用リードタイム3か月'],risks:['景気後退時の固定費増'],owner:PLANNER,changes:changes(),...extra});
  const approve=async d=>env.call(APPROVER,'decisionApprove',{id:d.id,revision:(await env.call(ANALYST,'planRead',{id:d.id})).revision});
  const proposals=async()=>(await env.f.owner.query("SELECT id,state,data FROM enterprise_planning_objects WHERE kind='proposal' ORDER BY id")).rows;
  const confirmed=async()=>(await env.f.owner.query('SELECT revision,data FROM enterprise_planning_objects WHERE id=$1',[sales.id])).rows[0];
  const hrRecords=async()=>(await env.f.owner.query("SELECT count(*)::int n FROM enterprise_planning_records WHERE type IN ('headcount','cost')")).rows[0].n;
  await t.test('ENT-2405 AC-01 a chosen initiative is approved with basis, constraints, risks and owner, and only the approved version becomes budget and headcount change proposals',async t=>{
   await t.test('positive ENT-2405 the approved decision becomes two proposals and the confirmed budget is untouched',async()=>{
    const before=await confirmed(),records=await hrRecords();const d=await propose();assert.equal(d.state,'PROPOSED');
    await rejects(env.call(ANALYST,'decisionReflect',{id:d.id}),'INVALID_STATE');
    await rejects(env.call(ANALYST,'decisionApprove',{id:d.id,revision:d.revision}),'PERMISSION_DENIED');
    const a=await approve(d);assert.equal(a.state,'APPROVED');assert.deepEqual([a.content.basis,a.content.owner,a.content.risks,a.content.constraints],['利益目標の達成確率は下がるが人員不足を解消',PLANNER,['景気後退時の固定費増'],['採用リードタイム3か月']]);
    const r=await env.call(ANALYST,'decisionReflect',{id:d.id});assert.equal(r.state,'REFLECTED');
    const ps=(await proposals()).filter(p=>p.data.decision===d.id);assert.deepEqual(ps.map(p=>[p.data.target,p.state]),[['budget','PROPOSED'],['headcount','PROPOSED']]);
    assert.ok(ps.every(p=>p.data.decisionDigest===a.approval.digest));assert.equal(ps[0].data.baseDigest,sales.confirmed.digest);
    assert.deepEqual(await confirmed(),before,'a simulation never changes the confirmed budget');assert.equal(await hrRecords(),records,'no hire, order or spending is recorded');
    await env.call(ANALYST,'decisionCancel',{id:d.id,reason:'次の検証のため取消'});
   });
  });
  await t.test('ENT-2405 AC-02 re-approval after changes, conflicts, cancellation, partial reflection, duplicate events and restarts',async()=>{
   // A change after approval needs a new approval before anything is reflected.
   const d=await propose();await approve(d);const cur=await env.call(ANALYST,'planRead',{id:d.id});
   const revised=await env.call(ANALYST,'decisionRevise',{id:d.id,revision:cur.revision,choice:'ini-hire-early',basis:'採用を1名に縮小',constraints:[],risks:['採用難'],owner:PLANNER,changes:changes(1550)});
   assert.deepEqual([revised.state,revised.approval],['PROPOSED',null]);await rejects(env.call(ANALYST,'decisionReflect',{id:d.id}),'INVALID_STATE');
   await approve(d);assert.equal((await env.call(ANALYST,'decisionReflect',{id:d.id})).state,'REFLECTED');
   // A second decision on the same budget line conflicts with the open proposal: partial reflection.
   const e=await propose();await approve(e);const partial=await env.call(ANALYST,'decisionReflect',{id:e.id});
   assert.equal(partial.state,'PARTIALLY_REFLECTED');assert.deepEqual([partial.reflection.budget.state,partial.reflection.budget.code,partial.reflection.headcount.state],['FAILED','CONFLICT','PROPOSED']);
   // Cancelling the first withdraws its proposals; retrying the second completes it without duplicating headcount.
   const cancelled=await env.call(ANALYST,'decisionCancel',{id:d.id,reason:'第2案に一本化'});assert.equal(cancelled.state,'CANCELLED');
   assert.ok((await proposals()).filter(p=>p.data.decision===d.id).every(p=>p.state==='WITHDRAWN'));await rejects(env.call(ANALYST,'decisionReflect',{id:d.id}),'INVALID_STATE');
   const done=await env.call(ANALYST,'decisionReflect',{id:e.id});assert.equal(done.state,'REFLECTED');assert.equal(done.reflection.headcount.duplicate,true);
   const dup=await env.call(ANALYST,'decisionReflect',{id:e.id});assert.ok(dup.reflection.budget.duplicate&&dup.reflection.headcount.duplicate);
   assert.equal((await proposals()).filter(p=>p.data.decision===e.id).length,2);
   env.restart();const again=await env.f.kernel.enterprise(env.f.credentials[ANALYST],{operation:'decisionReflect',body:{id:e.id},key:randomUUID()});
   assert.equal(again.state,'REFLECTED');assert.equal((await proposals()).filter(p=>p.data.decision===e.id).length,2,'a restart does not create proposals twice');
   // Cancel race: cancel and reflect together end cancelled with every proposal withdrawn.
   const f=await propose({changes:changes(1700,'biz-saas:prod-pro:enterprise')});await approve(f);
   await Promise.allSettled([env.call(ANALYST,'decisionCancel',{id:f.id,reason:'競合検証'}),env.call(ANALYST,'decisionReflect',{id:f.id})]);
   assert.equal((await env.call(ANALYST,'planRead',{id:f.id})).state,'CANCELLED');assert.ok((await proposals()).filter(p=>p.data.decision===f.id).every(p=>p.state==='WITHDRAWN'));
  });
  await t.test('ENT-2405 AC-03 rejection, conflict and failure recovery are verified against persisted state',async()=>{
   await rejects(propose({choice:'ini-unknown'}),'INVALID_ARGUMENT');await rejects(propose({changes:{}}),'INVALID_ARGUMENT');await rejects(propose({owner:'nobody'}),'INVALID_ARGUMENT');
   const d=await propose({changes:changes(1800,'biz-saas:prod-pro:enterprise')});const key=randomUUID();await approve(d);
   env.inject('enterprise-before-audit');await rejects(env.f.kernel.enterprise(env.f.credentials[ANALYST],{operation:'decisionReflect',body:{id:d.id},key}),'UNAVAILABLE');
   assert.equal((await proposals()).filter(p=>p.data.decision===d.id).length,0,'nothing is proposed by an interrupted reflection');
   assert.equal((await env.f.kernel.enterprise(env.f.credentials[ANALYST],{operation:'decisionReflect',body:{id:d.id},key})).state,'REFLECTED');
   assert.equal((await proposals()).filter(p=>p.data.decision===d.id).length,2);
   const denied=(await env.f.owner.query("SELECT count(*)::int n FROM audit WHERE record->>'kind'='Denied' AND record->>'operation' LIKE 'enterprise:decision%'")).rows[0].n;assert.ok(denied>=5);
  });
  await t.test('negative-authorization ENT-2405 decisions are invisible outside and readers cannot propose',async()=>{
   const d=await propose();
   for(const who of [HR_ONLY,OUTSIDER])assert.equal(await rejects(env.call(who,'planRead',{id:d.id}),'NOT_FOUND'),await rejects(env.call(who,'planRead',{id:'dec-missing'}),'NOT_FOUND'));
   await rejects(env.call('reader','decisionPropose',{id:'dec-'+tag(),scope:FIN,comparison:cmp.id,choice:'ini-ads',basis:'x',constraints:[],risks:[],owner:PLANNER,changes:changes()}),'PERMISSION_DENIED');
   await rejects(env.call(HR_ONLY,'decisionPropose',{id:'dec-'+tag(),scope:{...FIN,departmentId:'synthetic-hr'},comparison:cmp.id,choice:'ini-ads',basis:'x',constraints:[],risks:[],owner:PLANNER,changes:changes()}),'NOT_FOUND');
   await rejects(env.call(HR_ONLY,'decisionApprove',{id:d.id,revision:d.revision}),'NOT_FOUND');
  });
  await t.test('persistence ENT-2405 decisions, reflections and proposals survive a restart',async()=>{
   const before=(await env.f.owner.query("SELECT id,state,revision FROM enterprise_planning_objects WHERE kind IN ('decision','proposal') ORDER BY id")).rows;assert.ok(before.length>=8);env.restart();
   for(const x of before){const v=await env.f.kernel.enterprise(env.f.credentials[ANALYST],{operation:'planRead',body:{id:x.id},key:randomUUID()});assert.deepEqual([v.state,v.revision],[x.state,x.revision]);}
  });
  await t.test('failure-recovery ENT-2405 an approval whose acknowledgement was lost is reconciled without approving twice, and stale comparisons block approval',async()=>{
   const d=await propose(),key=randomUUID();
   env.inject('enterprise-after-commit');await rejects(env.f.kernel.enterprise(env.f.credentials[APPROVER],{operation:'decisionApprove',body:{id:d.id,revision:d.revision},key}),'UNAVAILABLE');
   await rejects(env.f.kernel.enterprise(env.f.credentials[APPROVER],{operation:'decisionApprove',body:{id:d.id,revision:d.revision},key}),'INCONSISTENT_STATE');
   assert.equal((await env.f.kernel.enterpriseRecover(env.f.credentials[PLANNER])).recovered.length,1);
   assert.equal((await env.f.kernel.enterprise(env.f.credentials[APPROVER],{operation:'decisionApprove',body:{id:d.id,revision:d.revision},key})).state,'APPROVED');
   assert.equal((await env.call(ANALYST,'planHistory',{id:d.id})).events.filter(e=>e.event==='DECISION_APPROVED').length,1);
   const pending=await propose();
   const x=truth.find(r=>r.product==='prod-basic'&&r.month==='2026-04');
   await env.call(PLANNER,'planRecord',{type:'revenue',version:1,scope:SALES,rows:[{values:{business:'biz-saas',product:'prod-basic',month:'2026-04',units:x.units+2,amount:(x.units+2)*9800,series:'actual'},units:{units:'count',amount:'JPY'},recordedAt:new Date().toISOString(),purposes:PURPOSES,lineage:lineage(),correction:{reason:'訂正'}}]});
   await rejects(approve(pending),'STALE_INPUT');await rejects(propose(),'STALE_INPUT');
  });
 }finally{await env.close();}
});
