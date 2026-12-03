import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {createProviderQuota} from '../../scripts/native-controls/provider-quota.mjs';
import {provisionQuotaHeadAt,readAnchoredQuotaAt,reserveAnchoredQuotaAt} from '../../scripts/native-controls/quota-head.mjs';
import {freshRuntimeSources} from '../../scripts/native-controls/fresh-runtime.mjs';
function fixture(t){
 const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'provider-quota-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const n of ['claims','head'])fs.mkdirSync(join(root,n),{mode:0o700});
 const binding={executionId:'provider-test',profileSha256:'a'.repeat(64)},genesis={profileSha256:binding.profileSha256},external=join(root,'external');
 provisionQuotaHeadAt(external,genesis);const args=[external,genesis,join(root,'claims'),join(root,'head'),binding];
 let phase=1;const read=()=>readAnchoredQuotaAt(...args);
 return {root,read,phase:v=>phase=v,quota:createProviderQuota({context:()=>({iteration:1,phase}),read,reserve:c=>reserveAnchoredQuotaAt(...args,c)})};
}
test('SDK failures before spawn consume attempts and preserve phase2 and phase3 grants',t=>{
 const f=fixture(t);for(let i=0;i<4;i++){f.quota.begin();f.quota.end();}
 assert.equal(f.read().sequence,4);assert.throws(()=>f.quota.begin(),/attempts exhausted/);
 f.phase(2);for(let i=0;i<3;i++){f.quota.begin();f.quota.spawn();f.quota.end();}
 assert.equal(f.read().sequence,7);assert.throws(()=>f.quota.begin(),/attempts exhausted/);
 f.phase(3);f.quota.begin();f.quota.spawn();f.quota.end();assert.equal(f.read().sequence,8);
 assert.throws(()=>f.quota.begin(),/attempts exhausted/);
});
test('one SDK spawn reuses its grant; additional and non-SDK spawns are charged',t=>{
 const f=fixture(t);f.quota.begin();f.quota.spawn();assert.equal(f.read().sequence,1);
 f.quota.spawn();assert.equal(f.read().sequence,2);f.quota.end();
 f.quota.spawn();assert.equal(f.read().sequence,3);f.quota.begin();f.quota.spawn();f.quota.end();
 assert.equal(f.read().sequence,4);assert.throws(()=>f.quota.spawn(),/attempts exhausted/);
});
test('concurrent or interrupted SDK attempt and phase change refuse without a new grant',t=>{
 const f=fixture(t);f.quota.begin();assert.throws(()=>f.quota.begin(),/concurrent or interrupted/);
 f.phase(2);assert.throws(()=>f.quota.spawn(),/phase changed/);assert.equal(f.read().sequence,1);
});
test('actual patched Codex client retry loop cannot construct a fifth SDK attempt',async t=>{
 const f=fixture(t),adapter=join(f.root,'adapter.mjs');
 fs.writeFileSync(adapter,'let q;export const install=x=>q=x;export const quotaBeginProviderAttempt=()=>q.begin();export const quotaEndProviderAttempt=()=>q.end();');
 (await import(pathToFileURL(adapter))).install(f.quota);
 const base=fs.realpathSync(new URL('../../node_modules/takt/dist/infra/codex',import.meta.url));
 const source=freshRuntimeSources()['dist/infra/codex/client.js'].replace(/(from\s+|import\s+)(['"])(\.{1,2}\/[^'"]+)\2/g,(_,prefix,quote,path)=>
  prefix+quote+(path.endsWith('/occurrence-quota.mjs')?pathToFileURL(adapter).href:pathToFileURL(resolve(base,path)).href)+quote);
 const file=join(f.root,'client.mjs');fs.writeFileSync(file,source);
 const {CodexClient}=await import(pathToFileURL(file));
 let constructed=0;class TestSDK {
  constructor(){constructed++;}
  startThread(){return {runStreamed:async()=>({events:(async function*(){yield {type:'turn.failed',error:{message:'network error'}};})()})};}
 }
 const client=new CodexClient();client.waitForRetryDelay=async()=>{};
 await assert.rejects(()=>client.callWithSdk('test','synthetic quota probe',{cwd:f.root,model:'gpt-6-astra',reasoningEffort:'high',fastMode:true},TestSDK),/attempts exhausted/);
 assert.equal(constructed,4);assert.equal(f.read().sequence,4);assert(f.read().claims.every(c=>c.source==='sdk'));
});
