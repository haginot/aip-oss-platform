import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createTerminalCopy,verifyTerminalPreservation} from '../../scripts/native-controls/terminal-copy.mjs';
import {createQuotaCopy} from '../../scripts/native-controls/quota-copy.mjs';
import {createQuotaObjectStore} from '../../scripts/native-controls/quota-object.mjs';
import {provisionQuotaHeadAt,readAnchoredQuotaAt,reserveAnchoredQuotaAt} from '../../scripts/native-controls/quota-head.mjs';
import {freshRuntimeSources} from '../../scripts/native-controls/fresh-runtime.mjs';
import {readQuotaTerminal} from '../../scripts/enterprise/quota-terminal-reader.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex'),encode=v=>Buffer.from(JSON.stringify(v)+'\n');
const binding={stateId:'s',taskId:'t',generation:1,executionId:'abcdef',runSlug:'run',profileSha256:'a'.repeat(64)};
const input={taskId:'t',generation:1,executionId:'abcdef',ownerToken:'private-owner-token',status:'completed'};
function fixture(t,status='completed'){
 const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'terminal-copy-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const n of ['source','target','claims','head'])fs.mkdirSync(join(root,n),{mode:0o700});
 const external=join(root,'external'),genesis={profileSha256:binding.profileSha256};provisionQuotaHeadAt(external,genesis);
 const args=[external,genesis,join(root,'claims'),join(root,'head'),binding],read=()=>readAnchoredQuotaAt(...args),reserve=c=>reserveAnchoredQuotaAt(...args,c);
 const store=createQuotaObjectStore({read,reserve,authorize:()=>({class:'provider',scope:'public',phase:2,iteration:1})});
 const copyOptions={binding,sourceDirectory:join(root,'source'),target:{directory:join(root,'target'),bytes:2*1024**2},read,reserve,verifyTarget:()=>{}};
 const copy=createQuotaCopy(copyOptions);
 const path=join(root,'central.json'),terminal={taskId:'t',generation:2,status,runIds:['run'],task:'private task text',...(status==='failed'?{failure:{code:'failed',message:'private failure text'}}:{})};
 let commits=0;const repository={state:{stateId:'s'},terminal:async value=>{assert.deepEqual(value,{...input,status});commits++;assert(!fs.existsSync(path),'CAS already committed');fs.writeFileSync(path,JSON.stringify(terminal));return terminal;},readTask:async()=>JSON.parse(fs.readFileSync(path))};
 const options={binding,publish:r=>store.publish(join(root,'source','quota-abcdef-terminal.json'),Buffer.from(JSON.stringify(r)+'\n')),preservation:copy};
 return {root,path,terminal,repository,options,read,args,copyOptions,reopen:()=>createQuotaCopy(copyOptions),commits:()=>commits};
}
test('committed success and failure are preserved through the real reserved copy store',async t=>{
 for(const status of ['completed','failed']){
  const f=fixture(t,status),port=createTerminalCopy(f.options);
  assert.deepEqual(await port.commit(f.repository,{...input,status}),f.terminal);port.assertSuccessorAllowed();
  const record=JSON.parse(fs.readFileSync(join(f.root,'source/quota-abcdef-terminal.json')));
  assert.equal(record.status,status);assert.equal(record.purpose,'COMMITTED_CENTRAL_OUTCOME_NOT_RELEASE');
  assert.equal(record.failureSha256!==null,status==='failed');
  const encoded=JSON.stringify(record);for(const secret of ['private-owner-token','private task text','private failure text'])assert(!encoded.includes(secret));
  assert.equal(fs.readdirSync(join(f.root,'target')).filter(n=>n.startsWith('quota-copy-')&&n.endsWith('-result.json')).length,1);
  assert.equal(f.commits(),1);
 }
});
test('wrong state, task, generation or execution refuses before central mutation',async t=>{
 for(const key of ['stateId','taskId','generation','executionId']){
  const f=fixture(t),port=createTerminalCopy({...f.options,binding:{...binding,[key]:key==='generation'?99:'wrong'}});
  await assert.rejects(port.commit(f.repository,input));assert.equal(f.commits(),0);assert.equal(f.read().claims.length,0);
 }
});
test('CAS refusal, publication failure and copy failure fence successors without rewriting committed outcome',async t=>{
 for(const stage of ['cas','publish','copy']){
  const f=fixture(t),options={...f.options};
  if(stage==='cas')f.repository.terminal=async()=>{throw Error('CAS refusal');};
  else if(stage==='copy')options.preservation={...f.options.preservation,finishTerminal:()=>{throw Error('copy failure');}};
  else options.publish=()=>{throw Error('publish failure');};
  const port=createTerminalCopy(options);await assert.rejects(port.commit(f.repository,input));assert.throws(()=>port.assertSuccessorAllowed());
  if(stage!=='cas')assert.deepEqual(JSON.parse(fs.readFileSync(f.path)),f.terminal);
  assert(!fs.readdirSync(join(f.root,'target')).some(n=>n.endsWith('-result.json')));
 }
});
test('changed central result, draining execution and pending requeue cannot claim terminal preservation',async t=>{
 for(const fault of ['changed','draining','pending','run']){
  const f=fixture(t);
  if(fault==='changed')f.repository.readTask=async()=>({...f.terminal,generation:3});
  if(fault==='draining')f.terminal.drainingExecution={executionId:'abcdef'};
  if(fault==='pending')f.terminal.status='pending';
  if(fault==='run')f.terminal.runIds=['other'];
  const port=createTerminalCopy(f.options);await assert.rejects(port.commit(f.repository,input));assert.throws(()=>port.assertSuccessorAllowed());assert(f.read().claims.length>0);assert.equal(fs.readdirSync(join(f.root,'source')).length,0);
 }
});
test('central change during copy is detected after retained bytes, with no successor permission',async t=>{
 const f=fixture(t),port=createTerminalCopy({...f.options,preservation:{...f.options.preservation,finishTerminal:record=>{f.options.preservation.finishTerminal(record);fs.writeFileSync(f.path,JSON.stringify({...f.terminal,generation:3}));}}});
 await assert.rejects(port.commit(f.repository,input),/during preservation/);assert.throws(()=>port.assertSuccessorAllowed());
 assert.equal(fs.readdirSync(join(f.root,'target')).filter(n=>n.startsWith('quota-copy-')&&n.endsWith('-result.json')).length,1,'actual copy retained, not release approval');
});
test('selected worker wraps both terminal paths and checks preservation before spawning successor',()=>{
 const source=freshRuntimeSources()['dist/features/web-ui/central-worker.js'];
 assert.equal(source.split('await quotaCommitTerminal(repository, {').length,3);
 assert(source.includes('await assertQuotaSuccessorAllowed(repository);\n            await spawnNextCentralTask(repository, options);'));
 assert(!source.includes('await repository.terminal({'));
});
test('a failed preservation cannot be cleared by retrying the worker catch path',async t=>{
 const f=fixture(t);let calls=0;
 const port=createTerminalCopy({...f.options,preservation:{...f.options.preservation,finishTerminal:()=>{calls++;throw Error('copy failed');}}});
 await assert.rejects(port.commit(f.repository,input),/copy failed/);
 await assert.rejects(port.commit(f.repository,input),/already attempted/);
 assert.throws(()=>port.assertSuccessorAllowed());assert.equal(calls,1);assert.equal(f.commits(),1);
 assert.deepEqual(JSON.parse(fs.readFileSync(f.path)),f.terminal);
});
test('reopened preservation verifies exact completed bytes without writing or spending',async t=>{
 const f=fixture(t);await createTerminalCopy(f.options).commit(f.repository,input);
 const before=f.read(),names=fs.readdirSync(join(f.root,'target'));
 const record=await verifyTerminalPreservation(f.repository,binding,f.reopen());
 assert.equal(record.status,'completed');assert.deepEqual(f.read(),before);assert.deepEqual(fs.readdirSync(join(f.root,'target')),names);
 await assert.rejects(createTerminalCopy({...f.options,preservation:f.reopen()}).commit(f.repository,input),/already started/);
 assert.equal(f.commits(),1);assert.deepEqual(f.read(),before);
});
test('readonly verification refuses missing, changed or stale completion without repair',async t=>{
 for(const fault of ['missing','changed','central','source']){
  const f=fixture(t);await createTerminalCopy(f.options).commit(f.repository,input);
  const name=fs.readdirSync(join(f.root,'target')).find(n=>n.startsWith('quota-terminal-')&&n.endsWith('-result.json')),path=join(f.root,'target',name);
  if(fault==='missing')fs.unlinkSync(path);
  if(fault==='changed'){fs.chmodSync(path,0o600);fs.writeFileSync(path,'{}');}
  if(fault==='central')fs.writeFileSync(f.path,JSON.stringify({...f.terminal,generation:3}));
  if(fault==='source'){
   const store=createQuotaObjectStore({read:f.read,reserve:c=>reserveAnchoredQuotaAt(...f.args,c),authorize:()=>({class:'provider',scope:'public',phase:2,iteration:1})});
   store.publish(join(f.root,'source','payload-later.json'),Buffer.from('later'));
  }
  const before=f.read();await assert.rejects(verifyTerminalPreservation(f.repository,binding,f.reopen()));assert.deepEqual(f.read(),before);
 }
});
test('actual death after central commit keeps durable intent and prevents restart from certifying completion',async t=>{
 const f=fixture(t),url=n=>new URL('../../scripts/native-controls/'+n,import.meta.url).href;
 const code=`import fs from 'node:fs';import {createQuotaCopy} from ${JSON.stringify(url('quota-copy.mjs'))};
 import {readAnchoredQuotaAt,reserveAnchoredQuotaAt} from ${JSON.stringify(url('quota-head.mjs'))};
 const args=${JSON.stringify(f.args)};
 const p=createQuotaCopy({binding:${JSON.stringify(binding)},sourceDirectory:${JSON.stringify(f.copyOptions.sourceDirectory)},target:${JSON.stringify(f.copyOptions.target)},read:()=>readAnchoredQuotaAt(...args),reserve:c=>reserveAnchoredQuotaAt(...args,c),verifyTarget:()=>{}});
 p.beginTerminal();fs.writeFileSync(${JSON.stringify(f.path)},${JSON.stringify(JSON.stringify(f.terminal))});process.kill(process.pid,'SIGKILL');`;
 const child=spawnSync(process.execPath,['--input-type=module','-e',code]);assert.equal(child.signal,'SIGKILL',child.stderr.toString());
 const before=f.read();assert.equal(JSON.parse(fs.readFileSync(f.path)).status,'completed');
 await assert.rejects(verifyTerminalPreservation(f.repository,binding,f.reopen()));assert.throws(()=>f.reopen().beginTerminal(),/already started/);
 assert.deepEqual(f.read(),before);
});
test('independent terminal readback uses only its bound reference and copied public closure',async t=>{
 for(const status of ['completed','failed']){
  const f=fixture(t,status);await createTerminalCopy(f.options).commit(f.repository,{...input,status});
  const before=f.read(),reference=f.reopen().terminalReference(),raw=encode(reference);
  assert.deepEqual(f.read(),before,'reference creation is readonly');
  for(const n of ['source','claims','head','external'])fs.renameSync(join(f.root,n),join(f.root,n+'.unavailable'));
  const result=readQuotaTerminal(join(f.root,'target'),raw,hash(raw));
  assert.equal(result.record.status,status);assert.equal(result.purpose,'PUBLIC_TERMINAL_READBACK_NOT_RETIREMENT');
  assert(result.files.length>=4);assert(result.storedBytes>0);
  await verifyTerminalPreservation(f.repository,binding,result);
  const refPath=join(f.root,'reference.json');fs.writeFileSync(refPath,raw);
  const command=spawnSync(process.execPath,['scripts/enterprise/quota-terminal-reader.mjs',join(f.root,'target'),refPath,hash(raw)],{encoding:'utf8'});
  assert.equal(command.status,0,command.stderr);assert.deepEqual(JSON.parse(command.stdout).files,result.files);
 }
});
test('offline terminal readback rejects changed references and missing or aliased closure bytes',async t=>{
 const f=fixture(t);await createTerminalCopy(f.options).commit(f.repository,input);
 const reference=f.reopen().terminalReference(),raw=encode(reference),expected=hash(raw),target=join(f.root,'target');
 const initial=readQuotaTerminal(target,raw,expected);
 assert.throws(()=>readQuotaTerminal(target,raw,'0'.repeat(64)),/reference changed/);
 assert.throws(()=>readQuotaTerminal(target,encode({...reference,binding:{...binding,stateId:'wrong'}}),expected),/reference changed/);
 for(const entry of initial.files){
  const p=join(target,entry.path),saved=p+'.saved';fs.renameSync(p,saved);
  assert.throws(()=>readQuotaTerminal(target,raw,expected));
  fs.symlinkSync(saved,p);assert.throws(()=>readQuotaTerminal(target,raw,expected));fs.unlinkSync(p);
  fs.writeFileSync(p,Buffer.alloc(entry.bytes));assert.throws(()=>readQuotaTerminal(target,raw,expected));fs.unlinkSync(p);
  fs.renameSync(saved,p);
 }
 const aliased=join(f.root,'alias');fs.symlinkSync(target,aliased);assert.throws(()=>readQuotaTerminal(aliased,raw,expected),/alias/);
 assert.deepEqual(readQuotaTerminal(target,raw,expected).files,initial.files);
});
test('partial terminal preservation cannot issue an independently bound reference',async t=>{
 const f=fixture(t),port=createTerminalCopy({...f.options,publish:()=>{throw Error('publication failure');}});
 await assert.rejects(port.commit(f.repository,input));
 const before=f.read();assert.throws(()=>f.reopen().terminalReference());assert.deepEqual(f.read(),before);
});
test('offline terminal reader validates semantic bindings even with a newly hashed outer reference',async t=>{
 const f=fixture(t);await createTerminalCopy(f.options).commit(f.repository,input);
 const reference=f.reopen().terminalReference(),target=join(f.root,'target'),path=join(target,reference.terminal.path),original=fs.readFileSync(path);
 for(const mutate of [r=>r.binding.stateId='other',r=>r.record.generation++,r=>r.record.status='pending',r=>r.copy.manifest.path='../escape',r=>r.record.centralRecordSha256='0'.repeat(64)]){
  const value=JSON.parse(original);mutate(value);value.recordSha256=hash(encode(value.record));
  const changed=encode(value);fs.chmodSync(path,0o600);fs.writeFileSync(path,changed);
  const ref=encode({...reference,terminal:{...reference.terminal,bytes:changed.length,sha256:hash(changed)}});
  assert.throws(()=>readQuotaTerminal(target,ref,hash(ref)));
 }
 fs.writeFileSync(path,original);
});
