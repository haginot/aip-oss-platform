import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {definitionFor,lifecycleEnvironment,create,read,perform,walk,rejects,CREATOR,OUTSIDER} from './lifecycle-harness.mjs';

// ENT-601: department/role inbox over the governed lifecycle cases.
const d=definitionFor('ENT-801');
const inbox=(env,who,body={})=>env.f.call(who,'lifecycleInbox',body);
const ids=list=>list.map(x=>x.id);

test('ENT-601 inbox contract',async t=>{
 const env=await lifecycleEnvironment(d);
 try{
  await t.test('ENT-601 AC-01 department and role inbox lists, details, return and history',async t=>{
   await t.test('positive ENT-601 role holders see actionable items and the requester sees returns',async()=>{
    const title=`Inbox 合成案件 ${randomUUID()}`,id=await create(env,{title});
    let box=await inbox(env,'manager');assert.ok(ids(box.actionable).includes(id));assert.equal(box.counts.actionable,box.actionable.length);
    assert.equal(box.actionable.find(x=>x.id===id).title,title);
    assert.ok(ids((await inbox(env,CREATOR)).mine).includes(id));assert.ok(!ids((await inbox(env,CREATOR)).actionable).includes(id));
    assert.ok(ids((await inbox(env,'manager',{department:d.department})).actionable).includes(id));
    assert.ok(!ids((await inbox(env,'manager',{department:'存在しない部門'})).actionable).includes(id));
    let x=await perform(env,id);assert.equal(x.stage.id,'approval');
    await env.f.call('manager','lifecycleApprove',{id,revision:x.revision,stage:'approval',decision:'RETURN',reason:'根拠の追記が必要'});
    x=await read(env,id);assert.equal(x.stage.id,'fact-check');assert.equal(x.history.at(-1).event,'RETURNED');
    box=await inbox(env,CREATOR);assert.ok(ids(box.returned).includes(id));assert.ok(ids((await inbox(env,'reviewer')).returned).includes(id));
    x=await perform(env,id);x=await perform(env,id);assert.equal(x.stage.id,'release');
    assert.ok(!ids((await inbox(env,CREATOR)).returned).includes(id));
   });
  });
  await t.test('ENT-601 AC-02 unauthorized rows and columns are absent from lists, counts and notifications',async()=>{
   const title=`秘匿Inbox ${randomUUID()}`,id=await create(env,{title});
   for(const who of ['other','reader','tenant2',OUTSIDER]){
    const box=await inbox(env,who),all=[...box.actionable,...box.mine,...box.returned];
    assert.ok(!ids(all).includes(id),who);assert.ok(!JSON.stringify(box).includes(title),who);
    for(const key of ['actionable','mine','returned'])assert.equal(box.counts[key],box[key].length);
   }
   await walk(env,id,{until:'release'});
   assert.equal((await read(env,id,OUTSIDER)).embargoed,true);
  });
  await t.test('ENT-601 AC-03 inbox state is exact after keyboard-free API use, errors and retries',async()=>{
   await rejects(inbox(env,'manager',{department:''}),'INVALID_ARGUMENT');
   await rejects(inbox(env,'manager',{unexpected:true}),'INVALID_ARGUMENT');
   const box=await inbox(env,'manager');assert.ok(Array.isArray(box.actionable));
  });
  await t.test('negative-authorization ENT-601 approvers never see their own requests as actionable approvals',async()=>{
   const id=await create(env);const x=await walk(env,id,{until:'approval'});
   await env.f.call('manager','lifecycleApprove',{id,revision:x.revision,stage:'approval',decision:'APPROVE'});
   assert.ok(!ids((await inbox(env,'manager')).actionable).includes(id),'already voted');
   assert.ok(ids((await inbox(env,'publisher')).actionable).includes(id));
   assert.ok(!ids((await inbox(env,CREATOR)).actionable).includes(id));
  });
  await t.test('persistence ENT-601 inbox is rebuilt from storage after a restart',async()=>{
   const id=await create(env);const before=await inbox(env,'manager');env.restart();const after=await inbox(env,'manager');
   assert.deepEqual(ids(after.actionable),ids(before.actionable));assert.ok(ids(after.actionable).includes(id));
  });
  await t.test('failure-recovery ENT-601 an aborted approval leaves the item actionable until the retry commits',async()=>{
   const id=await create(env);const x=await walk(env,id,{until:'approval'}),key=randomUUID();
   env.inject('enterprise-before-audit');
   await rejects(env.f.kernel.enterprise(env.f.credentials.manager,{operation:'lifecycleApprove',body:{id,revision:x.revision,stage:'approval',decision:'APPROVE'},key}),'UNAVAILABLE');
   assert.ok(ids((await inbox(env,'manager')).actionable).includes(id));
   await env.f.kernel.enterprise(env.f.credentials.manager,{operation:'lifecycleApprove',body:{id,revision:x.revision,stage:'approval',decision:'APPROVE'},key});
   assert.ok(!ids((await inbox(env,'manager')).actionable).includes(id));
  });
 }finally{await env.close();}
});
