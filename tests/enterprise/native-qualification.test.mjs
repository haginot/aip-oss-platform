import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {resolve} from 'node:path';
import {nativeFiles,nativeCaseNames,nativeOutcomes,supplementalBody,supplementalCases,qualificationBinding,validateNativeQualification} from '../../scripts/enterprise/native-qualification.mjs';
import {hostRelocation} from '../../scripts/enterprise/host-relocation.mjs';
import {hash} from '../../scripts/enterprise/evidence.mjs';
import {encode} from '../../scripts/enterprise/product-transaction.mjs';
import {validateEntryQualification} from '../../scripts/enterprise/entry-qualification.mjs';
import {calibrationFixture} from './fixtures/calibration-proof.mjs';
const root=resolve(import.meta.dirname,'../..'),read=p=>fs.readFileSync(resolve(root,p));
const modes=['normal','verbose','failure','timeout','worker-term','worker-kill','guardian-kill'];
function tap(skips=[]){
 const names=nativeCaseNames(read);
 return 'TAP version 13\n'+names.map((name,n)=>(name==='real command gate owns and reaps its process group'?modes.map((m,i)=>`    ok ${i+1} - ${m}\n`).join(''):'')+`ok ${n+1} - ${name}`+(skips.includes(name)?' # SKIP attachment denied; UNPROVEN':'')+'\n').join('')+
  `1..22\n# tests 29\n# pass ${29-skips.length}\n# fail 0\n# cancelled 0\n# skipped ${skips.length}\n# todo 0\n`;
}
test('qualification retains three original skips and all seven actual gate assertions',()=>{
 const names=Object.values(supplementalCases).map(c=>c.name),rows=nativeOutcomes(tap(names),nativeCaseNames(read));
 assert.equal(rows.filter(r=>r.outcome==='SKIP').length,3);assert.equal(rows.filter(r=>r.outcome==='PASS').length,19);
 for(const id of Object.keys(supplementalCases)){const c=supplementalBody(id,read);assert(c.body.startsWith("test('"+c.name+"'"));}
});
test('qualification refuses failed, incomplete, renamed, cancelled, TODO and duplicated TAP',()=>{
 const good=tap(),names=nativeCaseNames(read);
 for(const bad of [good.replace('ok 1 -','not ok 1 -'),good.replace('    ok 1 - normal\n',''),good.replace(names[0],'unknown native case'),
  good.replace('# cancelled 0','# cancelled 1'),good.replace('ok 1 -','ok 1 - # TODO'),good+good,good.replace('# tests 29','# tests 28'),good.replace('1..22','1..21')])
  assert.throws(()=>nativeOutcomes(bad,names));
 assert.throws(()=>supplementalBody('isolated-capacity',read));
});

function qualification(overrides={}){
 const manifest=Object.keys(overrides).length?overrides:{sourceProject:root,files:nativeFiles.map(path=>({path,bytes:read(path).length,sha256:hash(read(path))})),runtimeManifestSha256:'r',upstreamManifestSha256:'u',preparationRecipeSha256:'p',
  bootstrapExecutables:{node:{target:process.execPath}},gateToolchain:{},preparedDependencies:{},executingRuntime:{managedCodex:{directory:'/sdk',manifest:{}}}};
 const binding=qualificationBinding(manifest),proofs=new Map();
 const put=(path,value)=>{const raw=typeof value==='string'?Buffer.from(value):Buffer.isBuffer(value)?value:encode(value);proofs.set(path,raw);return {path,bytes:raw.length,sha256:hash(raw)};};
 const execution=(base,argv,stdout,result={})=>({argv,cwd:root,exitCode:0,signal:null,bindingBefore:binding,bindingAfter:binding,
  stdout:put(base+'/stdout.tap',stdout),stderr:put(base+'/stderr.log',''),result:put(base+'/result.json',result)});
 const value={schemaVersion:1,purpose:'FRESH_NATIVE_QUALIFICATION',binding,
  original:execution('original',[process.execPath,'--test','--test-concurrency=1',...nativeFiles],tap(Object.values(supplementalCases).map(c=>c.name))),supplemental:[],history:[put('history/failed-attempt.json',{purpose:'SYNTHETIC_TEST_HISTORY_ONLY',status:'FAILED'})]};
 const expected=id=>hostRelocation(id,root,'/owned-proof/'+id,read);
 for(const [id,c] of Object.entries(supplementalCases)){
  const generated=expected(id),argv=[process.execPath,'--test','--test-concurrency=1',generated.path];
  const result={purpose:'ACTUAL_OPERATOR_HOST_QUALIFICATION_NOT_APPROVAL',status:'PASSED',failure:null,caseId:id,bodySha256:generated.bodySha256,
   imports:generated.imports,argv,cwd:root,bindingBefore:binding,bindingAfter:binding,exitCode:0,signal:null,capture:{complete:true},supervision:{cleanupConfirmed:true}};
  value.supplemental.push({caseId:id,sourcePath:c.path,bodySha256:generated.bodySha256,harness:[...generated.files].map(([name,raw])=>put(id+'/'+name,raw)),
   execution:execution(id,argv,`TAP version 13\nok 1 - ${c.name}\n1..1\n# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n`,result),
   artifacts:[put(id+'/volume-lifecycle.json',{cleanup:'removed',capacityBytes:64*1024**2,phase:id==='volume-cleanup'?'run':'complete'})]});
 }
 return {manifest,value,proofs,put,validate:()=>validateNativeQualification(value,manifest,read,p=>proofs.get(p),expected)};
}
test('entry qualification binds native outcomes and relocated calibration to one exact manifest',async t=>{
 const c=await calibrationFixture(t,qualification().manifest),f=qualification(c.manifest);
 const value={schemaVersion:1,purpose:'FRESH_ENTRY_QUALIFICATION',native:f.value,calibration:c.proof};
 const proofs=new Map([...f.proofs,...c.proofs]);
 const validate=()=>validateEntryQualification(value,f.manifest,c.plan,read,p=>proofs.get(p),id=>hostRelocation(id,root,'/owned-proof/'+id,read));
 const result=validate();assert.equal(result.calibration.suites,1);
 assert.equal(result.native.original.filter(r=>r.outcome==='SKIP').length,3);
 const original=proofs.get(c.proof.working.path);proofs.set(c.proof.working.path,Buffer.from('corrupt'));
 assert.throws(validate);proofs.set(c.proof.working.path,original);
 value.native.original.exitCode=1;assert.throws(validate);
});
test('manifest derives coverage without rewriting original skips; altered helper, binding and result fail',()=>{
 const good=qualification(),result=good.validate();assert.equal(result.status,'COVERED_BY_EXACT_SUPPLEMENTAL_PROOF');assert.equal(result.original.filter(r=>r.outcome==='SKIP').length,3);
 const mutations=[
  f=>f.value.supplemental.pop(),
  f=>{f.value.binding.runtimeManifestSha256='other';},
  f=>{const p=f.value.supplemental[0],e=p.harness.find(e=>e.path.endsWith('/volume.mjs'));Object.assign(e,f.put(e.path,'weakened assertions'));},
  f=>{const p=f.value.supplemental[0],r=JSON.parse(f.proofs.get(p.execution.result.path));r.supervision.cleanupConfirmed=false;p.execution.result=f.put(p.execution.result.path,r);},
  f=>{f.value.original.exitCode=1;},
  f=>{f.value.original.stdout=f.put('original/stdout.tap',tap().replace('ok 1 -','not ok 1 -'));},
  f=>{f.value.supplemental[0].caseId='isolated-capacity';},
  f=>{f.value.supplemental[0].caseId='quota-writers';},
  f=>{f.value.supplemental[0].caseId='toString';},
  f=>{const p=f.value.supplemental[0],r=JSON.parse(f.proofs.get(p.execution.result.path));r.imports[0].sha256='0'.repeat(64);p.execution.result=f.put(p.execution.result.path,r);},
  f=>{f.value.approved=true;},
  f=>{f.value.history=[];},
 ];
 for(const mutation of mutations){const f=qualification();mutation(f);assert.throws(f.validate);}
});
