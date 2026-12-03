// External effect worker for declarative lifecycles. Mirrors control-worker.mjs:
// intent (UNKNOWN, journal witness) -> one request to the reference system -> receipt.
import {fail,digest,exact,tokenDigest} from '../contracts.mjs';
import {budget} from '../budget.mjs';
import {EnterpriseRepository} from '../adapters/enterprise.mjs';
import {authority} from './security.mjs';
import {checkAuthorityRecovery,checkCredentialRecovery} from './authority-recovery.mjs';
import {SyntheticPort} from './worker.mjs';
import {load,enforce,save,binding,nextStage} from './lifecycle.mjs';

// External effect worker: intent (UNKNOWN) -> one request to the reference system -> receipt.
// Reconcile observes the same operation id; it never sends a second payload.
export async function lifecycleWork(k,credential,b){
 exact(b,['id','stage','mode']);if(!['dispatch','reconcile'].includes(b.mode))fail('INVALID_ARGUMENT');
 let ctx;
 try{return await k.state.admission(async()=>{
  const tx=fn=>k.state.transaction(async u=>{
   const r=new EnterpriseRepository(u);if(!credential||typeof credential.token!=='string')fail('PERMISSION_DENIED');checkCredentialRecovery(k,tokenDigest(credential.token));const p=await u.identity(credential.token);if(!p)fail('PERMISSION_DENIED');await checkAuthorityRecovery(k,r,p.tenant);
   ctx=await authority(u,r,credential,b.mode==='dispatch'?'worker':'recovery');
   const {o,x,d}=await load(k,r,ctx,b.id);const e=await r.one('SELECT * FROM enterprise_lifecycle_effects WHERE tenant=$1 AND id=$2 AND stage=$3 FOR UPDATE',[ctx.tenant,x.id,b.stage]);if(!e)fail('NOT_FOUND');
   const out=await u.outbox(e.operation_id,true);if(!out||digest(out.event)!==out.digest||out.digest!==e.digest||digest(e.event)!==e.digest)fail('INCONSISTENT_STATE');
   const port=k.lifecyclePort;if(!(port instanceof SyntheticPort))fail('UNAVAILABLE');
   const stage=d.stages[x.data.stageIndex];
   if(b.mode==='dispatch'){
    if(x.data.status!=='ACTIVE'||stage?.id!==b.stage)fail('INVALID_STATE',{control:'terminal'});
    if(e.event.bindingDigest!==binding(x.data))fail('STALE_APPROVAL');
    await enforce(k,r,ctx,d,x,'effect',{stage});
   }
   return fn(u,r,o,x,d,e,port);
  });
  const prepared=await tx(async(u,r,o,x,d,e)=>{
   // A delivery intent newer than any confirmed absence means the SQL row may be older than the send.
   const marks=k.journal.records().filter(z=>['lifecycle-delivery','lifecycle-absent'].includes(z.operationKind)&&z.operationId===e.operation_id);
   const pending=marks.at(-1)?.operationKind==='lifecycle-delivery';
   if(b.mode==='dispatch'&&(e.state!=='READY'||pending))fail(e.state==='READY'?'RECOVERING':'INVALID_STATE');
   if(b.mode==='reconcile'&&e.state!=='UNKNOWN')fail('INVALID_STATE');
   k.journal.append({operationKind:'lifecycle-delivery',tenant:ctx.tenant,operationId:e.operation_id,recordDigest:e.digest,mode:b.mode});
   await r.query("UPDATE enterprise_lifecycle_effects SET state='UNKNOWN' WHERE tenant=$1 AND id=$2 AND stage=$3",[ctx.tenant,x.id,b.stage]);await r.query("UPDATE outbox SET state='UNKNOWN' WHERE operation_id=$1",[e.operation_id]);
   await u.audit({kind:'LifecycleExternalIntent',resource:{namespace:'enterprise-case',tenant:ctx.tenant,kind:'LifecycleCase',id:x.id},operationId:e.operation_id,actor:ctx.actor,mode:b.mode});
   return {digest:e.digest,operationId:e.operation_id};
  });
  try{
   await k.fault('lifecycle-before-send');
   return await tx(async(u,r,o,x,d,e,port)=>{
    if(e.digest!==prepared.digest||e.state!=='UNKNOWN')fail('INCONSISTENT_STATE');
    const receipt=b.mode==='dispatch'?await port.apply(e.operation_id,e.event):await port.observe(e.operation_id);
    if(receipt.operationId!==e.operation_id||!['SUCCEEDED','ABSENT'].includes(receipt.state))fail('INCONSISTENT_STATE');
    if(receipt.state==='ABSENT'){
     if(b.mode==='dispatch')fail('INCONSISTENT_STATE');
     // The reference confirms the operation never arrived; the same operation id may be sent again.
     k.journal.append({operationKind:'lifecycle-absent',tenant:ctx.tenant,operationId:e.operation_id,recordDigest:e.digest});
     await r.query("UPDATE enterprise_lifecycle_effects SET state='READY' WHERE tenant=$1 AND id=$2 AND stage=$3",[ctx.tenant,x.id,b.stage]);await r.query("UPDATE outbox SET state='PENDING' WHERE operation_id=$1",[e.operation_id]);
     await u.audit({kind:'LifecycleExternalAbsent',resource:{namespace:'enterprise-case',tenant:ctx.tenant,kind:'LifecycleCase',id:x.id},operationId:e.operation_id,actor:ctx.actor});
     return {id:x.id,stage:b.stage,state:'READY',observation:'ABSENT'};
    }
    await r.query("UPDATE enterprise_lifecycle_effects SET state='ACCEPTED',receipt=$4 WHERE tenant=$1 AND id=$2 AND stage=$3",[ctx.tenant,x.id,b.stage,JSON.stringify(receipt)]);await r.query("UPDATE outbox SET state='SUCCEEDED' WHERE operation_id=$1",[e.operation_id]);
    if(x.data.status==='ACTIVE'&&d.stages[x.data.stageIndex]?.id===b.stage){
     x.data.completed.push({stage:b.stage,actor:ctx.actor,subject:ctx.subject,at:new Date(k.clock()).toISOString(),note:'外部連携先が受理',evidence:[{source:'reference:'+e.operation_id,label:'receipt'}]});nextStage(d,x);
     if(x.data.stageIndex>=d.stages.length)x.data.status='COMPLETED';
     await save(k,r,u,ctx,x,o,e.action_id,{event:'EFFECT_ACCEPTED',stage:b.stage,operationId:e.operation_id},{witness:false});
    }
    await u.audit({kind:'LifecycleExternalObserved',resource:{namespace:'enterprise-case',tenant:ctx.tenant,kind:'LifecycleCase',id:x.id},operationId:e.operation_id,actor:ctx.actor,state:'ACCEPTED',receiptDigest:digest(receipt)});
    return {id:x.id,stage:b.stage,state:'ACCEPTED',operationId:e.operation_id};
   });
  }catch(error){await k.state.transaction(u=>u.audit({kind:'LifecycleExternalUncertain',operationId:prepared.operationId,objectId:b.id,code:error.code??'UNAVAILABLE'}));return {id:b.id,stage:b.stage,state:'UNKNOWN',code:error.code??'UNAVAILABLE'};}
 },budget());}catch(error){return k.reject(error,'enterprise:lifecycleWork',ctx);}
}
