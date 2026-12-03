// Shared setup for the information state suites (ENT-2501..2506).
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {startCluster,enterpriseFixture,scope as baseScope} from '../../scripts/enterprise/fixture.mjs';
import {referenceEffects} from '../../scripts/enterprise/reference/effects.mjs';
import {SyntheticPort} from '../../src/enterprise/worker.mjs';
import {Kernel} from '../../src/kernel.mjs';
import {RecoveryJournal} from '../../src/adapters/journal.mjs';

// owner: manager (unit owner and member); approver: publisher (info-approver, made a member);
// same-department non-member: reviewer; other department: other; classification-limited: reader.
export const OWNER='manager',APPROVER='publisher',NONMEMBER='reviewer',WORKER='publisher';
export const FUTURE='2099-12-31T00:00:00.000Z';
export const minutesAgo=n=>new Date(Date.now()-n*60000).toISOString();
export async function code(promise){try{await promise;}catch(error){return error.code;}assert.fail('expected rejection');}
export async function rejects(promise,codes){const value=await code(promise);assert.ok([codes].flat().includes(value),`expected ${[codes].flat().join('|')}, got ${value}`);return value;}

export async function informationEnvironment(){
 let point=null;
 const fault=async name=>{if(name===point){point=null;const error=new Error('injected '+name);error.code='UNAVAILABLE';throw error;}};
 const cluster=await startCluster();let f,effects;
 try{
  const scopes=['CONFIDENTIAL','STRICT','RESTRICTED'].map(classification=>({...baseScope,classification}));
  f=await enterpriseFixture(cluster,{fault,enterpriseScopes:scopes});effects=await referenceEffects(cluster);f.kernel.lifecyclePort=new SyntheticPort(effects.url);
  await f.call('publisher','lifecycleRegister',{kind:'role',key:APPROVER,data:{roles:['info-approver']}});
  const env={cluster,f,effects,scope:scopes[0],inject(name){point=name;},
   restart(){f.kernel=new Kernel(f.state,new RecoveryJournal(f.journal.path),{fault});f.kernel.lifecyclePort=new SyntheticPort(effects.url);f.call=(who,operation,body={},key=randomUUID())=>f.kernel.enterprise(f.credentials[who],{operation,body,key});},
   async close(){await effects.close();await f.close();await cluster.close();}};
  return env;
 }catch(error){await effects?.close();await f?.close();await cluster.close();throw error;}
}
export function unitBody(env,overrides={}){
 const tag=randomUUID().slice(0,8);
 return {id:'unit-'+tag,scope:env.scope,title:`合成M&A案件 Project-${tag}`,caseId:'deal-'+tag,legalEntityId:'synthetic-co',state:'CONSIDERING',
  items:{targetName:{label:'買収対象',value:`合成ターゲット${tag}株式会社`,classification:'RESTRICTED'},dealValue:{label:'取引金額',value:'12000000000',classification:'RESTRICTED'},
   rationale:{label:'目的',value:'合成物流網の強化',classification:'CONFIDENTIAL'},announcementSummary:{label:'公表概要',value:`合成ターゲット${tag}との資本業務提携`,classification:'CONFIDENTIAL'}},
  purposes:['deal-evaluation','forecast','board-report'],validFrom:'2026-11-01T00:00:00.000Z',basis:[{source:'synthetic://board/2026-11',label:'取締役会資料（合成）'}],recheckDue:FUTURE,maxAgeMinutes:60,...overrides};
}
export async function createUnit(env,overrides={}){
 const body=unitBody(env,overrides);const x=await env.f.call(OWNER,'infoCreate',body);
 await env.f.call(OWNER,'infoMember',{id:x.id,principal:APPROVER,present:true});return {...x,body};
}
export const read=(env,id,who=OWNER)=>env.f.call(who,'infoRead',{id});
export async function transition(env,id,to,{publication,items,validFrom=new Date().toISOString(),approve=true}={}){
 const x=await read(env,id);
 let y=await env.f.call(OWNER,'infoTransition',{id,revision:x.revision,to,basis:[{source:`synthetic://basis/${to}`,label:`${to}の根拠`}],validFrom,...(publication?{publication}:{}),...(items?{items}:{})});
 if(y.pending&&approve)y=await env.f.call(APPROVER,'infoApprove',{id,revision:y.revision,decision:'APPROVE'});
 return y;
}
export const announcement=(items)=>({medium:'synthetic-official-site',versionDigest:'a'.repeat(64),items,confirmedAt:new Date().toISOString()});
