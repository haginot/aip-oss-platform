// Distribution worker for information artifacts (ENT-2502/2503). Every send attempt,
// including retries, re-authorizes the original requester with their CURRENT grants
// and re-decides every source unit with its CURRENT state, version and freshness.
import {fail,digest,exact,tokenDigest} from '../contracts.mjs';
import {budget} from '../budget.mjs';
import {EnterpriseRepository} from '../adapters/enterprise.mjs';
import {authority} from './security.mjs';
import {checkAuthorityRecovery,checkCredentialRecovery} from './authority-recovery.mjs';
import {SyntheticPort} from './worker.mjs';
import {decide} from './information-state.mjs';

async function unitFor(r,c,unitId){
 const x=await r.one('SELECT * FROM enterprise_info_units WHERE tenant=$1 AND id=$2',[c.tenant,unitId]);if(!x||!c.scopes.some(s=>digest(s)===digest(x.scope)))return null;
 const label=x.scope.classification;if(!(label==='PUBLIC'||c.fields.includes(label)||label==='STRICT'&&c.fields.includes('RESTRICTED')))return null;
 const member=x.data.owner.subject===c.subject||!!await r.one('SELECT 1 FROM enterprise_info_members WHERE tenant=$1 AND unit=$2 AND principal=$3',[c.tenant,unitId,c.subject]);
 return {x,member};
}
export async function informationWork(k,credential,b){
 exact(b,['id','mode']);if(!['dispatch','reconcile'].includes(b.mode))fail('INVALID_ARGUMENT');let ctx;
 try{return await k.state.admission(async()=>{
  const tx=fn=>k.state.transaction(async u=>{
   const r=new EnterpriseRepository(u);if(!credential||typeof credential.token!=='string')fail('PERMISSION_DENIED');checkCredentialRecovery(k,tokenDigest(credential.token));
   const p=await u.identity(credential.token);if(!p)fail('PERMISSION_DENIED');await checkAuthorityRecovery(k,r,p.tenant);ctx=await authority(u,r,credential,b.mode==='dispatch'?'worker':'recovery');
   const d=await r.one('SELECT * FROM enterprise_info_distributions WHERE tenant=$1 AND id=$2 FOR UPDATE',[ctx.tenant,b.id]);if(!d)fail('NOT_FOUND');
   const a=await r.one('SELECT * FROM enterprise_info_artifacts WHERE tenant=$1 AND id=$2',[ctx.tenant,d.artifact]);
   if(!ctx.scopes.some(s=>digest(s)===digest(a.scope)))fail('NOT_FOUND');
   // The distribution row is the durable send intent (it has no object aggregate for the outbox).
   if(digest(d.data.event)!==d.data.eventDigest)fail('INCONSISTENT_STATE');
   const port=k.lifecyclePort;if(!(port instanceof SyntheticPort))fail('UNAVAILABLE');
   return fn(u,r,d,a,port);
  });
  const prepared=await tx(async(u,r,d,a)=>{
   if(b.mode==='reconcile'){if(d.state!=='UNKNOWN')fail('INVALID_STATE');}
   else{
    if(d.state!=='READY')fail('INVALID_STATE');
    // Re-authorize the requester as of now; revoked or changed grants stop the send.
    const requester=await authority(u,r,null,'action',d.data.requester);
    const reasons=[];
    for(const s of a.data.lineage){
     const loaded=await unitFor(r,requester,s.unit);if(!loaded){reasons.push('NOT_AVAILABLE');continue;}
     if(loaded.x.data.version!==s.version)reasons.push('SOURCE_VERSION_CHANGED');
     reasons.push(...decide(k,requester,loaded.x,loaded.member,{action:'distribute',purpose:a.data.purpose,destination:d.destination,itemKeys:s.items}).reasons);
    }
    if(reasons.length){
     d.data.history.push({at:new Date(k.clock()).toISOString(),actor:ctx.actor,event:'BLOCKED_AT_SEND',reasons:[...new Set(reasons)]});
     await r.query("UPDATE enterprise_info_distributions SET state='BLOCKED',data=$3 WHERE tenant=$1 AND id=$2",[ctx.tenant,d.id,JSON.stringify(d.data)]);
     return {blocked:[...new Set(reasons)]};
    }
   }
   k.journal.append({operationKind:'info-delivery',tenant:ctx.tenant,operationId:d.operation_id,mode:b.mode});
   await r.query("UPDATE enterprise_info_distributions SET state='UNKNOWN' WHERE tenant=$1 AND id=$2",[ctx.tenant,d.id]);
   await u.audit({kind:'InformationExternalIntent',distribution:d.id,operationId:d.operation_id,actor:ctx.actor,mode:b.mode});
   return {operationId:d.operation_id};
  });
  if(prepared.blocked)return {id:b.id,state:'BLOCKED',reasons:prepared.blocked};
  try{
   await k.fault('information-before-send');
   return await tx(async(u,r,d,a,port)=>{
    if(d.state!=='UNKNOWN')fail('INCONSISTENT_STATE');
    const receipt=b.mode==='dispatch'?await port.apply(d.operation_id,d.data.event):await port.observe(d.operation_id);
    if(receipt.operationId!==d.operation_id||!['SUCCEEDED','ABSENT'].includes(receipt.state))fail('INCONSISTENT_STATE');
    if(receipt.state==='ABSENT'){if(b.mode==='dispatch')fail('INCONSISTENT_STATE');await r.query("UPDATE enterprise_info_distributions SET state='READY' WHERE tenant=$1 AND id=$2",[ctx.tenant,d.id]);return {id:d.id,state:'READY',observation:'ABSENT'};}
    // If a source changed while the send was in flight, the delivered content is kept on record and flagged for correction.
    let state='ACCEPTED';
    for(const s of a.data.lineage){const x=await r.one('SELECT data FROM enterprise_info_units WHERE tenant=$1 AND id=$2',[ctx.tenant,s.unit]);if(!x||x.data.version!==s.version)state='CORRECTION_REQUIRED';}
    d.data.history.push({at:new Date(k.clock()).toISOString(),actor:ctx.actor,event:state,receiptDigest:digest(receipt)});
    await r.query('UPDATE enterprise_info_distributions SET state=$3,data=$4 WHERE tenant=$1 AND id=$2',[ctx.tenant,d.id,state,JSON.stringify(d.data)]);
    await u.audit({kind:'InformationExternalObserved',distribution:d.id,operationId:d.operation_id,actor:ctx.actor,state});
    return {id:d.id,state,operationId:d.operation_id};
   });
  }catch(error){await k.state.transaction(u=>u.audit({kind:'InformationExternalUncertain',distribution:b.id,operationId:prepared.operationId,code:error.code??'UNAVAILABLE'}));return {id:b.id,state:'UNKNOWN',code:error.code??'UNAVAILABLE'};}
 },budget());}catch(error){return k.reject(error,'enterprise:informationWork',ctx);}
}
