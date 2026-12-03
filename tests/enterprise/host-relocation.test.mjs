import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';
import {hostRelocation} from '../../scripts/enterprise/host-relocation.mjs';
import {supplementalBody,hostCases,supplementalCases,parsedSource,validateHostTap} from '../../scripts/enterprise/native-qualification.mjs';
import {hash} from '../../scripts/enterprise/evidence.mjs';
const root=resolve(import.meta.dirname,'../..'),read=p=>fs.readFileSync(resolve(root,p));
const ids=['fresh-capacity','legacy-capacity','volume-cleanup','quota-writers','quota-readonly','quota-reserve','quota-output','bounded-http'];
test('host TAP accepts only one exact top-level original case and no failure, skip or TODO',()=>{
 for(const id of ids){
  const name=hostCases[id].name,good=`TAP version 13\nok 1 - ${name}\n1..1\n# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n`;
  assert.equal(validateHostTap(good,name).tests,1);
  for(const bad of [good.replace('ok 1','not ok 1'),good.replace(name,name+' # SKIP refusal'),good.replace(name,name+' # TODO'),
   good.replace(name,name+' unexpected'),good.replace('ok 1','    ok 1'),good.replace('ok 1','ok 2'),good+'ok 2 - extra\n',
   good+'# tests 1\n',good.replace('1..1','1..2'),good.replace('# cancelled 0','# cancelled 1')])assert.throws(()=>validateHostTap(bad,name));
 }
});
test('all eight relocations preserve exact original assertions, imports and volume code',()=>{
 assert.deepEqual(Object.keys(hostCases),ids);assert.equal(Object.keys(supplementalCases).length,3);
 for(const id of ids){
  const output='/owned-external-evidence/'+id,value=hostRelocation(id,root,output,read),original=supplementalBody(id,read);
  const ast=parsedSource(original.path,original.source);
  const selected=ast.statements.find(n=>ts.isExpressionStatement(n)&&ts.isCallExpression(n.expression)&&n.expression.arguments[0]?.text===hostCases[id].name);
  assert.equal(original.body,original.source.slice(selected.getStart(ast),selected.end)+(original.source[selected.end]==='\n'?'\n':''));
  let reversed=value.bytes.toString();
  for(const match of original.body.matchAll(/join\(import\.meta\.dirname,\s*'http-fixture\.mjs'\)/g))
   reversed=reversed.replace(JSON.stringify(resolve(root,'tests/native-controls/http-fixture.mjs')),match[0]);
  assert(reversed.endsWith(original.body),'body other than declared fixture location changed');
  const relocated=parsedSource('case.test.mjs',value.bytes.toString());
  const originalImports=ast.statements.filter(ts.isImportDeclaration),generatedImports=relocated.statements.filter(ts.isImportDeclaration);
  assert.equal(generatedImports.length,originalImports.length);let restored=value.bytes.toString();
  for(let i=generatedImports.length-1;i>=0;i--){
   const n=generatedImports[i],old=originalImports[i];
   if(old.moduleSpecifier.text.startsWith('node:'))assert.equal(n.getText(relocated),old.getText(ast));
   else assert.equal(fileURLToPath(n.moduleSpecifier.text),value.imports.find(e=>e.from===original.path&&e.spec===old.moduleSpecifier.text).target);
   restored=restored.slice(0,n.moduleSpecifier.getStart(relocated))+old.moduleSpecifier.getText(ast)+restored.slice(n.moduleSpecifier.end);
  }
  assert(restored.startsWith(original.prefix),'exact prefix and imports preserved');
  assert.equal(value.sourceSha256,hash(read(original.path)));assert.equal(value.bodySha256,hash(original.body));
  for(const e of value.imports){assert.equal(e.sha256,hash(read(e.sourcePath)));assert.equal(e.bytes,read(e.sourcePath).length);}
  assert(value.imports.some(e=>e.sourcePath==='tests/native-controls/volume.mjs'));
  assert(value.imports.some(e=>e.from==='tests/native-controls/volume.mjs'&&e.sourcePath==='tests/native-controls/helpers.mjs'));
  assert.equal(value.files.get('volume.mjs').toString().replace("import { fixture } from './fixture-location.mjs';","import { fixture } from './helpers.mjs';"),read('tests/native-controls/volume.mjs').toString());
  assert.equal(value.files.size,3);assert(!value.bytes.toString().includes('simulatedHost'));
 }
 const c=supplementalBody('quota-writers',read);assert(c.source.slice(c.end).includes("test('quota rejects"),'non-final boundary exercised');
});
test('unknown case, source-local output and undeclared fixture imports refuse',()=>{
 assert.throws(()=>hostRelocation('other',root,'/external',read));
 assert.throws(()=>hostRelocation('fresh-capacity',root,root+'/out',read));
 assert.throws(()=>hostRelocation('fresh-capacity',root,'/external',p=>Buffer.from(read(p).toString().replace("'node:fs'","'unbound-module'"))));
});
test('duplicate, malformed, dynamic and unknown module declarations refuse',()=>{
 const id='quota-writers',c=supplementalBody(id,read),output='/external';
 const mutated=fn=>p=>p===c.path?Buffer.from(fn(read(p).toString())):read(p);
 for(const unknown of ['toString','__proto__'])assert.throws(()=>hostRelocation(unknown,root,output,read));
 for(const out of [root,resolve(root,'..')])assert.throws(()=>hostRelocation(id,root,out,read));
 for(const change of [s=>s+'\n'+c.body,s=>s+'\nconst = ;',s=>s.replace("'node:fs'","'node:unknown'"),
  s=>"import './unknown.mjs';\n"+s,s=>"export * from './unknown.mjs';\n"+s,
  s=>s.replace(c.body,c.body.replace('await withVolume',"await import('./unknown.mjs');await withVolume")),
  s=>s.replace(c.body,c.body.replace('await withVolume',"require('./unknown.mjs');await withVolume")),
  s=>s.replace(c.body,c.body.replace('await withVolume',"console.log(import.meta.url);await withVolume"))])
  assert.throws(()=>hostRelocation(id,root,output,mutated(change)));
 assert.throws(()=>hostRelocation(id,root,output,p=>p==='tests/native-controls/volume.mjs'?Buffer.from("import './unknown.mjs';\n"+read(p)):read(p)));
});
test('current full source, body, fixture and helper mutations change bound hashes',()=>{
 for(const id of ids){
  const before=hostRelocation(id,root,'/external',read),c=supplementalBody(id,read);
  const outside=hostRelocation(id,root,'/external',p=>p===c.path?Buffer.from(read(p)+'\n// changed source\n'):read(p));
  assert.notEqual(before.sourceSha256,outside.sourceSha256);assert.equal(before.bodySha256,outside.bodySha256);
  const body=hostRelocation(id,root,'/external',p=>p===c.path?Buffer.from(read(p).toString().replace(c.body,c.body.replace('test(',"test(/* changed body */"))):read(p));
  assert.notEqual(before.bodySha256,body.bodySha256);assert.notDeepEqual(before.bytes,body.bytes);
  for(const path of new Set(before.imports.map(e=>e.sourcePath))){
   const changed=hostRelocation(id,root,'/external',p=>p===path?Buffer.from(read(p)+'\n// changed helper\n'):read(p));
   assert.notEqual(before.imports.find(e=>e.sourcePath===path).sha256,changed.imports.find(e=>e.sourcePath===path).sha256);
  }
 }
});
