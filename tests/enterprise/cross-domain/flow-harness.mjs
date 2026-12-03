// Cross-department flows (ENT-701). Each step is a lifecycle case owned by one
// department, started from the handoff that department accepted on a journey.
// Department desks are added per flow: a desk sees only its own department and holds
// only its step's start role; the shared approvers (manager, reviewer, publisher)
// work across the flow's departments as corporate approvers.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomBytes,randomUUID} from 'node:crypto';
import {tokenDigest} from '../../../src/contracts.mjs';
import {scope as baseScope} from '../../../scripts/enterprise/fixture.mjs';
import {definitionFor,lifecycleEnvironment,attributes,read,walk,perform,rejects,setRoles,consent,qualify,performerRoles,startRoles,PERFORMERS,WORKER} from '../lifecycle-harness.mjs';

const FUTURE='2099-12-31T00:00:00Z',CLASSIFICATIONS=['CONFIDENTIAL','STRICT','RESTRICTED'];
export const flowConfig=name=>JSON.parse(readFileSync(new URL(`../../../config/enterprise/flows/${name}.json`,import.meta.url),'utf8'));
export const deskOf=department=>department.replace(/^synthetic-/,'')+'-desk';
export const departmentScope=(department,classification)=>({...baseScope,departmentId:department,classification});
export const OUTSIDERS=['other','reader','tenant2'];

export function flowSteps(flow){return flow.steps.map(s=>({...s,d:definitionFor(s.definition),desk:deskOf(s.department)}));}
export const stepEnv=(env,step)=>({...env,d:step.d,scope:departmentScope(step.department,step.d.governance.classification)});

export async function prepareFlow(env,flow,{idp}={}){
 const {f}=env,steps=flowSteps(flow),departments=[...new Set(steps.map(s=>s.department))];
 const all=departments.flatMap(dep=>CLASSIFICATIONS.map(c=>departmentScope(dep,c)));
 for(const who of PERFORMERS)await f.owner.query('UPDATE enterprise_grants SET scopes=scopes||$1::jsonb WHERE principal=$2',[JSON.stringify(all),who]);
 for(const department of departments){
  const desk=deskOf(department);if(f.credentials[desk])continue;
  await f.owner.query("INSERT INTO principals(id,tenant,stores,operations) SELECT $1,tenant,stores,operations FROM principals WHERE id='manager'",[desk]);
  const token=randomBytes(32).toString('hex');f.credentials[desk]={token};
  await f.owner.query("INSERT INTO sessions VALUES($1,$2,now()+interval '4 hours')",[tokenDigest(token),desk]);
  await f.owner.query('INSERT INTO enterprise_grants(principal,scopes,operations,fields) VALUES($1,$2,$3,$4)',[desk,JSON.stringify(CLASSIFICATIONS.map(c=>departmentScope(department,c))),JSON.stringify(['read','search','action','approve','audit']),JSON.stringify(['PUBLIC','INTERNAL','CONFIDENTIAL','STRICT','RESTRICTED'])]);
  if(idp){await f.owner.query('INSERT INTO enterprise_oidc_subjects VALUES($1,$2,$2)',[idp.issuer,desk]);idp.addAccount(desk);}
 }
 // Approvers hold every performer role of the flow; each desk holds the start roles of its steps.
 const performer=[...new Set(steps.flatMap(s=>performerRoles(s.d)))];for(const who of PERFORMERS)await setRoles(env,who,performer);
 for(const department of departments)await setRoles(env,deskOf(department),[...new Set(steps.filter(s=>s.department===department).flatMap(s=>startRoles(s.d)))]);
 for(const s of steps)for(const c of s.d.controls){
  if(c.type==='consent')for(const subject of [s.d.fixture.attributes[c.subjectAttribute]].flat().filter(Boolean))await consent(env,subject,c.purpose,'GRANTED');
  if(c.type==='qualification')for(const who of PERFORMERS)await qualify(env,who,c.qualification,FUTURE);
 }
 return steps;
}

export async function createCase(env,step,{handoff,id=randomUUID(),key}={}){
 const d=step.d,body={id,definition:d.id,scope:departmentScope(step.department,d.governance.classification),title:`${step.label}（合成案件 ${id.slice(0,8)}）`,content:`${d.title}の部門横断合成データです。実在の人物・企業・取引ではありません。`,attributes:attributes(d,id),...(handoff?{handoff}:{})};
 await env.f.call(step.desk,'lifecycleCreate',body,key);return id;
}
export async function startJourney(env,flow,steps){const id=randomUUID();await env.f.call(steps[0].desk,'journeyCreate',{id,scope:departmentScope(steps[0].department,flow.journeyClassification),flow:flow.journeyFlow});return id;}
export async function offer(env,flow,journey,from,to,reference,sequence){
 const eventId=randomUUID();await env.f.call(from.desk,'handoffOffer',{id:journey,recipientScope:departmentScope(to.department,flow.journeyClassification),payload:{reference,task:to.label.slice(0,200)},eventId,sequence});return eventId;
}
export const accept=(env,journey,to,eventId)=>env.f.call(to.desk,'handoffAccept',{id:journey,eventId});
export async function complete(env,step,id){const x=await walk(stepEnv(env,step),id);assert.equal(x.status,'COMPLETED',`${step.definition} did not complete`);return x;}
// Hands the completed case of step i-1 to step i and starts the bound case.
export async function handOn(env,flow,steps,journey,cases,i){
 const eventId=await offer(env,flow,journey,steps[i-1],steps[i],cases[i-1],i);await accept(env,journey,steps[i],eventId);
 return {handoff:{journey,eventId},id:await createCase(env,steps[i],{handoff:{journey,eventId}})};
}
export async function runFlow(env,flow,steps){
 const journey=await startJourney(env,flow,steps),cases=[await createCase(env,steps[0])];await complete(env,steps[0],cases[0]);
 for(let i=1;i<steps.length;i++){const {id}=await handOn(env,flow,steps,journey,cases,i);cases.push(id);await complete(env,steps[i],id);}
 return {journey,cases};
}
export const readCase=(env,step,id,who='manager')=>read(stepEnv(env,step),id,who);

export function flowContract(name){
 const flow=flowConfig(name);
 test(`${name} cross-domain contract`,async t=>{
  const first=definitionFor(flow.steps[0].definition),env=await lifecycleEnvironment(first);
  try{
   const steps=await prepareFlow(env,flow);
   await t.test(`${name} positive every department completes its bound case and the chain is traceable end to end`,async()=>{
    const {journey,cases}=await runFlow(env,flow,steps);
    for(let i=0;i<steps.length;i++){
     const x=await readCase(env,steps[i],cases[i]);assert.equal(x.status,'COMPLETED');
     if(i===0){assert.equal(x.handoff,null);continue;}
     assert.deepEqual({journey:x.handoff.journey,sequence:x.handoff.sequence,upstream:x.handoff.upstream,flow:x.handoff.flow},{journey,sequence:i,upstream:cases[i-1],flow:flow.journeyFlow});
     assert.ok(x.history.some(h=>h.event==='HANDOFF_BOUND'),'binding is recorded in the case history');
    }
    const j=await env.f.call(steps[0].desk,'controlRead',{id:journey,purpose:'summary'});
    assert.deepEqual(j.data.steps.map(s=>s.scope.departmentId),steps.slice(1).map(s=>s.department));assert.equal(j.data.state,'ACCEPTED');
    const ledger=await env.effects.ledger();
    for(let i=0;i<steps.length;i++){const x=await readCase(env,steps[i],cases[i]);
     assert.equal(x.effects.length,steps[i].d.stages.filter(s=>s.kind==='effect').length,`${steps[i].definition} effects`);
     for(const e of x.effects){assert.equal(e.state,'ACCEPTED');assert.equal(ledger.filter(r=>r.id===e.operationId)[0]?.applications,1);}
    }
    t.diagnostic(`${name}: ${steps.map(s=>`${s.department}/${s.definition}`).join(' -> ')}`);
   });
   await t.test(`${name} negative-authorization departments, outsiders and tenants cannot cross the handoff boundary`,async()=>{
    const journey=await startJourney(env,flow,steps),upstream=await createCase(env,steps[0]);
    const eventId=await offer(env,flow,journey,steps[0],steps[1],upstream,1);
    await rejects(env.f.call(steps[0].desk,'handoffAccept',{id:journey,eventId}),['PERMISSION_DENIED','NOT_FOUND']);
    await rejects(createCase(env,steps[1],{handoff:{journey,eventId}}),'INVALID_STATE');
    await accept(env,journey,steps[1],eventId);
    await rejects(createCase(env,steps[1],{handoff:{journey,eventId}}),'INVALID_STATE');
    await complete(env,steps[0],upstream);
    await rejects(createCase(env,steps[2],{handoff:{journey,eventId}}),'NOT_FOUND');
    await rejects(createCase(env,steps[1],{handoff:{journey,eventId:randomUUID()}}),'NOT_FOUND');
    await rejects(createCase(env,steps[1],{handoff:{journey:randomUUID(),eventId}}),'NOT_FOUND');
    for(const who of [steps[1].desk,...OUTSIDERS])await rejects(readCase(env,steps[0],upstream,who),['NOT_FOUND','PERMISSION_DENIED']);
    await rejects(env.f.call(steps[1].desk,'lifecycleAdvance',{id:upstream,revision:1,stage:steps[0].d.stages[1].id,note:'越権'}),'NOT_FOUND');
    for(const who of OUTSIDERS)await rejects(env.f.call(who,'controlRead',{id:journey,purpose:'summary'}),['NOT_FOUND','PERMISSION_DENIED']);
    const bound=await createCase(env,steps[1],{handoff:{journey,eventId}});
    await rejects(createCase(env,steps[1],{handoff:{journey,eventId}}),'CONFLICT');
    for(const who of [steps[0].desk,steps[2].desk,...OUTSIDERS])await rejects(readCase(env,steps[1],bound,who),['NOT_FOUND','PERMISSION_DENIED']);
   });
   await t.test(`${name} persistence the journey, bindings and histories survive kernel restarts and replays`,async()=>{
    const journey=await startJourney(env,flow,steps),cases=[await createCase(env,steps[0])];await complete(env,steps[0],cases[0]);
    const eventId=await offer(env,flow,journey,steps[0],steps[1],cases[0],1);await accept(env,journey,steps[1],eventId);
    env.restart();
    const key=randomUUID(),id=randomUUID();await createCase(env,steps[1],{handoff:{journey,eventId},id,key});await createCase(env,steps[1],{handoff:{journey,eventId},id,key});
    const before=await readCase(env,steps[1],id);env.restart();const after=await readCase(env,steps[1],id);
    assert.deepEqual(after.handoff,before.handoff);assert.deepEqual(after.history,before.history);assert.equal(after.revision,before.revision);
    assert.equal(before.history.filter(h=>h.event==='HANDOFF_BOUND').length,1,'a replayed create binds once');
    const j=await env.f.call(steps[0].desk,'controlRead',{id:journey,purpose:'summary'});assert.equal(j.data.steps.length,1);
   });
   await t.test(`${name} failure-recovery lost acknowledgements, aborted bindings and cancelled journeys leave no duplicate or orphan`,async()=>{
    const i=steps.findIndex((s,n)=>n>0&&s.d.stages.some(x=>x.kind==='effect'));assert.ok(i>0,'the flow has a downstream external effect');
    const journey=await startJourney(env,flow,steps),cases=[await createCase(env,steps[0])];await complete(env,steps[0],cases[0]);
    for(let n=1;n<i;n++){const {id}=await handOn(env,flow,steps,journey,cases,n);cases.push(id);await complete(env,steps[n],id);}
    const eventId=await offer(env,flow,journey,steps[i-1],steps[i],cases[i-1],i);await accept(env,journey,steps[i],eventId);
    // A binding aborted before its audit record commits is retried with the same key and binds once.
    const key=randomUUID(),id=randomUUID();env.inject('enterprise-before-audit');
    await rejects(createCase(env,steps[i],{handoff:{journey,eventId},id,key}),'UNAVAILABLE');await rejects(readCase(env,steps[i],id),'NOT_FOUND');
    await createCase(env,steps[i],{handoff:{journey,eventId},id,key});
    const se=stepEnv(env,steps[i]),effect=steps[i].d.stages.find(s=>s.kind==='effect');
    await walk(se,id,{until:effect.id});await perform(se,id,{dispatch:false});
    env.effects.fault('lost-ack');assert.equal((await env.f.kernel.enterpriseLifecycleWork(env.f.credentials[WORKER],{id,stage:effect.id,mode:'dispatch'})).state,'UNKNOWN');
    assert.equal((await env.f.kernel.enterpriseLifecycleWork(env.f.credentials[WORKER],{id,stage:effect.id,mode:'reconcile'})).state,'ACCEPTED');
    const operationId=(await readCase(env,steps[i],id)).effects.find(e=>e.stage===effect.id).operationId;
    assert.equal((await env.effects.ledger()).filter(r=>r.id===operationId)[0].applications,1);
    await complete(env,steps[i],id);
    // A cancelled journey cannot start further work downstream.
    const other=await startJourney(env,flow,steps),upstream=await createCase(env,steps[0]);await complete(env,steps[0],upstream);
    const pending=await offer(env,flow,other,steps[0],steps[1],upstream,1);await accept(env,other,steps[1],pending);
    await env.f.call(steps[0].desk,'journeyCancel',{id:other});
    const orphan=randomUUID();await rejects(createCase(env,steps[1],{handoff:{journey:other,eventId:pending},id:orphan}),'INVALID_STATE');await rejects(readCase(env,steps[1],orphan),'NOT_FOUND');
   });
  }finally{await env.close();}
 });
}
