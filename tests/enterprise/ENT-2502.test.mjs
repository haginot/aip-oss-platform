import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {informationEnvironment,createUnit,read,transition,rejects,announcement,OWNER,APPROVER,NONMEMBER,WORKER} from './information-harness.mjs';

// ENT-2502: per-use decisions by participation, barrier, entity, item, purpose, destination and version.
const decideFor=(env,who,id,action,purpose,destination,items)=>env.f.call(who,'infoDecide',{id,action,purpose,destination,...(items?{items}:{})});
const derive=(env,who,sources,{purpose='board-report',destination='internal',kind='summary'}={})=>env.f.call(who,'infoDerive',{id:'artifact-'+randomUUID().slice(0,8),kind,scope:env.scope,sources,purpose,destination});
const distribute=(env,who,artifact,destination)=>env.f.call(who,'infoDistribute',{id:'dist-'+randomUUID().slice(0,8),artifact,destination});
const work=(env,id,mode='dispatch')=>env.f.kernel.enterpriseInformationWork(env.f.credentials[WORKER],{id,mode});

test('ENT-2502 dynamic use decisions contract',async t=>{
 const env=await informationEnvironment();
 try{
  await t.test('ENT-2502 AC-01 decisions combine participation, barrier, entity, item permission, purpose, destination and version',async t=>{
   await t.test('positive ENT-2502 a participant may use internal items for a declared purpose',async()=>{
    const x=await createUnit(env);assert.deepEqual(await decideFor(env,OWNER,x.id,'generate','board-report','internal'),{allowed:true,reasons:[]});
    assert.ok((await decideFor(env,OWNER,x.id,'generate','marketing','internal')).reasons.includes('PURPOSE'));
    await rejects(decideFor(env,NONMEMBER,x.id,'read','board-report','internal'),'NOT_FOUND');
    await env.f.owner.query("UPDATE enterprise_grants SET fields='[\"PUBLIC\",\"INTERNAL\",\"CONFIDENTIAL\"]' WHERE principal=$1",[APPROVER]);
    try{assert.ok((await decideFor(env,APPROVER,x.id,'read','board-report','internal',['dealValue'])).reasons.includes('ITEM_CLASSIFICATION'));
     assert.ok(!('dealValue' in (await read(env,x.id,APPROVER)).items));}
    finally{await env.f.owner.query("UPDATE enterprise_grants SET fields='[\"PUBLIC\",\"INTERNAL\",\"CONFIDENTIAL\",\"STRICT\",\"RESTRICTED\"]' WHERE principal=$1",[APPROVER]);}
   });
  });
  await t.test('ENT-2502 AC-02 internal visibility never admits public use; derived outputs inherit constraints and lineage; only published items become public facts',async()=>{
   const x=await createUnit(env);
   assert.ok((await decideFor(env,OWNER,x.id,'generate','board-report','public-presentation',['rationale'])).reasons.includes('ITEM_NOT_PUBLISHED'));
   await rejects(derive(env,OWNER,[{unit:x.id,items:['rationale']}],{destination:'public-presentation',kind:'presentation'}),'PERMISSION_DENIED');
   const summary=await derive(env,OWNER,[{unit:x.id,items:['rationale','dealValue']}]);assert.equal(summary.classification,'RESTRICTED');assert.deepEqual(summary.lineage[0].items,['rationale','dealValue']);
   await transition(env,x.id,'ANNOUNCEMENT_PLANNED');await transition(env,x.id,'ANNOUNCED',{publication:announcement(['announcementSummary'])});
   assert.equal((await decideFor(env,OWNER,x.id,'distribute','public-disclosure','public-presentation',['announcementSummary'])).allowed,true);
   const denied=await decideFor(env,OWNER,x.id,'distribute','public-disclosure','public-presentation',['announcementSummary','dealValue']);assert.ok(denied.reasons.includes('ITEM_NOT_PUBLISHED'));
   const outside=await read(env,x.id,NONMEMBER);assert.deepEqual(Object.keys(outside.items),['announcementSummary']);assert.equal(outside.title,null);
   const deck=await derive(env,OWNER,[{unit:x.id,items:['announcementSummary']}],{purpose:'public-disclosure',destination:'public-presentation',kind:'presentation'});assert.equal(deck.lineage[0].published,true);
  });
  await t.test('ENT-2502 AC-03 current authority and state are re-checked at generation, send and retry; cancel and send order is defined; sent content is recorded for correction',async()=>{
   const x=await createUnit(env);await transition(env,x.id,'ANNOUNCEMENT_PLANNED');await transition(env,x.id,'ANNOUNCED',{publication:announcement(['announcementSummary'])});
   const deck=await derive(env,OWNER,[{unit:x.id,items:['announcementSummary']}],{purpose:'public-disclosure',destination:'public-presentation',kind:'presentation'});
   // Withdrawal between request and send blocks the send.
   const blocked=await distribute(env,OWNER,deck.id,'external');await transition(env,x.id,'WITHDRAWN');
   const sent=(await env.effects.ledger()).length;assert.equal((await work(env,blocked.id)).state,'BLOCKED');assert.equal((await env.effects.ledger()).length,sent);
   // Cancel before the send intent wins.
   const y=await createUnit(env);await transition(env,y.id,'ANNOUNCEMENT_PLANNED');await transition(env,y.id,'ANNOUNCED',{publication:announcement(['announcementSummary'])});
   const deck2=await derive(env,OWNER,[{unit:y.id,items:['announcementSummary']}],{purpose:'public-disclosure',destination:'public-presentation',kind:'presentation'});
   const cancelled=await distribute(env,OWNER,deck2.id,'external');assert.equal((await env.f.call(OWNER,'infoDistributionCancel',{id:cancelled.id,reason:'差替え'})).state,'CANCELLED');await rejects(work(env,cancelled.id),'INVALID_STATE');
   // After the send, cancel and correction cannot hide the delivery.
   const delivered=await distribute(env,OWNER,deck2.id,'external');assert.equal((await work(env,delivered.id)).state,'ACCEPTED');
   await transition(env,y.id,'CORRECTED',{items:{announcementSummary:{label:'公表概要',value:'訂正後の合成概要',classification:'CONFIDENTIAL',published:true}}});
   assert.equal((await env.f.owner.query('SELECT state FROM enterprise_info_distributions WHERE id=$1',[delivered.id])).rows[0].state,'CORRECTION_REQUIRED');
   // Revoked requester authority stops a retry.
   const z=await createUnit(env);await transition(env,z.id,'ANNOUNCEMENT_PLANNED');await transition(env,z.id,'ANNOUNCED',{publication:announcement(['announcementSummary'])});
   const deck3=await derive(env,OWNER,[{unit:z.id,items:['announcementSummary']}],{purpose:'public-disclosure',destination:'public-presentation',kind:'presentation'});
   const retry=await distribute(env,OWNER,deck3.id,'external');await env.f.owner.query("UPDATE enterprise_grants SET revision=revision+1 WHERE principal=$1",[OWNER]);
   await rejects(work(env,retry.id),'STALE_APPROVAL');
  });
  await t.test('ENT-2502 AC-04 past-time analysis uses current access; denials do not reveal unknown cases',async()=>{
   const x=await createUnit(env);await env.f.call(OWNER,'infoMember',{id:x.id,principal:NONMEMBER,present:true});
   assert.equal((await env.f.call(NONMEMBER,'infoAsOf',{id:x.id,validAt:new Date().toISOString(),knownAt:new Date().toISOString()})).state,'CONSIDERING');
   await env.f.call(OWNER,'infoMember',{id:x.id,principal:NONMEMBER,present:false});
   await rejects(env.f.call(NONMEMBER,'infoAsOf',{id:x.id,validAt:new Date().toISOString(),knownAt:new Date().toISOString()}),'NOT_FOUND');
   assert.equal(await rejects(decideFor(env,NONMEMBER,x.id,'read','board-report','internal'),'NOT_FOUND'),await rejects(decideFor(env,NONMEMBER,'unit-missing-0000','read','board-report','internal'),'NOT_FOUND'));
   const audit=(await env.f.owner.query("SELECT record FROM audit WHERE record->>'kind'='EnterpriseRejected' OR record->>'code'='NOT_FOUND' ORDER BY sequence DESC LIMIT 5")).rows;assert.ok(audit.length>=1,'denials are audited');
   const terminated=await createUnit(env);await transition(env,terminated.id,'TERMINATED');assert.ok((await decideFor(env,OWNER,terminated.id,'generate','forecast','internal')).reasons.includes('TERMINATED_NOT_PLANNABLE'));
   assert.equal((await decideFor(env,OWNER,terminated.id,'read','board-report','internal')).allowed,true);
  });
  await t.test('negative-authorization ENT-2502 artifacts are re-decided for the current reader',async()=>{
   const x=await createUnit(env);const summary=await derive(env,OWNER,[{unit:x.id,items:['rationale']}]);
   assert.ok((await env.f.call(OWNER,'infoArtifactRead',{id:summary.id})).usable);
   const outsider=await env.f.call(NONMEMBER,'infoArtifactRead',{id:summary.id});assert.equal(outsider.usable,false);assert.equal(outsider.content,null);
   await rejects(env.f.call('other','infoArtifactRead',{id:summary.id}),'NOT_FOUND');
  });
  await t.test('persistence ENT-2502 distributions and artifacts survive a restart',async()=>{
   const x=await createUnit(env);await transition(env,x.id,'ANNOUNCEMENT_PLANNED');await transition(env,x.id,'ANNOUNCED',{publication:announcement(['announcementSummary'])});
   const deck=await derive(env,OWNER,[{unit:x.id,items:['announcementSummary']}],{purpose:'public-disclosure',destination:'public-presentation',kind:'presentation'});const d=await distribute(env,OWNER,deck.id,'external');
   env.restart();assert.equal((await work(env,d.id)).state,'ACCEPTED');
  });
  await t.test('failure-recovery ENT-2502 lost acknowledgement is reconciled without a second delivery',async()=>{
   const x=await createUnit(env);await transition(env,x.id,'ANNOUNCEMENT_PLANNED');await transition(env,x.id,'ANNOUNCED',{publication:announcement(['announcementSummary'])});
   const deck=await derive(env,OWNER,[{unit:x.id,items:['announcementSummary']}],{purpose:'public-disclosure',destination:'public-presentation',kind:'presentation'});const d=await distribute(env,OWNER,deck.id,'external');
   env.effects.fault('lost-ack');assert.equal((await work(env,d.id)).state,'UNKNOWN');await rejects(work(env,d.id),'INVALID_STATE');
   assert.equal((await work(env,d.id,'reconcile')).state,'ACCEPTED');assert.equal((await env.effects.ledger()).filter(r=>r.id===d.operationId)[0].applications,1);
  });
 }finally{await env.close();}
});
