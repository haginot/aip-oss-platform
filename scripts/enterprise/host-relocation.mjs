// Fixed relocation only: original assertions/limits and real volume helper are
// unchanged. Generated files are test inputs, never an enterprise authority.
import assert from 'node:assert/strict';
import {resolve,join,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {isBuiltin} from 'node:module';
import ts from 'typescript';
import {supplementalBody,parsedSource,qualificationBinding} from './native-qualification.mjs';
import {hash} from './evidence.mjs';
import {encode} from './product-transaction.mjs';
import {coordinationAuthority} from '../../tests/native-controls/fixture-coordination.mjs';
import {capacityPolicyDigest,capacityPolicyVersion} from './capacity-policy.mjs';

export function validateHostRequest(spec,id,manifest){
 assert.equal(spec?.purpose,'OPERATOR_NATIVE_QUALIFICATION_REQUEST');
 assert([1,2].includes(spec.schemaVersion));assert.equal(spec.caseId,id);
 const fields=['schemaVersion','purpose','caseId','binding','exportReservation','retainedPaths','liveDomains'];
 if(spec.schemaVersion===2)fields.push('runtime','capacityPolicySha256');
 assert.deepEqual(Object.keys(spec).sort(),fields.sort(),'host request fields/overrides');
 assert.deepEqual(spec.binding,qualificationBinding(manifest),'host request binding');
 if(spec.schemaVersion===2){
  assert.equal(spec.capacityPolicySha256,capacityPolicyDigest(2),'host capacity policy changed');
  assert(typeof spec.runtime==='string'&&resolve(spec.runtime)===spec.runtime,'canonical runtime spec');
  assert.equal(spec.runtime,manifest.executingRuntime.packageRoot,'host request runtime differs from release');
 }
 assert(Array.isArray(spec.retainedPaths)&&spec.retainedPaths.length>0&&spec.retainedPaths.every(p=>typeof p==='string'&&resolve(p)===p),'retained-root inventory absent');
 assert(Array.isArray(spec.liveDomains)&&spec.liveDomains.length===1,'one live engineering domain required');
 const policy=capacityPolicyVersion(spec.schemaVersion),domain=spec.liveDomains[0];
 assert.deepEqual(Object.keys(domain).sort(),['bytes','path']);
 assert(typeof domain.path==='string'&&resolve(domain.path)===domain.path,'canonical engineering domain spec');
 assert(Number.isSafeInteger(domain.bytes)&&domain.bytes>0&&domain.bytes<=policy.engineeringLimit,'engineering domain exceeds reservation');
 assert.deepEqual(Object.keys(spec.exportReservation??{}).sort(),['bytes','root']);
 const reservation=spec.exportReservation.root;
 assert(typeof reservation==='string'&&resolve(reservation)===reservation&&!reservation.includes('\0'),'canonical reservation spec');
 assert(Number.isSafeInteger(spec.exportReservation.bytes)&&spec.exportReservation.bytes>0&&spec.exportReservation.bytes<=policy.engineeringExportLimit,'reservation bound');
 return reservation;
}

export function hostRelocation(id,sourceRoot,outputRoot,readSource,coordination){
 assert.equal(resolve(sourceRoot),sourceRoot);assert.equal(resolve(outputRoot),outputRoot);
 assert(outputRoot!==sourceRoot&&!outputRoot.startsWith(sourceRoot+'/')&&!sourceRoot.startsWith(outputRoot+'/'),'host fixture must be outside source');
 const c=supplementalBody(id,readSource),files=new Map(),imports=[];
 const allowed=new Set(['./helpers.mjs','./volume.mjs','../../scripts/native-controls/fresh-runtime.mjs',
  '../../scripts/native-controls/run-bounded.mjs','../../scripts/native-controls/hard-quota.mjs',
  '../../scripts/native-controls/quota-start.mjs','../../scripts/native-controls/gate-output.mjs']);
 const rewrite=(text,from)=>{
  const ast=parsedSource(from,text),edits=[];
  assert(!ast.statements.some(n=>ts.isExportDeclaration(n)||ts.isImportEqualsDeclaration(n)),'unknown harness module declaration');
  for(const n of ast.statements)if(ts.isImportDeclaration(n)){
   assert(ts.isStringLiteral(n.moduleSpecifier),'static harness import required');const spec=n.moduleSpecifier.text;
   if(spec.startsWith('node:')){assert(isBuiltin(spec),'unknown builtin');continue;}
   assert(allowed.has(spec),'unknown host harness import');
  const target=resolve(sourceRoot,dirname(from),spec);assert(target.startsWith(sourceRoot+'/'),'host import escape');
  const raw=readSource(target.slice(sourceRoot.length+1));
  const relocated=spec==='./volume.mjs'?join(outputRoot,'volume.mjs'):target;
  imports.push({from,spec,target:relocated,sourcePath:target.slice(sourceRoot.length+1),bytes:raw.length,sha256:hash(raw)});
  edits.push({start:n.moduleSpecifier.getStart(ast),end:n.moduleSpecifier.end,text:JSON.stringify(pathToFileURL(relocated).href)});
  }
  const visit=n=>{assert(!(ts.isCallExpression(n)&&(n.expression.kind===ts.SyntaxKind.ImportKeyword||n.expression.getText(ast)==='require')),'dynamic harness import');ts.forEachChild(n,visit);};visit(ast);
  for(const e of edits.reverse())text=text.slice(0,e.start)+e.text+text.slice(e.end);
  return text;
 };
 const prefix=rewrite(c.prefix,c.path);
 // The two capacity tests reference the original, complete HTTP fixture. No
 // wrapper may substitute the earlier isolated filler test.
 const body=c.body.replace(/join\(import\.meta\.dirname,\s*'http-fixture\.mjs'\)/g,()=>{
  const sourcePath='tests/native-controls/http-fixture.mjs',target=join(sourceRoot,sourcePath),raw=readSource(sourcePath);
  imports.push({from:c.path,spec:'http-fixture.mjs',target,sourcePath,bytes:raw.length,sha256:hash(raw)});
  return JSON.stringify(target);
 });
 rewrite(body,c.path); // Reject executable imports hidden in the selected body.
 assert(!body.includes('import.meta.'),'unmapped fixture-local path');
 files.set('case.test.mjs',Buffer.from(prefix+body));
 const volume=readSource('tests/native-controls/volume.mjs').toString();
 rewrite(volume,'tests/native-controls/volume.mjs'); // Validate and bind original helper imports.
 const marker="import { fixture } from './helpers.mjs';";
 assert.equal(volume.split(marker).length,2,'unknown volume helper import');
 files.set('volume.mjs',Buffer.from(volume.replace(marker,"import { fixture } from './fixture-location.mjs';")));
 files.set('fixture-location.mjs',Buffer.from("import fs from 'node:fs';\nimport assert from 'node:assert/strict';\nimport {join} from 'node:path';\n"+
  'const root='+JSON.stringify(join(outputRoot,'observations'))+';\n'+
  "export function fixture(name){assert(/^[a-z-]+$/.test(name));fs.mkdirSync(root,{recursive:true});return fs.mkdtempSync(join(root,name+'-'));}\n"));
 if(coordination){
  const {spec,manifest}=coordination;
  const reservation=validateHostRequest(spec,id,manifest);
  assert(outputRoot.startsWith(reservation+'/'),'output outside authenticated reservation');
  const authority=coordinationAuthority(manifest,readSource);
  files.set('volume-original.mjs',files.get('volume.mjs'));
  files.set('volume.mjs',Buffer.from("import * as original from './volume-original.mjs';\n"+
   "import {fixture} from './fixture-location.mjs';\n"+
   'import {coordinatedVolume} from '+JSON.stringify(pathToFileURL(join(sourceRoot,'tests/native-controls/fixture-coordination.mjs')).href)+';\n'+
   'const bound=coordinatedVolume(original,fixture,'+JSON.stringify(reservation)+','+JSON.stringify(authority)+');\n'+
   'export const {withVolume,withBoundedVolume}=bound;\n'+
   'export const {enclosingBoundedVolume,VolumeAttachRefusal}=original;\n'));
  files.set('request.json',encode(spec));
 }
 return {caseId:id,sourcePath:c.path,sourceSha256:hash(c.source),bodySha256:hash(c.body),imports,files,
  path:join(outputRoot,'case.test.mjs'),bytes:files.get('case.test.mjs')};
}
