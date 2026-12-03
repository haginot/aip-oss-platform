import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {hash} from '../../scripts/enterprise/evidence.mjs';
import {encode} from '../../scripts/enterprise/product-transaction.mjs';
import {validateTargetExecution} from '../../scripts/enterprise/target-execution.mjs';
import {encodeRuntimeRecord} from '../../scripts/native-controls/runtime-record.mjs';
import {buildSessionKey} from '../../node_modules/takt/dist/core/workflow/session-key.js';
function fixture(){
 const runtime={packageRoot:'/target',dependencies:[{root:'/target',name:'takt',manifest:{digest:'a'.repeat(64)}}],managedCodex:{directory:'/sdk',manifest:{digest:'b'.repeat(64)}}};
 const manifest={executingRuntime:runtime,runtimeManifestSha256:hash(JSON.stringify(runtime)),upstreamManifestSha256:'c'.repeat(64)};
 const project='/isolated-control',worker={schemaVersion:1,purpose:'CENTRAL_EXECUTION_RUNTIME',stateId:'state',taskId:'task',generation:0,executionId:'execution',runId:'run',project,runtime,global:'/isolated-global',pid:12345,processIdentity:{fixture:true}};
 const start={type:'step_start',step:'inspect',iteration:1,workflow:'provider-control-smoke',stack:[{workflow_ref:'fixture'}],provider:'codex',model:'gpt-6-astra',providerOptions:{codex:{reasoningEffort:'high',fastMode:false}}};
 const key=buildSessionKey({name:'inspect',sessionKey:'actual-smoke-reviewer'},{provider:start.provider,model:start.model});
 const phases=[1,2].map(phase=>({...start,schemaVersion:1,purpose:'ENGINE_PHASE_RESPONSE',phase,status:'done',stateId:worker.stateId,runSlug:'run',executionId:worker.executionId,providerSessionId:'synthetic-session',resumedFrom:phase===2?'synthetic-session':null,sessionKey:key,contentSha256:hash('synthetic observation')}));
 const records=[start,...phases.map(p=>({...start,type:'phase_complete',phase:p.phase,status:'done',content:'synthetic observation'})),{...start,type:'step_complete',status:'done',matchedRuleIndex:0},{type:'workflow_complete'}];
 const values={runtime:encodeRuntimeRecord(worker),registration:{version:2,stateId:'state',canonicalDirectory:project,locationId:hash(project)},tasks:{version:1,tasks:[{taskId:'task',generation:0,runIds:['run'],status:'completed',worktree:false,workflow:start.workflow}]},meta:{workflow:start.workflow,runSlug:'run',status:'completed'},sessions:{provider:'codex',personaSessions:{[key]:'synthetic-session'}},log:records.map(JSON.stringify).join('\n'),phase1:phases[0],phase2:phases[1]};
 const files=new Map(),proof={schemaVersion:1,purpose:'ACTUAL_TARGET_ENGINE_OBSERVATION'};
 function put(k,v){const b=k==='log'?Buffer.from(v):encode(v);files.set(k,b);return {path:k,bytes:b.length,sha256:hash(b)};}
 for(const key of ['runtime','registration','tasks','meta','sessions','log'])proof[key]=put(key,values[key]);
 proof.phases=[put('phase1',values.phase1),put('phase2',values.phase2)];
 return {manifest,proof,files,values,put};
}
const validate=f=>validateTargetExecution(f.proof,f.manifest,p=>f.files.get(p));
test('actual smoke config explicitly selects ordinary Astra/high readonly mode',()=>{
 const source=fs.readFileSync(new URL('../native-controls/real-provider-fixture.mjs',import.meta.url),'utf8');
 const writes=source.split('\n').filter(line=>line.startsWith("put(join(project,'.takt/runtime.yaml'),"));
 assert.equal(writes.length,1);
 let config;
 vm.runInNewContext(writes[0],{project:'/fixture',join:(...parts)=>parts.join('/'),put:(_path,value)=>{config=value;}});
 const profile=config.provider.profiles.critical;
 assert.equal(config.provider.defaults.profile,'critical');
 assert.equal(profile.provider,'codex');assert.equal(profile.model,'gpt-6-astra');
 assert.equal(profile.permission_mode,'readonly');assert.equal(profile.options.reasoning_effort,'high');
 assert.equal(profile.options.fast_mode,false);
});
for(const [label,value] of [['true',true],['absent',undefined],['string false','false'],['zero',0],['null',null]]){
 test(`target protocol rejects fastMode ${label} with rehashed log references`,()=>{
  const f=fixture(),records=f.values.log.split('\n').map(JSON.parse);
  for(const record of records){
   if(!record.providerOptions?.codex)continue;
   if(value===undefined)delete record.providerOptions.codex.fastMode;
   else record.providerOptions.codex.fastMode=value;
  }
  f.proof.log=f.put('log',records.map(JSON.stringify).join('\n'));
  assert.equal(f.proof.log.bytes,f.files.get('log').length);
  assert.equal(f.proof.log.sha256,hash(f.files.get('log')));
  assert.throws(()=>validate(f),error=>error.code==='ERR_ASSERTION'&&error.expected===false&&error.actual===value);
 });
}
test('target protocol binds independent actual engine record and both response phases, not session store alone',()=>{
 assert.equal(validate(fixture()).providerSessionId,'synthetic-session');
 for(const mutate of [
  f=>f.proof.phases.pop(),f=>f.manifest.executingRuntime.managedCodex.manifest.digest='d'.repeat(64),
  f=>{f.values.phase2.executionId='different';f.proof.phases[1]=f.put('phase2',f.values.phase2);},
  f=>{f.values.phase2.resumedFrom='reset';f.proof.phases[1]=f.put('phase2',f.values.phase2);},
  f=>{f.values.meta.status='failed';f.proof.meta=f.put('meta',f.values.meta);},
  f=>{f.values.tasks.tasks.push(f.values.tasks.tasks[0]);f.proof.tasks=f.put('tasks',f.values.tasks);},
  f=>{f.values.sessions.personaSessions={};f.proof.sessions=f.put('sessions',f.values.sessions);}
 ]){const f=fixture();mutate(f);assert.throws(()=>validate(f));}
});
