// Shared executable contract for declarative lifecycle use cases.
// Every use case runs against real PostgreSQL, the real Kernel enterprise command
// path (Action/Audit/Journal) and an independent reference ledger for effects.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {startCluster,enterpriseFixture,scope as baseScope} from '../../scripts/enterprise/fixture.mjs';
import {referenceEffects} from '../../scripts/enterprise/reference/effects.mjs';
import {SyntheticPort} from '../../src/enterprise/worker.mjs';
import {lifecycleDefinitions,systemSample} from '../../src/enterprise/lifecycle.mjs';
import {Kernel} from '../../src/kernel.mjs';
import {digest} from '../../src/contracts.mjs';
import {createHash} from 'node:crypto';
import {RecoveryJournal} from '../../src/adapters/journal.mjs';

const backlog=JSON.parse(readFileSync(new URL('../../work/enterprise/backlog.json',import.meta.url))).items;
export const PERFORMERS=['manager','reviewer','publisher'];
export const CREATOR='agent',OUTSIDER='operator',WORKER='publisher';
const FUTURE='2099-12-31T00:00:00Z',PAST='2000-01-01T00:00:00Z';

export function definitionFor(issueId){
 const d=[...lifecycleDefinitions.values()].find(x=>x.issueId===issueId);assert.ok(d,'missing lifecycle definition '+issueId);return d;
}
export function originalAcceptance(issueId){
 const item=backlog.find(x=>x.id===issueId);assert.ok(item,'missing backlog item '+issueId);
 // Two backlog templates: the uniform department use cases and the earlier back-office/IR/HR/executive cases.
 const flow=item.acceptance.map(x=>x.match(/^(.*) を合成データの実画面\/APIから完走する。$/)?.[1]??x.match(/^(.*)を画面\/APIからsyntheticデータで完走する$/)?.[1]).find(Boolean);
 const counter=item.acceptance.map(x=>x.match(/^反例: (.*) を再現し、拒否\/検出\/是正を確認する。$/)?.[1]??x.match(/^(.*)を反例として検査する$/)?.[1]?.split('。')[0]).find(Boolean);
 return {item,stages:flow?.split('→')??null,counterexamples:counter?.split('・')??null,inputBinding:item.acceptance.includes('テスト結果を現行入力hashと独立レビューに結び付ける')};
}
const controls=(d,type)=>d.controls.filter(c=>c.type===type);
async function code(promise){try{await promise;}catch(error){return error.code;}assert.fail('expected rejection');}
export async function rejects(promise,codes){const value=await code(promise);assert.ok([codes].flat().includes(value),`expected ${[codes].flat().join('|')}, got ${value}`);return value;}

export async function lifecycleEnvironment(d){
 let point=null;
 const fault=async name=>{if(name===point){point=null;const error=new Error('injected '+name);error.code='UNAVAILABLE';throw error;}};
 const cluster=await startCluster();let f,effects;
 try{
  const scopes=['CONFIDENTIAL','STRICT','RESTRICTED'].map(classification=>({...baseScope,classification}));
  f=await enterpriseFixture(cluster,{fault,enterpriseScopes:scopes});
  effects=await referenceEffects(cluster);
  f.kernel.lifecyclePort=new SyntheticPort(effects.url);
  const env={cluster,f,effects,d,scope:scopes.find(s=>s.classification===d.governance.classification),inject(name){point=name;},
   async close(){await effects.close();await f.close();await cluster.close();},
   restart(){const previous=f.kernel;f.kernel=new Kernel(f.state,new RecoveryJournal(f.journal.path),{fault});f.kernel.lifecyclePort=new SyntheticPort(effects.url);for(const key of ['proposalPort','documentScanner','controlPorts','connections'])if(previous[key]!==undefined)f.kernel[key]=previous[key];f.call=(who,operation,body={},key=randomUUID())=>f.kernel.enterprise(f.credentials[who],{operation,body,key});}};
  await seedRoles(env);
  for(const c of controls(d,'consent'))for(const s of [d.fixture.attributes[c.subjectAttribute]].flat().filter(Boolean))await consent(env,s,c.purpose,'GRANTED');
  for(const c of controls(d,'qualification'))for(const who of PERFORMERS)await qualify(env,who,c.qualification,FUTURE);
  return env;
 }catch(error){await effects?.close();await f?.close();await cluster.close();throw error;}
}
export const startRoles=d=>d.stages[0].roles??[];
export const performerRoles=d=>[...new Set([...d.stages.slice(1).flatMap(s=>s.roles??[]),...controls(d,'splitThreshold').map(c=>c.role),'owner'])];
// The registrar is never the subject: self-registration is rejected (segregation of duties).
export const registrar=who=>who==='publisher'?'manager':'publisher';
export async function setRoles(env,who,roles){await env.f.call(registrar(who),'lifecycleRegister',{kind:'role',key:who,data:{roles}});}
async function seedRoles(env){for(const who of PERFORMERS)await setRoles(env,who,performerRoles(env.d));await setRoles(env,CREATOR,startRoles(env.d));}
export const consent=(env,subject,purpose,state)=>env.f.call('publisher','lifecycleRegister',{kind:'consent',key:subject+':'+purpose,data:{subject,purpose,state}});
export const qualify=(env,principal,qualification,expires)=>env.f.call(registrar(principal),'lifecycleRegister',{kind:'qualification',key:principal+':'+qualification,data:{principal,qualification,expires}});

export function attributes(d,id,overrides={}){
 const a=structuredClone(d.fixture.attributes);
 for(const u of controls(d,'unique'))for(const name of u.attributes)if(typeof a[name]==='string')a[name]=a[name]+'-'+id.slice(0,8);
 const merged={...a,...overrides};
 for(const s of controls(d,'systemSample'))if(!(s.sample in overrides))merged[s.sample]=systemSample(merged[s.population]??[],s.size,id);
 return merged;
}
export async function create(env,{id=randomUUID(),attributes:attrs,overrides={},title,content,as=CREATOR}={}){
 const d=env.d;
 const body={id,definition:d.id,scope:env.scope,title:title??`${d.title}（合成案件 ${id.slice(0,8)}）`,content:content??`${d.title}の合成データです。実在の人物・企業・取引ではありません。`,attributes:attrs??attributes(d,id,overrides)};
 await env.f.call(as,'lifecycleCreate',body);return id;
}
export const purpose=d=>d.governance.purpose;
export const read=(env,id,who='manager')=>env.f.call(who,'lifecycleRead',{id,purpose:purpose(env.d)});

// Actors who may perform `stage` without violating role, segregation or conflict rules.
export function eligible(env,x,stage,{avoid=[]}={}){
 const d=env.d;const excluded=new Set(avoid);
 for(const c of controls(d,'segregation'))if(c.stages.includes(stage.id)){
  for(const y of x.completed)if(c.stages.includes(y.stage)&&y.stage!==stage.id)excluded.add(y.actor);
  for(const v of x.approvals)if(c.stages.includes(v.stage)&&v.stage!==stage.id)excluded.add(v.actor);
 }
 for(const c of controls(d,'conflict'))if(c.stages.includes(stage.id))for(const s of x.attributes[c.attribute]??[])excluded.add(s);
 for(const c of controls(d,'verifiedChange'))if(c.verify===stage.id)for(const y of x.completed)excluded.add(y.actor);
 for(const v of x.approvals)if(v.stage===stage.id&&v.current)excluded.add(v.actor);
 return PERFORMERS.filter(w=>!excluded.has(w));
}
const needsEvidence=(d,stage)=>controls(d,'evidenceRequired').some(c=>c.stage===stage.id);
// A different, still valid value of the attribute's type (dates stay dates).
export function changed(d,name,value){const type=d.attributes[name]?.type;
 if(type==='date'){const other='2001-02-03T00:00:00Z';return value===other?'2002-03-04T00:00:00Z':other;}
 return typeof value==='number'?value+1:Array.isArray(value)?[...value,'changed-value']:typeof value==='boolean'?!value:String(value??'')+'-changed';}
export async function perform(env,id,{avoid=[],actor,evidence,dispatch=true}={}){
 const d=env.d,x=await read(env,id),stage=d.stages.find(s=>s.id===x.stage.id);
 if(stage.kind==='approval'){
  const actors=actor?[actor]:eligible(env,x,stage,{avoid}).slice(0,stage.quorum-x.approvals.filter(v=>v.stage===stage.id&&v.current&&v.decision==='APPROVE').length);
  assert.ok(actors.length,`no eligible approver for ${stage.id}`);
  for(const who of actors){const cur=await read(env,id);await env.f.call(who,'lifecycleApprove',{id,revision:cur.revision,stage:stage.id,decision:'APPROVE'});}
  return read(env,id);
 }
 if(stage.kind==='start'){await env.f.call(CREATOR,'lifecycleAdvance',{id,revision:x.revision,stage:stage.id,note:'再提出'});return read(env,id);}
 const who=actor??eligible(env,x,stage,{avoid})[0];assert.ok(who,`no eligible actor for ${stage.id}`);
 const body={id,revision:x.revision,stage:stage.id,note:`${stage.label}を完了（合成データ）`};
 if(evidence??needsEvidence(d,stage))body.evidence=[{source:`synthetic://${d.issueId}/${id}/${stage.id}`,label:`${stage.label}の根拠`}];
 await env.f.call(who,'lifecycleAdvance',body);
 if(stage.kind==='effect'&&dispatch){const r=await env.f.kernel.enterpriseLifecycleWork(env.f.credentials[WORKER],{id,stage:stage.id,mode:'dispatch'});assert.equal(r.state,'ACCEPTED');}
 return read(env,id);
}
// Advance until `until` is the current stage (not performed), or the case ends.
export async function walk(env,id,{until=null,avoid=[]}={}){
 for(let i=0;i<30;i++){const x=await read(env,id);if(x.status!=='ACTIVE'||until&&x.stage.id===until)return x;await perform(env,id,{avoid});}
 assert.fail('lifecycle did not finish');
}
const stageAfter=(d,stageId)=>d.stages[d.stages.findIndex(s=>s.id===stageId)+1]?.id??null;
const firstOf=(d,ids)=>d.stages.find(s=>ids.includes(s.id)).id;
const lastOf=(d,ids)=>[...d.stages].reverse().find(s=>ids.includes(s.id)).id;
async function unchanged(env,id,before){const after=await read(env,id);assert.equal(after.revision,before.revision);assert.equal(after.status,before.status);assert.equal(after.stage?.id,before.stage?.id);}
async function absent(env,id){await rejects(read(env,id),'NOT_FOUND');}

// One scenario per control type: reproduce the counterexample, verify it is
// rejected or detected without side effects, then show the corrected path.
export const scenarios={
 async approvedVersion(env,c){
  const d=env.d,id=await create(env);let x=await walk(env,id,{until:c.effect});
  await rejects(env.f.call(PERFORMERS[0],'lifecycleAdvance',{id,revision:x.revision,stage:x.stage.id,note:'承認後の改変',content:'未承認の改変版'}),['PERMISSION_DENIED','STALE_APPROVAL']);await unchanged(env,id,x);
  const original=x.content;
  await env.f.owner.query("UPDATE enterprise_lifecycle SET data=jsonb_set(data,'{content}',to_jsonb($2::text)) WHERE id=$1",[id,'承認後に直接改変された未承認版']);
  x=await read(env,id);const before=(await env.effects.ledger()).length;
  await rejects(env.f.call(eligible(env,x,d.stages.find(s=>s.id===c.effect))[0],'lifecycleAdvance',{id,revision:x.revision,stage:c.effect,note:'未承認版の送信試行'}),'STALE_APPROVAL');
  assert.equal((await env.effects.ledger()).length,before,'unapproved version reached the reference system');
  await env.f.owner.query("UPDATE enterprise_lifecycle SET data=jsonb_set(data,'{content}',to_jsonb($2::text)) WHERE id=$1",[id,original]);
  x=await perform(env,id);assert.ok(x.effects.some(e=>e.stage===c.effect&&e.state==='ACCEPTED'));
  const sent=(await env.effects.ledger()).find(r=>r.id===x.effects.find(e=>e.stage===c.effect).operationId);assert.equal(sent.payload.payload.title,x.title);
 },
 async embargo(env,c){
  const d=env.d,title=`解禁前の件名 ${randomUUID()}`,id=await create(env,{title});const x=await walk(env,id,{until:c.until});
  const hidden=await read(env,id,OUTSIDER);assert.equal(hidden.embargoed,true);assert.equal(hidden.title,null);assert.equal(hidden.content,null);assert.ok(!JSON.stringify(hidden).includes(title));
  const listed=await env.f.call(OUTSIDER,'lifecycleList',{definition:d.id,purpose:purpose(d)});assert.ok(!JSON.stringify(listed).includes(title));
  await rejects(env.f.call(OUTSIDER,'lifecycleAdvance',{id,revision:x.revision,stage:x.stage.id,note:'早期公開'}),['PERMISSION_DENIED','INVALID_STATE']);
  await perform(env,id);const after=await read(env,id,OUTSIDER);
  if(c.permanent){assert.equal(after.embargoed,true);assert.equal(after.title,null);return;}
  assert.equal(after.embargoed,false);assert.equal(after.title,title);
 },
 async notBefore(env,c){
  const d=env.d,id=await create(env,{overrides:{[c.attribute]:FUTURE}});const x=await walk(env,id,{until:firstOf(d,c.stages)});
  await rejects(perform(env,id),'INVALID_STATE');await unchanged(env,id,x);
  const fixed=await create(env,{overrides:{[c.attribute]:PAST}});const y=await walk(env,fixed,{until:firstOf(d,c.stages)});const z=await perform(env,fixed);assert.ok(z.revision>y.revision);
 },
 async deadline(env,c){return scenarios.validity(env,c);},
 async validity(env,c){
  const d=env.d,stage=firstOf(d,c.stages);
  if(stage===d.stages[0].id){const id=randomUUID();await rejects(create(env,{id,overrides:{[c.attribute]:PAST}}),'INVALID_STATE');await absent(env,id);}
  else{const id=await create(env,{overrides:{[c.attribute]:PAST}});const x=await walk(env,id,{until:stage});await rejects(perform(env,id),'INVALID_STATE');await unchanged(env,id,x);}
  const fixed=await create(env,{overrides:{[c.attribute]:FUTURE}});await walk(env,fixed,{until:stageAfter(d,stage)});
 },
 async audience(env,c){
  const id=randomUUID();await rejects(create(env,{id,overrides:{[c.attribute]:[...c.allowed.slice(0,1),'unapproved-audience']}}),'PERMISSION_DENIED');await absent(env,id);
  const fixed=await create(env,{overrides:{[c.attribute]:c.allowed.slice(0,1)}});assert.equal((await read(env,fixed)).status,'ACTIVE');
 },
 async immutableAfter(env,c){
  const d=env.d,id=await create(env),next=stageAfter(d,c.stage);const x=next?await walk(env,id,{until:next}):await walk(env,id);
  if(x.status!=='ACTIVE'){await rejects(env.f.call(PERFORMERS[0],'lifecycleAdvance',{id,revision:x.revision,stage:d.stages.at(-1).id,note:'締め後改変',content:'改変'}),'INVALID_STATE');return;}
  const change=c.attributes?{attributes:Object.fromEntries(c.attributes.map(a=>[a,changed(d,a,x.attributes[a])]))}:{content:'確定後の改変'};
  await rejects(env.f.call(eligible(env,x,d.stages.find(s=>s.id===x.stage.id))[0],'lifecycleAdvance',{id,revision:x.revision,stage:x.stage.id,note:'確定後の改変',...change}),['INVALID_STATE','PERMISSION_DENIED']);
  const y=await read(env,id);assert.equal(y.revision,x.revision);assert.equal(y.content,x.content);assert.deepEqual(y.attributes,x.attributes);
 },
 async evidenceRequired(env,c){
  const id=await create(env);const x=await walk(env,id,{until:c.stage});
  await rejects(perform(env,id,{evidence:false}),'INVALID_ARGUMENT');await unchanged(env,id,x);
  const y=await perform(env,id,{evidence:true});assert.ok(y.completed.find(z=>z.stage===c.stage).evidence.length);
 },
 async segregation(env,c){
  const d=env.d,target=lastOf(d,c.stages),id=await create(env);const x=await walk(env,id,{until:target});
  const prior=[...x.completed.filter(y=>c.stages.includes(y.stage)&&y.stage!==target).map(y=>y.actor),...x.approvals.filter(v=>c.stages.includes(v.stage)&&v.stage!==target).map(v=>v.actor)];
  const offender=prior.find(a=>PERFORMERS.includes(a))??CREATOR;
  if(offender===CREATOR)await setRoles(env,CREATOR,[...new Set([...startRoles(d),...performerRoles(d)])]);
  try{const stage=d.stages.find(s=>s.id===target);await rejects(stage.kind==='approval'?env.f.call(offender,'lifecycleApprove',{id,revision:x.revision,stage:target,decision:'APPROVE'}):perform(env,id,{actor:offender}),'PERMISSION_DENIED');}
  finally{await setRoles(env,CREATOR,startRoles(d));}
  await unchanged(env,id,x);const y=await perform(env,id);assert.ok(y.revision>x.revision);
 },
 async limit(env,c){
  const d=env.d,max=c.max??d.fixture.attributes[c.limitAttribute],id=randomUUID();
  await rejects(create(env,{id,overrides:{[c.attribute]:max+1}}),'INVALID_STATE');await absent(env,id);
  const fixed=await create(env,{overrides:{[c.attribute]:max}});assert.equal((await read(env,fixed)).status,'ACTIVE');
 },
 async unique(env,c){
  const d=env.d,first=randomUUID(),second=randomUUID(),attrs=attributes(d,first);
  await create(env,{id:first,attributes:attrs});
  await rejects(create(env,{id:second,attributes:{...attributes(d,second),...Object.fromEntries(c.attributes.map(a=>[a,attrs[a]]))}}),'CONFLICT');await absent(env,second);
  if(c.includeCompleted){await walk(env,first);await rejects(create(env,{id:second,attributes:{...attributes(d,second),...Object.fromEntries(c.attributes.map(a=>[a,attrs[a]]))}}),'CONFLICT');await absent(env,second);await create(env);return;}
  const x=await read(env,first);await env.f.call(CREATOR,'lifecycleCancel',{id:first,revision:x.revision,reason:'重複のため取消'});
  await create(env,{id:second,attributes:{...attributes(d,second),...Object.fromEntries(c.attributes.map(a=>[a,attrs[a]]))}});assert.equal((await read(env,second)).status,'ACTIVE');
 },
 async consent(env,c){
  const d=env.d,subject=`synthetic-subject-${randomUUID().slice(0,8)}`,stage=firstOf(d,c.stages);
  await consent(env,subject,c.purpose,'GRANTED');
  const value=Array.isArray(d.fixture.attributes[c.subjectAttribute])?[subject]:subject;
  if(stage===d.stages[0].id){
   await consent(env,subject,c.purpose,'WITHDRAWN');const id=randomUUID();await rejects(create(env,{id,overrides:{[c.subjectAttribute]:value}}),'PERMISSION_DENIED');await absent(env,id);
   await consent(env,subject,c.purpose,'GRANTED');await create(env,{id,overrides:{[c.subjectAttribute]:value}});return;
  }
  const id=await create(env,{overrides:{[c.subjectAttribute]:value}});const x=await walk(env,id,{until:stage});
  await consent(env,subject,c.purpose,'WITHDRAWN');await rejects(perform(env,id),'PERMISSION_DENIED');await unchanged(env,id,x);
  await consent(env,subject,c.purpose,'GRANTED');const y=await perform(env,id);assert.ok(y.revision>x.revision);
 },
 async boundary(env,c){
  const d=env.d,owner=d.fixture.attributes[c.ownerAttribute],id=randomUUID();
  await rejects(create(env,{id,overrides:{[c.attribute]:[`${owner}:record-1`,`another-owner:record-9`]}}),'PERMISSION_DENIED');await absent(env,id);
  await create(env,{overrides:{[c.attribute]:[`${owner}:record-1`]}});
 },
 async qualification(env,c){
  const id=await create(env);const x=await walk(env,id,{until:c.stage});const who=eligible(env,x,env.d.stages.find(s=>s.id===c.stage))[0];
  await qualify(env,who,c.qualification,PAST);await rejects(perform(env,id,{actor:who}),'PERMISSION_DENIED');await unchanged(env,id,x);
  await qualify(env,who,c.qualification,FUTURE);const y=await perform(env,id,{actor:who});assert.ok(y.revision>x.revision);
 },
 async identityVerified(env,c){
  const d=env.d,protectedStage=firstOf(d,c.stages),id=await create(env);
  await setRoles(env,CREATOR,[...new Set([...startRoles(d),...performerRoles(d)])]);
  try{await walk(env,id,{until:c.verify});await perform(env,id,{actor:CREATOR});}finally{await setRoles(env,CREATOR,startRoles(d));}
  const x=await walk(env,id,{until:protectedStage});await rejects(perform(env,id),'INVALID_STATE');await unchanged(env,id,x);
  const fixed=await create(env);await walk(env,fixed,{until:stageAfter(d,protectedStage)});
 },
 async conflict(env,c){
  // The related party is neither the default reader (manager) nor the worker (publisher), so an information wall does not block the walk.
  const d=env.d,stage=firstOf(d,c.stages),related=PERFORMERS[1],id=await create(env,{overrides:{[c.attribute]:[related]}});
  const x=await walk(env,id,{until:stage,avoid:[related]});const s=d.stages.find(y=>y.id===stage);
  // Behind an information wall the related party cannot even see the case (NOT_FOUND).
  await rejects(s.kind==='approval'?env.f.call(related,'lifecycleApprove',{id,revision:x.revision,stage,decision:'APPROVE'}):perform(env,id,{actor:related}),c.hideFromRelated?'NOT_FOUND':'PERMISSION_DENIED');
  await unchanged(env,id,x);const y=await perform(env,id,{avoid:[related]});assert.ok(y.revision>x.revision);
  if(c.hideFromRelated){await rejects(read(env,id,related),'NOT_FOUND');assert.ok(!JSON.stringify(await env.f.call(related,'lifecycleList',{definition:d.id,purpose:purpose(d)})).includes(id));}
 },
 async splitThreshold(env,c){
  const d=env.d,part=Math.floor(c.threshold/2)+1;await create(env,{overrides:{[c.attribute]:part}});
  const id=await create(env,{overrides:{[c.attribute]:part}});const x=await walk(env,id,{until:c.approval});const who=eligible(env,x,d.stages.find(s=>s.id===c.approval))[0];
  await setRoles(env,who,performerRoles(d).filter(r=>r!==c.role));
  try{await rejects(env.f.call(who,'lifecycleApprove',{id,revision:x.revision,stage:c.approval,decision:'APPROVE'}),'PERMISSION_DENIED');}finally{await setRoles(env,who,performerRoles(d));}
  await unchanged(env,id,x);await env.f.call(who,'lifecycleApprove',{id,revision:x.revision,stage:c.approval,decision:'APPROVE'});
 },
 async jurisdiction(env,c){
  const id=randomUUID();await rejects(create(env,{id,overrides:{[c.attribute]:'ZZ'}}),'PERMISSION_DENIED');await absent(env,id);
  if(c.allowedAttribute){const other=randomUUID();await rejects(create(env,{id:other,overrides:{[c.allowedAttribute]:[]}}),'PERMISSION_DENIED');await absent(env,other);}
  await create(env);
 },
 async verifiedChange(env,c){
  const d=env.d,editStage=d.stages.slice(0,d.stages.findIndex(s=>s.id===c.verify)).reverse().find(s=>s.edit);assert.ok(editStage,'verifiedChange requires an editable stage before verification');
  const id=await create(env);let x=await walk(env,id,{until:editStage.id});const editor=eligible(env,x,editStage)[0];
  await env.f.call(editor,'lifecycleAdvance',{id,revision:x.revision,stage:editStage.id,note:'登録値の変更',attributes:{[c.attribute]:changed(d,c.attribute,x.attributes[c.attribute])}});
  x=await walk(env,id,{until:c.verify,avoid:[editor]});
  await setRoles(env,CREATOR,[...new Set([...startRoles(d),...performerRoles(d)])]);
  try{await rejects(perform(env,id,{actor:editor}),'PERMISSION_DENIED');await rejects(perform(env,id,{actor:CREATOR}),'PERMISSION_DENIED');}finally{await setRoles(env,CREATOR,startRoles(d));}
  await unchanged(env,id,x);const verifier=eligible(env,x,d.stages.find(s=>s.id===c.verify))[0];assert.ok(verifier,'no independent verifier');const y=await perform(env,id,{actor:verifier});assert.ok(y.revision>x.revision);
 },
 async downgrade(env,c){
  const d=env.d,high=c.order.at(-1),low=c.order[0],id=await create(env,{overrides:{[c.attribute]:high}});const x=await read(env,id);
  await rejects(env.f.call(PERFORMERS[0],'lifecycleAdvance',{id,revision:x.revision,stage:x.stage.id,note:'格下げ',attributes:{[c.attribute]:low}}),['PERMISSION_DENIED','INVALID_STATE']);await unchanged(env,id,x);
  const y=await walk(env,id,{until:c.stage});const who=eligible(env,y,d.stages.find(s=>s.id===c.stage))[0];
  await env.f.call(who,'lifecycleAdvance',{id,revision:y.revision,stage:c.stage,note:'承認権限者による根拠付き再評価',evidence:[{source:`synthetic://${d.issueId}/${id}/reassessment`,label:'再評価根拠'}],attributes:{[c.attribute]:low}});
  assert.equal((await read(env,id)).attributes[c.attribute],low);
 },
 async redaction(env,c){
  const id=randomUUID();await rejects(create(env,{id,content:`合成本文 ${c.example}`}),'INVALID_ARGUMENT');await absent(env,id);
  const fixed=await create(env);assert.ok(!JSON.stringify(await read(env,fixed)).includes(c.example));
 },
 async purpose(env,c){
  const id=await create(env);await rejects(env.f.call('manager','lifecycleRead',{id}),'PERMISSION_DENIED');await rejects(env.f.call('manager','lifecycleRead',{id,purpose:'unrelated-purpose'}),'PERMISSION_DENIED');
  assert.equal((await env.f.call('manager','lifecycleRead',{id,purpose:c.allowed[0]})).id,id);
 },
 async minimumGroup(env,c){
  const d=env.d,attribute=c.attribute,big=`group-${randomUUID().slice(0,6)}`,small=`group-${randomUUID().slice(0,6)}`;
  for(let i=0;i<c.k;i++)await create(env,{overrides:{[attribute]:big}});await create(env,{overrides:{[attribute]:small}});
  const report=await env.f.call('manager','lifecycleReport',{definition:d.id,groupBy:attribute,purpose:purpose(d)});
  assert.ok(report.groups.some(g=>g.value===big&&g.count>=c.k));assert.ok(!JSON.stringify(report).includes(small));assert.ok(report.suppressedGroups>=1);
 },
 async grantWhileActive(env,c){
  const d=env.d,subject=`synthetic-grantee-${randomUUID().slice(0,6)}`,id=await create(env,{overrides:{[c.attribute]:[subject]}});
  await walk(env,id,{until:stageAfter(d,c.from)});assert.equal((await env.f.call('manager','lifecycleAccess',{id,subject})).allowed,true);
  if(c.until){const z=await walk(env,id,{until:stageAfter(d,c.until)});assert.equal((await env.f.call('manager','lifecycleAccess',{id,subject})).allowed,false);if(z.status!=='ACTIVE')return;}
  const x=await read(env,id);if(x.status==='ACTIVE')await env.f.call(CREATOR,'lifecycleCancel',{id,revision:x.revision,reason:'終了'});
  assert.equal((await env.f.call('manager','lifecycleAccess',{id,subject})).allowed,false);
 },
 async match(env,c){
  const d=env.d,id=randomUUID(),right=d.fixture.attributes[c.right];
  await rejects(create(env,{id,overrides:{[c.left]:changed(d,c.left,right)}}),'INVALID_ARGUMENT');await absent(env,id);await create(env);
 },
 async sum(env,c){
  const d=env.d,id=randomUUID();await rejects(create(env,{id,overrides:{[c.total]:(d.fixture.attributes[c.total]??0)+1}}),'INVALID_ARGUMENT');await absent(env,id);await create(env);
 },
 async prohibited(env,c){
  const d=env.d,id=randomUUID(),value=Array.isArray(d.fixture.attributes[c.attribute])?[c.values[0]]:c.values[0];
  await rejects(create(env,{id,overrides:{[c.attribute]:value}}),'PERMISSION_DENIED');await absent(env,id);await create(env);
 },
 async systemSample(env,c){
  const d=env.d,id=randomUUID(),population=d.fixture.attributes[c.population],chosen=systemSample(population,c.size,id);
  let picked=[...population].sort().slice(0,c.size);if(JSON.stringify(picked)===JSON.stringify(chosen))picked=[...population].sort().slice(-c.size);
  if(c.stage===d.stages[0].id){await rejects(create(env,{id,overrides:{[c.sample]:picked}}),'INVALID_ARGUMENT');await absent(env,id);await create(env);return;}
  const x=await create(env,{id,overrides:{[c.sample]:picked}}).then(()=>walk(env,id,{until:c.stage}));await rejects(perform(env,id),'INVALID_ARGUMENT');await unchanged(env,id,x);
  const fixed=await create(env);await walk(env,fixed,{until:stageAfter(d,c.stage)});
 },
 async subset(env,c){
  const d=env.d,id=randomUUID(),of=d.fixture.attributes[c.of]??[],value=Array.isArray(d.fixture.attributes[c.attribute])?[...[of].flat().slice(0,1),'not-in-list']:'not-in-list';
  await rejects(create(env,{id,overrides:{[c.attribute]:value}}),'INVALID_ARGUMENT');await absent(env,id);await create(env);
 },
 async concurrency(env){
  const d=env.d,id=await create(env),x=await read(env,id),stage=d.stages.find(s=>s.id===x.stage.id);
  // Two people act on the same revision at once: exactly one wins, the other gets CONFLICT.
  const actors=eligible(env,x,stage).slice(0,2);assert.equal(actors.length,2,'concurrency needs two eligible actors at the first stage');
  const call=who=>stage.kind==='approval'?env.f.call(who,'lifecycleApprove',{id,revision:x.revision,stage:stage.id,decision:'APPROVE'})
   :env.f.call(who,'lifecycleAdvance',{id,revision:x.revision,stage:stage.id,note:'同時操作',...(needsEvidence(d,stage)?{evidence:[{source:'synthetic://race',label:'根拠'}]}:{})});
  const results=await Promise.allSettled(actors.map(call));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.deepEqual(results.filter(r=>r.status==='rejected').map(r=>r.reason.code),['CONFLICT']);
  assert.equal((await read(env,id)).revision,x.revision+1);
  // A case cannot be cancelled while its external effect is pending; the send is completed or reconciled first.
  const effect=d.stages.find(s=>s.kind==='effect');if(!effect)return;
  const y=await create(env);await walk(env,y,{until:effect.id});await perform(env,y,{dispatch:false});const z=await read(env,y);
  await rejects(env.f.call(CREATOR,'lifecycleCancel',{id:y,revision:z.revision,reason:'送信中の取消'}),'INVALID_STATE');
  assert.equal((await env.f.kernel.enterpriseLifecycleWork(env.f.credentials[WORKER],{id:y,stage:effect.id,mode:'dispatch'})).state,'ACCEPTED');
 },
 async terminal(env){
  const d=env.d,id=await create(env);const x=await walk(env,id);assert.equal(x.status,'COMPLETED');
  await rejects(env.f.call(PERFORMERS[0],'lifecycleAdvance',{id,revision:x.revision,stage:d.stages.at(-1).id,note:'終了後の操作'}),'INVALID_STATE');
  await rejects(env.f.call(CREATOR,'lifecycleCancel',{id,revision:x.revision,reason:'終了後'}),'INVALID_STATE');
  for(const e of x.effects)await rejects(env.f.kernel.enterpriseLifecycleWork(env.f.credentials[WORKER],{id,stage:e.stage,mode:'dispatch'}),'INVALID_STATE');
  const cancelled=await create(env);const y=await read(env,cancelled);await env.f.call(CREATOR,'lifecycleCancel',{id:cancelled,revision:y.revision,reason:'中止'});
  await rejects(perform(env,cancelled),'INVALID_STATE');
 }
};

export function lifecycleContractSuite(issueId){
 const d=definitionFor(issueId),original=originalAcceptance(issueId);
 test(`${issueId} lifecycle contract`,async t=>{
  const env=await lifecycleEnvironment(d);
  try{
   await t.test(`${issueId} AC-01 ${d.stages.map(s=>s.label).join('→')} completes with synthetic data through the API`,async t=>{
    if(original.stages)assert.deepEqual(d.stages.map(s=>s.label),original.stages,'stages differ from the original acceptance criterion');
    await t.test(`positive ${issueId} full lifecycle with persisted history and reference effects`,async()=>{
     const id=await create(env);const x=await walk(env,id);assert.equal(x.status,'COMPLETED');assert.ok(x.stages.every(s=>s.completed));
     const ledger=await env.effects.ledger();
     assert.equal(x.effects.length,d.stages.filter(s=>s.kind==='effect').length);
     for(const e of x.effects){assert.equal(e.state,'ACCEPTED');const row=ledger.find(r=>r.id===e.operationId);assert.ok(row,'effect missing in reference ledger');assert.equal(row.applications,1);assert.equal(row.payload.aggregateId,id);}
     assert.ok(x.history.length>=d.stages.length);
    });
   });
   for(const c of d.controls)await t.test(`${issueId} AC-02 counterexample ${c.counterexample} (${c.type}) is rejected, detected and corrected`,async()=>{
    if(original.counterexamples)assert.ok(d.controls.some(x=>x.counterexample===c.counterexample));
    await scenarios[c.type](env,c);
   });
   await t.test(`${issueId} AC-03 governance definitions and current evidence are recorded`,async()=>{
    if(original.counterexamples)for(const name of original.counterexamples)assert.ok(d.controls.some(c=>c.counterexample===name),`counterexample not covered: ${name}`);
    const g=d.governance;for(const key of ['owner','assignee','classification','purpose','retention','externalEffect','cancellation','recovery'])assert.ok(String(g[key]).length>0,key);
    assert.ok(g.approvers.length&&g.jurisdiction.length);
    const listed=(await env.f.call('manager','lifecycleDefinitions',{issueId})).definitions;assert.equal(listed.length,1);assert.deepEqual(listed[0].governance,g);
    const id=await create(env);await perform(env,id);
    const audit=(await env.f.owner.query("SELECT record FROM audit WHERE record->>'objectId'=$1 ORDER BY sequence",[id])).rows.map(r=>r.record);
    assert.ok(audit.some(r=>r.kind==='EnterpriseCommand'&&r.operation==='lifecycleCreate'));assert.ok(audit.some(r=>r.kind==='EnterpriseCommand'&&r.operation!=='lifecycleCreate'));
    assert.ok(env.f.journal.records().some(r=>r.operationKind==='lifecycle-version'&&r.id===id));
   });
   if(original.inputBinding)await t.test(`${issueId} AC-04 test results are bound to the current input hashes`,async t=>{
    const root=new URL('../../',import.meta.url),files=[`config/enterprise/lifecycles/${issueId}.json`,'src/enterprise/lifecycle.mjs','src/enterprise/lifecycle-worker.mjs','src/enterprise/lifecycle-ui.mjs','tests/enterprise/lifecycle-harness.mjs','tests/enterprise/lifecycle-browser-harness.mjs',`tests/enterprise/${issueId}.test.mjs`,`tests/enterprise/${issueId}.browser.test.mjs`];
    const hashes=Object.fromEntries(files.map(f=>[f,createHash('sha256').update(readFileSync(new URL(f,root))).digest('hex')]));
    const served=(await env.f.call('manager','lifecycleDefinitions',{issueId})).definitions[0];
    assert.equal(served.digest,digest(JSON.parse(readFileSync(new URL(files[0],root),'utf8'))),'running definition differs from the file under test');
    t.diagnostic('input-sha256 '+JSON.stringify(hashes));
   });
   await t.test(`negative-authorization ${issueId} other department, tenant, classification and role boundaries`,async()=>{
    const title=`機密件名 ${randomUUID()}`,id=await create(env,{title});const x=await read(env,id);
    for(const who of ['other','tenant2','reader'])await rejects(env.f.call(who,'lifecycleRead',{id,purpose:purpose(d)}),'NOT_FOUND');
    for(const who of ['other','reader']){const list=await env.f.call(who,'lifecycleList',{definition:d.id,purpose:purpose(d)});assert.ok(!JSON.stringify(list).includes(title));}
    await rejects(env.f.call('other','lifecycleAdvance',{id,revision:x.revision,stage:x.stage.id,note:'越境'}),'NOT_FOUND');
    await rejects(env.f.call('manager','get',{id}),'NOT_FOUND');
    const stage=d.stages.find(s=>s.id===x.stage.id);
    if(stage.roles?.length&&stage.kind!=='approval')await rejects(env.f.call(OUTSIDER,'lifecycleAdvance',{id,revision:x.revision,stage:stage.id,note:'権限外'}),'PERMISSION_DENIED');
    const approval=d.stages.find(s=>s.kind==='approval');
    if(approval){const y=await walk(env,id,{until:approval.id});await setRoles(env,CREATOR,[...new Set([...startRoles(d),...performerRoles(d)])]);
     try{await rejects(env.f.call(CREATOR,'lifecycleApprove',{id,revision:y.revision,stage:approval.id,decision:'APPROVE'}),'PERMISSION_DENIED');}finally{await setRoles(env,CREATOR,startRoles(d));}}
    await unchanged(env,id,await read(env,id));
   });
   await t.test(`persistence ${issueId} committed lifecycle survives a Kernel restart and continues`,async()=>{
    const id=await create(env);await perform(env,id);const before=await read(env,id);
    env.restart();const after=await read(env,id);assert.equal(after.revision,before.revision);assert.deepEqual(after.history,before.history);
    const row=(await env.f.owner.query('SELECT revision,data FROM enterprise_lifecycle WHERE id=$1',[id])).rows[0];assert.equal(row.revision,before.revision);
    assert.equal((await walk(env,id)).status,'COMPLETED');
   });
   await t.test(`failure-recovery ${issueId} aborted commands, lost acknowledgements and absent deliveries recover without duplicates`,async()=>{
    for(const point of ['enterprise-after-action','enterprise-before-audit']){
     const id=await create(env);const x=await read(env,id),stage=d.stages.find(s=>s.id===x.stage.id),key=randomUUID();
     const body=stage.kind==='approval'?['lifecycleApprove',{id,revision:x.revision,stage:stage.id,decision:'APPROVE'}]:['lifecycleAdvance',{id,revision:x.revision,stage:stage.id,note:'障害後の再試行',...(needsEvidence(d,stage)?{evidence:[{source:'synthetic://retry',label:'根拠'}]}:{})}];
     const who=eligible(env,x,stage)[0];
     env.inject(point);await rejects(env.f.kernel.enterprise(env.f.credentials[who],{operation:body[0],body:body[1],key}),'UNAVAILABLE');await unchanged(env,id,x);
     await env.f.kernel.enterprise(env.f.credentials[who],{operation:body[0],body:body[1],key});await env.f.kernel.enterprise(env.f.credentials[who],{operation:body[0],body:body[1],key});
     assert.equal((await read(env,id)).revision,x.revision+1);
    }
    const effect=d.stages.find(s=>s.kind==='effect');if(!effect)return;
    const id=await create(env);await walk(env,id,{until:effect.id});await perform(env,id,{dispatch:false});
    env.effects.fault('lost-ack');const lost=await env.f.kernel.enterpriseLifecycleWork(env.f.credentials[WORKER],{id,stage:effect.id,mode:'dispatch'});assert.equal(lost.state,'UNKNOWN');
    await rejects(env.f.kernel.enterpriseLifecycleWork(env.f.credentials[WORKER],{id,stage:effect.id,mode:'dispatch'}),'INVALID_STATE');
    const reconciled=await env.f.kernel.enterpriseLifecycleWork(env.f.credentials[WORKER],{id,stage:effect.id,mode:'reconcile'});assert.equal(reconciled.state,'ACCEPTED');
    const operationId=(await read(env,id)).effects.find(e=>e.stage===effect.id).operationId;assert.equal((await env.effects.ledger()).filter(r=>r.id===operationId)[0].applications,1);
    const absentId=await create(env);await walk(env,absentId,{until:effect.id});await perform(env,absentId,{dispatch:false});
    env.inject('lifecycle-before-send');assert.equal((await env.f.kernel.enterpriseLifecycleWork(env.f.credentials[WORKER],{id:absentId,stage:effect.id,mode:'dispatch'})).state,'UNKNOWN');
    assert.equal((await env.f.kernel.enterpriseLifecycleWork(env.f.credentials[WORKER],{id:absentId,stage:effect.id,mode:'reconcile'})).state,'READY');
    assert.equal((await env.f.kernel.enterpriseLifecycleWork(env.f.credentials[WORKER],{id:absentId,stage:effect.id,mode:'dispatch'})).state,'ACCEPTED');
   });
  }finally{await env.close();}
 });
}
