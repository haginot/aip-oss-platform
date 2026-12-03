import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {planningEnvironment,defineOntology,seedMasters,seedHeadcount,seedInitiatives,rejects,tag,RESOURCE_PLAN,PEOPLE,
 PLANNER,ANALYST,HR_ONLY,OUTSIDER,FIN} from './planning-harness.mjs';

// ENT-2403: people, skills, hours, hiring lead time, outsourcing, equipment and spend mapped to initiatives and periods.
const NOW=()=>new Date().toISOString();
const plan=(env,body={},who=PLANNER)=>env.call(who,'resourcePlan',{id:'rp-'+tag(),scope:FIN,asOf:NOW(),...structuredClone(RESOURCE_PLAN),...body});
const kinds=list=>list.map(f=>f.kind).sort();

test('ENT-2403 resource planning contract',async t=>{
 const env=await planningEnvironment();
 try{
  await defineOntology(env);await seedMasters(env);await seedHeadcount(env);await seedInitiatives(env);
  await t.test('ENT-2403 AC-01 people, skills, hours, hiring lead time, outsourcing, equipment capacity and spend are mapped to initiatives and periods with conflicts, shortages and utilization',async t=>{
   await t.test('positive ENT-2403 the plan shows the expected shortages, capacity and spend findings and utilization by business',async()=>{
    const p=await plan(env);
    // Expected from the plan alone: engineer supply 120+160+60 (overlap counted once) and one hire from February.
    const shortage=p.findings.filter(f=>f.kind==='SHORTAGE').map(f=>[f.initiative,f.skill,f.month,f.shortage]);
    assert.deepEqual(shortage,[['ini-hire-early','engineer','2026-12',60],['ini-hire-early','engineer','2027-01',60],['ini-ads','data','2027-01',80],['ini-ads','data','2027-02',80],['ini-ads','data','2027-03',80],['ini-ads','ml-research','2027-03',40]]);
    assert.deepEqual(p.findings.filter(f=>f.kind==='HIRING_TOO_LATE').map(f=>[f.available,f.neededFrom]),[['2027-02','2026-12']]);
    assert.deepEqual(p.findings.filter(f=>f.kind==='CAPACITY_EXCEEDED').map(f=>[f.equipment,f.month,f.demand]),[['srv-01','2027-01',800]]);
    assert.deepEqual(p.findings.filter(f=>f.kind==='SPEND_LIMIT_EXCEEDED').map(f=>f.spend),[80*8000*3+600000*2]);
    assert.deepEqual(p.findings.filter(f=>f.kind==='UNAVAILABLE_SKILL').map(f=>f.skill),['ml-research']);
    const jan=p.utilization.find(u=>u.business==='biz-saas'&&u.month==='2027-01');assert.equal(jan.people,3);assert.equal(jan.utilization,Number(((200+160+120)/(3*160)).toFixed(6)));
   });
  });
  await t.test('ENT-2403 AC-02 double allocation of shared staff, unavailable skills, capacity limits and period overlaps are detected, and personal-data limits also apply to aggregates and estimates',async()=>{
   const p=await plan(env);
   assert.deepEqual(p.personalFindings.map(f=>[f.kind,f.person,f.month??f.initiative]).sort(),[['DOUBLE_ALLOCATION','emp-001','2027-01'],['DOUBLE_ALLOCATION','emp-001','2027-02'],['DOUBLE_ALLOCATION','emp-001','2027-03'],
    ['PERIOD_OVERLAP','emp-004','ini-hire-early'],['UNAVAILABLE_SKILL','emp-001','ini-ads'],['UNAVAILABLE_SKILL','emp-010','ini-ads']]);
   assert.equal(p.people.length>0,true);
   // The analyst may not see people: counts only for groups of at least three, none for the one-person consulting group.
   const a=await env.call(ANALYST,'planRead',{id:p.id});assert.equal(a.people,null);assert.ok(!JSON.stringify(a).includes('emp-'));
   assert.deepEqual(a.personalFindings.filter(f=>f.business==='biz-saas').map(f=>[f.kind,f.count]).sort(),[['DOUBLE_ALLOCATION',3],['PERIOD_OVERLAP',1],['UNAVAILABLE_SKILL',1]]);
   const consultFindings=a.personalFindings.filter(f=>f.business==='biz-consult');assert.equal(consultFindings.length,1);assert.ok(consultFindings.every(f=>f.suppressed&&f.count===null));
   const consult=a.utilization.find(u=>u.business==='biz-consult'&&u.month==='2027-01');assert.deepEqual([consult.people,consult.utilization,consult.suppressed],[null,null,true]);
   const salary=PEOPLE.find(x=>x.person==='emp-010').salary;assert.ok(!JSON.stringify(a).includes(String(salary)));
   await rejects(plan(env,{},ANALYST),'PERMISSION_DENIED');
   const aggregateOnly=await plan(env,{assignments:[]},ANALYST);assert.ok(aggregateOnly.findings.some(f=>f.kind==='SHORTAGE'));assert.deepEqual(aggregateOnly.personalFindings,[]);
   await rejects(plan(env,{assignments:[{...RESOURCE_PLAN.assignments[0],person:'emp-999'}]}),'INVALID_REFERENCE');
   await rejects(plan(env,{demands:[{...RESOURCE_PLAN.demands[0],initiative:'ini-unknown'}]}),'INVALID_REFERENCE');
  });
  await t.test('ENT-2403 AC-03 rejection, conflict and failure recovery are verified against persisted state',async()=>{
   const p=await plan(env);await rejects(plan(env,{id:p.id}),'CONFLICT');await rejects(plan(env,{from:'2027-03',to:'2026-11'}),'INVALID_ARGUMENT');
   const key=randomUUID(),body={id:'rp-'+tag(),scope:FIN,asOf:NOW(),...structuredClone(RESOURCE_PLAN)};
   env.inject('enterprise-before-audit');await rejects(env.f.kernel.enterprise(env.f.credentials[PLANNER],{operation:'resourcePlan',body,key}),'UNAVAILABLE');await rejects(env.call(PLANNER,'planRead',{id:body.id}),'NOT_FOUND');
   const ok=await env.f.kernel.enterprise(env.f.credentials[PLANNER],{operation:'resourcePlan',body,key});assert.equal(ok.findings.length,p.findings.length);
  });
  await t.test('negative-authorization ENT-2403 plans built from HR data are invisible to other tenants and departments without HR access',async()=>{
   const p=await plan(env);
   assert.equal(await rejects(env.call(OUTSIDER,'planRead',{id:p.id}),'NOT_FOUND'),await rejects(env.call(OUTSIDER,'planRead',{id:'rp-missing'}),'NOT_FOUND'));
   await rejects(env.call(HR_ONLY,'planRead',{id:p.id}),'NOT_FOUND');
   await rejects(env.call('reader','resourcePlan',{id:'rp-'+tag(),scope:FIN,asOf:NOW(),...structuredClone(RESOURCE_PLAN)}),'PERMISSION_DENIED');
  });
  await t.test('persistence ENT-2403 the plan and its findings survive a restart',async()=>{
   const p=await plan(env);env.restart();
   const again=await env.f.kernel.enterprise(env.f.credentials[PLANNER],{operation:'planRead',body:{id:p.id},key:randomUUID()});assert.deepEqual(again.findings,p.findings);assert.deepEqual(again.personalFindings,p.personalFindings);
  });
  await t.test('failure-recovery ENT-2403 a replay after a lost acknowledgement returns the committed plan without a second evaluation',async()=>{
   const key=randomUUID(),body={id:'rp-'+tag(),scope:FIN,asOf:NOW(),...structuredClone(RESOURCE_PLAN)};
   env.inject('enterprise-after-commit');await rejects(env.f.kernel.enterprise(env.f.credentials[PLANNER],{operation:'resourcePlan',body,key}),'UNAVAILABLE');
   assert.equal((await env.f.kernel.enterpriseRecover(env.f.credentials[PLANNER])).recovered.length,1);
   const replay=await env.f.kernel.enterprise(env.f.credentials[PLANNER],{operation:'resourcePlan',body,key});assert.equal(replay.id,body.id);
   assert.deepEqual((await env.call(PLANNER,'planHistory',{id:body.id})).events.map(e=>e.event),['RESOURCE_PLAN_CHECKED']);
  });
 }finally{await env.close();}
});
