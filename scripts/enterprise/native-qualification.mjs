// New qualification reader. Original TAP is never rewritten and the legacy
// all-pass parser remains strict. Approval must bind this complete manifest.
import assert from 'node:assert/strict';
import ts from 'typescript';
import {hash,parseTap} from './evidence.mjs';
import {encode} from './product-transaction.mjs';
import {engineeringReviewBindings} from './engineering-review.mjs';

export const nativeFiles=['file-limit','fresh-runtime','gates','http','lease','patch','snapshot','volume'].map(n=>'tests/native-controls/'+n+'.test.mjs');
export const supplementalCases=Object.freeze({
 'fresh-capacity':{path:nativeFiles[1],name:'fresh runtime retains full HTTP crash history and exceeds 16 MiB filler in a real 64 MiB filesystem'},
 'legacy-capacity':{path:nativeFiles[3],name:'real 64 MiB filesystem capacity refusal through HTTP gate'},
 'volume-cleanup':{path:nativeFiles[7],name:'real owned image detaches even when the callback throws'},
});
// Separate from the unchanged three-case legacy inventory.
export const hostCases=Object.freeze({...supplementalCases,
 'quota-writers':{path:'tests/native-controls/quota.test.mjs',name:'hard quota covers detached direct writers, small files, sparse and incompressible data'},
 'quota-readonly':{path:'tests/native-controls/quota.test.mjs',name:'readonly gate replay validates current bytes and denies writes by detached descendants'},
 'quota-reserve':{path:'tests/native-controls/quota.test.mjs',name:'reserved diagnostic extent preserves the actual failure after APFS ENOSPC'},
 'quota-output':{path:'tests/native-controls/quota.test.mjs',name:'raw gate output hits real APFS ENOSPC and cannot seal as successful evidence'},
 'bounded-http':{path:'tests/native-controls/http.test.mjs',name:'official HTTP -> real central workers -> gates in the bounded launch path'},
});
export function parsedSource(path,source){
 const ast=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 assert.equal(ast.parseDiagnostics.length,0,'unparseable host source');return ast;
}
const exact=(v,keys)=>assert.deepEqual(Object.keys(v).sort(),[...keys].sort(),'qualification fields');
export function qualificationBinding(manifest){
 const b=engineeringReviewBindings(manifest,'0'.repeat(64));
 return {sourceManifestSha256:b.releaseSourceManifestSha256,runtimeManifestSha256:b.runtimeManifestSha256,
  upstreamManifestSha256:b.upstreamManifestSha256,executableManifestSha256:b.executableManifestSha256,
  managedSdkSha256:hash(encode(manifest.executingRuntime.managedCodex))};
}
export function supplementalBody(id,readSource){
 assert(Object.hasOwn(hostCases,id),'unreviewed supplemental case');const c=hostCases[id];
 const source=readSource(c.path).toString(),ast=parsedSource(c.path,source);
 const tests=ast.statements.filter(n=>ts.isExpressionStatement(n)&&ts.isCallExpression(n.expression)&&n.expression.expression.getText(ast)==='test');
 const selected=tests.filter(n=>ts.isStringLiteral(n.expression.arguments[0])&&n.expression.arguments[0].text===c.name);
 assert.equal(selected.length,1,'ambiguous supplemental body');
 const statement=selected[0],offset=statement.getStart(ast),end=statement.end;
 assert(source.slice(offset,end).endsWith(');'),'explicit test boundary required');
 const body=source.slice(offset,end)+(source[end]==='\n'?'\n':'');
 return {source,body,prefix:source.slice(0,tests[0].getStart(ast)),path:c.path,name:c.name,offset,end};
}
export function nativeCaseNames(readSource){
 const names=[];
 for(const p of nativeFiles){
  const source=readSource(p).toString();
  for(const match of source.matchAll(/^test\('([^']+)'/gm))names.push(match[1]);
  if(p.endsWith('/snapshot.test.mjs')){
   assert(source.includes("for (const mode of ['run', 'watch', 'inspect']) test(`stale pre-registration snapshot cannot reclaim live gate: ${mode}`"),'snapshot case contract changed');
   names.push(...['run','watch','inspect'].map(m=>'stale pre-registration snapshot cannot reclaim live gate: '+m));
  }
 }
 assert.equal(names.length,22,'native case set changed: independent contract review required');
 return names;
}
function counts(tap){
 const result={};
 for(const key of ['tests','pass','fail','cancelled','skipped','todo']){
  const all=[...tap.matchAll(new RegExp('^# '+key+' (\\d+)$','gm'))];assert.equal(all.length,1,'complete single TAP summary required');result[key]=Number(all[0][1]);
 }
 return result;
}
export function validateHostTap(tap,name){
 const parsed=parseTap(tap,[name]),c=counts(tap);
 assert(tap.startsWith('TAP version 13\n'),'host TAP header');
 assert.equal(c.tests,1,'host must exercise one original case');
 assert.deepEqual(parsed.assertions,[name],'exact single original host assertion');
 assert.deepEqual([...tap.matchAll(/^ok (\d+) - (.+)$/gm)].map(m=>[m[1],m[2]]),[['1',name]],'one top-level host case');
 assert.deepEqual([...tap.matchAll(/^\s*\d+\.\.\d+$/gm)].map(m=>m[0].trim()),['1..1'],'single host plan');
 return parsed;
}
export function nativeOutcomes(tap,names){
 assert(tap.startsWith('TAP version 13\n'),'TAP header');assert(!/^\s*not ok\b/m.test(tap),'native failure remains a failure');
 assert(!/^\s*ok \d+[^\n]*# TODO\b/im.test(tap),'TODO cannot qualify');
 const rows=[...tap.matchAll(/^ok (\d+) - (.+)$/gm)].map((m,n)=>{
  assert.equal(Number(m[1]),n+1,'native TAP sequence');const parts=m[2].split(' # SKIP');
  return {name:parts[0],outcome:parts.length===1?'PASS':'SKIP',reason:parts.slice(1).join(' # SKIP').trim()};
 });
 assert.deepEqual(rows.map(r=>r.name).sort(),[...names].sort(),'missing/unknown native case');
 const c=counts(tap),nested=[...tap.matchAll(/^    ok \d+ - (.+)$/gm)].map(m=>m[1]);
 assert.deepEqual(nested,['normal','verbose','failure','timeout','worker-term','worker-kill','guardian-kill'],'native process cases incomplete');
 assert.equal(c.tests,29);assert.equal(c.fail,0);assert.equal(c.cancelled,0);assert.equal(c.todo,0);
 assert.equal(c.skipped,rows.filter(r=>r.outcome==='SKIP').length);assert.equal(c.pass+c.skipped,c.tests);
 assert.equal([...tap.matchAll(/^\s*ok \d+ - /gm)].length,c.tests,'unexpected or missing TAP assertion');
 assert.equal([...tap.matchAll(/^1\.\.22$/gm)].length,1,'native top-level plan');
 return rows;
}
// readProof resolves ONLY a separately authenticated, read-only proof store;
// readSource resolves the original source bytes in the reviewed source bundle.
export function validateNativeQualification(value,manifest,readSource,readProof,expectedHarness){
 exact(value,['schemaVersion','purpose','binding','original','supplemental','history']);
 assert.equal(value.schemaVersion,1);assert.equal(value.purpose,'FRESH_NATIVE_QUALIFICATION');
 assert.deepEqual(value.binding,qualificationBinding(manifest),'native qualification stale');
 const read=entry=>{
  exact(entry,['path','bytes','sha256']);assert(typeof entry.path==='string'&&entry.path.split('/').every(p=>p&&p!=='.'&&p!=='..')&&!entry.path.includes('\\'),'proof path');
  assert(Number.isSafeInteger(entry.bytes)&&entry.bytes>=0&&entry.bytes<=64*1024**2,'proof size bound');
  const raw=readProof(entry.path);assert.equal(raw.length,entry.bytes);assert.equal(hash(raw),entry.sha256,'proof changed');return raw;
 };
 for(const p of nativeFiles){const e=manifest.files.find(e=>e.path===p);assert(e,'native source absent');const raw=readSource(p);assert.equal(raw.length,e.bytes);assert.equal(hash(raw),e.sha256,'native source changed');}
 const verifyExecution=execution=>{
  exact(execution,['argv','cwd','exitCode','signal','bindingBefore','bindingAfter','stdout','stderr','result']);
  assert.equal(execution.cwd,manifest.sourceProject,'qualification source location');
  assert.equal(execution.exitCode,0);assert.equal(execution.signal,null);
  assert.deepEqual(execution.bindingBefore,value.binding);assert.deepEqual(execution.bindingAfter,value.binding);
  read(execution.stderr);read(execution.result);return read(execution.stdout).toString();
 };
 assert.deepEqual(value.original.argv,[manifest.bootstrapExecutables.node.target,'--test','--test-concurrency=1',...nativeFiles]);
 const rows=nativeOutcomes(verifyExecution(value.original),nativeCaseNames(readSource));
 const ids=new Set();
 for(const proof of value.supplemental){
  assert(Object.hasOwn(supplementalCases,proof.caseId),'legacy supplemental case required');
  exact(proof,['caseId','sourcePath','bodySha256','harness','execution','artifacts']);
  assert(!ids.has(proof.caseId),'duplicate supplemental case');ids.add(proof.caseId);
  const c=supplementalBody(proof.caseId,readSource);assert.equal(proof.sourcePath,c.path);assert.equal(proof.bodySha256,hash(c.body));
  const expected=expectedHarness(proof.caseId);
  assert.deepEqual(proof.harness.map(e=>e.path.split('/').at(-1)).sort(),[...expected.files.keys()].sort(),'complete relocated helper set required');
  for(const e of proof.harness)assert.deepEqual(read(e),expected.files.get(e.path.split('/').at(-1)),'supplemental harness differs from fixed relocation');
  assert.deepEqual(proof.execution.argv,[manifest.bootstrapExecutables.node.target,'--test','--test-concurrency=1',expected.path]);
  const tap=verifyExecution(proof.execution);validateHostTap(tap,c.name);
  const result=JSON.parse(read(proof.execution.result));
  assert.equal(result.purpose,'ACTUAL_OPERATOR_HOST_QUALIFICATION_NOT_APPROVAL');assert.equal(result.status,'PASSED');assert.equal(result.failure,null);
  assert.equal(result.caseId,proof.caseId);assert.equal(result.bodySha256,proof.bodySha256);
  assert.deepEqual(result.imports,expected.imports,'host import mapping changed');
  assert.deepEqual(result.argv,proof.execution.argv);assert.equal(result.cwd,proof.execution.cwd);assert.deepEqual(result.bindingBefore,value.binding);assert.deepEqual(result.bindingAfter,value.binding);
  assert.equal(result.exitCode,0);assert.equal(result.signal,null);assert(result.capture.complete&&result.supervision.cleanupConfirmed,'host cleanup/output incomplete');
  assert(proof.artifacts.length>0,'native filesystem/process evidence absent');for(const e of proof.artifacts)read(e);
  const lifecycle=proof.artifacts.filter(e=>e.path.endsWith('/volume-lifecycle.json'));
  assert.equal(lifecycle.length,1,'one real volume lifecycle required');
  const volume=JSON.parse(read(lifecycle[0]));assert.equal(volume.cleanup,'removed');assert(volume.capacityBytes>0&&volume.capacityBytes<=64*1024**2);
  assert.equal(volume.phase,proof.caseId==='volume-cleanup'?'run':'complete');
 }
 for(const row of rows.filter(r=>r.outcome==='SKIP')){
  const id=Object.keys(supplementalCases).find(id=>supplementalCases[id].name===row.name);
  assert(id&&ids.has(id),'uncovered native skip: '+row.name);
  assert(row.reason&&/UNPROVEN|denied|refus|permission|アクセス権/i.test(row.reason),'only diagnosed environment refusal may be complemented');
 }
 assert(Array.isArray(value.history)&&value.history.length>0,'prior attempts must remain explicitly linked');for(const e of value.history)read(e);
 return {status:rows.some(r=>r.outcome==='SKIP')?'COVERED_BY_EXACT_SUPPLEMENTAL_PROOF':'PASS',original:rows,supplemental:[...ids]};
}
