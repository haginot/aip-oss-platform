// Exact terminal export and readback. The digest accepted by the reader must
// come from the independent operator anchor; a self-supplied digest is NOT an
// authority. This module never publishes such an anchor or initializes B00.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {captureEngineeringArtifacts,readEngineeringArtifacts} from './engineering-artifacts.mjs';
import {validateEngineeringReview} from './engineering-review.mjs';
import {portableSourceFromRoot,readPortableSource} from './portable-source.mjs';
import {verifyReleaseSource} from './release-source.mjs';
import {validateNativeQualification,qualificationBinding} from './native-qualification.mjs';
import {entryQualificationParts,validateEntryQualification} from './entry-qualification.mjs';
import {calibrationReferences} from './calibration-proof.mjs';
import {hostRelocation} from './host-relocation.mjs';
import {coordinationSources} from '../../tests/native-controls/fixture-coordination.mjs';
import {targetExecutionReferences,validateTargetExecution} from './target-execution.mjs';
import {hash,snapshot,confined} from './evidence.mjs';
import {encode,publishExclusive} from './product-transaction.mjs';

const legacyLimit=80*1024**2,currentLimit=128*1024**2;
const exportLimit=m=>{assert([1,2].includes(m.schemaVersion),'export schema');return m.schemaVersion===2?currentLimit:legacyLimit;};
const entry=(path,raw)=>({path,bytes:raw.length,sha256:hash(raw)});
export function entryProofReferences(value){
 const {native:q,calibration}=entryQualificationParts(value);
 const rows=[...calibrationReferences(calibration),...q.history];
 if(value.schemaVersion===2)rows.push(...targetExecutionReferences(value.targetExecution));
 const execution=e=>rows.push(e.stdout,e.stderr,e.result);
 execution(q.original);
 for(const p of q.supplemental){execution(p.execution);rows.push(...p.harness,...p.artifacts);}
 const seen=new Map();for(const e of rows){if(seen.has(e.path))assert.deepEqual(seen.get(e.path),e,'ambiguous proof reference');else seen.set(e.path,e);}
 return [...seen.values()];
}
export function reconstructHostHarness(proof, manifest, readSource, readProof) {
 const test=proof.execution.argv.at(-1);assert.equal(test.split('/').at(-1),'case.test.mjs');
 const requests=proof.harness.filter(e=>e.path.endsWith('/request.json'));
 const current=coordinationSources.some(path=>manifest.files.some(e=>e.path===path));
 assert.equal(requests.length,current?1:0,'source-bound host request required for coordinated release');
 let coordination;
 if(current){
  const request=requests[0],raw=readProof(request.path);
  assert.equal(raw.length,request.bytes);assert.equal(hash(raw),request.sha256,'host request changed');
  const spec=JSON.parse(raw);assert.deepEqual(spec.binding,qualificationBinding(manifest),'authenticated host request binding');
  coordination={spec,manifest};
 }
 return hostRelocation(proof.caseId,manifest.sourceProject,dirname(test),readSource,coordination);
}
function qualification(q,manifest,source,readProof,plan,legacy=false){
 const native=legacy?q:entryQualificationParts(q).native;
 const readSource=p=>{const b=source.get(p);assert(b,'qualification source absent');return b;};
 const expected=id=>{
  const proof=native.supplemental.find(p=>p.caseId===id);assert(proof,'host complement missing');
  return reconstructHostHarness(proof,manifest,readSource,readProof);
 };
 return legacy?{native:validateNativeQualification(q,manifest,readSource,readProof,expected)}:
  validateEntryQualification(q,manifest,plan,readSource,readProof,expected);
}

export async function prepareEngineeringExport(project,runtime,sourceManifest,qualificationValue,proofRoot,runSlug){
 assert.match(runSlug??'',/^[A-Za-z0-9_-]+$/,'explicit original terminal run required');
 project=fs.realpathSync(project);proofRoot=fs.realpathSync(proofRoot);
 verifyReleaseSource(project,runtime,sourceManifest);
 const captured=await captureEngineeringArtifacts(project,runSlug);
 const qRaw=encode(qualificationValue),qSha=hash(qRaw);
 // Validate the genuine terminal transition BEFORE allocating or writing an
 // export. A running engineering implementation can never produce this.
 const targetEvidence=qualificationValue.schemaVersion===2?validateTargetExecution(qualificationValue.targetExecution,sourceManifest,p=>fs.readFileSync(confined(proofRoot,p))):undefined;
 const review=validateEngineeringReview(captured.context,sourceManifest,qSha,name=>{
  const row=captured.manifest.entries.find(e=>e.role==='report'&&fs.realpathSync(e.original)===fs.realpathSync(join(captured.context.identity.reportDirectory,name)));
  assert(row,'canonical report absent');return captured.files.get(row.path);
 },targetEvidence);
 const sourcePacked=portableSourceFromRoot(project,runtime,sourceManifest);
 const portable=readPortableSource(sourcePacked,hash(encode(sourceManifest)));
 qualification(qualificationValue,sourceManifest,portable.source,p=>fs.readFileSync(confined(proofRoot,p)),JSON.parse(portable.preparedFiles.get('work/enterprise/plan.json')));
 const files=new Map(captured.files);
 files.set('authority.json',encode(captured.manifest));files.set('source.json.gz',sourcePacked);files.set('qualification.json',qRaw);
 for(const e of entryProofReferences(qualificationValue)){
  const b=fs.readFileSync(confined(proofRoot,e.path));assert.equal(hash(b),e.sha256);assert.equal(b.length,e.bytes);files.set('proof/'+e.path,b);
 }
 const manifest={schemaVersion:review.att.schemaVersion===4?2:1,purpose:'FRESH_ENGINEERING_AUTHORITY_EXPORT',sourceManifestSha256:hash(portable.manifestRaw),
  authorityManifestSha256:hash(files.get('authority.json')),qualificationManifestSha256:qSha,reportSha256:review.reportSha256,
  origin:captured.manifest.origin,entries:[...files].map(([p,b])=>entry(p,b)).sort((a,b)=>a.path.localeCompare(b.path,'en'))};
 files.set('export.json',encode(manifest));assert([...files.values()].reduce((n,b)=>n+b.length,0)<=exportLimit(manifest),'terminal export exceeds engineering reservation');
 verifyReleaseSource(project,runtime,sourceManifest);
 const again=await captureEngineeringArtifacts(project,runSlug);assert.deepEqual(again.manifest,captured.manifest,'central authority changed during terminal export');
 return {manifest,files};
}

export function readEngineeringExport(root,expectedManifestSha256){
 assert.equal(arguments.length,2,'export reader overrides forbidden');
 return readExport(root,expectedManifestSha256,false);
}
// Explicit historical inspection only. The operator/launch route always uses
// readEngineeringExport and cannot import a native-only qualification.
export function readLegacyEngineeringExport(root,expectedManifestSha256){
 return readExport(root,expectedManifestSha256,true);
}
function readExport(root,expectedManifestSha256,legacy){
 const raw=fs.readFileSync(confined(root,'export.json'));assert.equal(hash(raw),expectedManifestSha256,'terminal export manifest changed');
 const m=JSON.parse(raw);const limit=exportLimit(m);assert.equal(m.purpose,'FRESH_ENGINEERING_AUTHORITY_EXPORT');
 assert.equal(new Set(m.entries.map(e=>e.path)).size,m.entries.length,'duplicate export path');
 let bytes=raw.length;
 for(const e of m.entries){const p=confined(root,e.path),st=fs.lstatSync(p);assert(st.isFile()&&st.nlink===1,'export object type');const b=fs.readFileSync(p);assert.equal(b.length,e.bytes);assert.equal(hash(b),e.sha256);bytes+=b.length;}
 assert(bytes<=limit,'terminal export bound');
 const actual=snapshot(root,fs.readdirSync(root)).entries.filter(e=>e.path!=='export.json');assert.deepEqual(actual,m.entries,'export file set changed');
 const source=readPortableSource(fs.readFileSync(confined(root,'source.json.gz')),m.sourceManifestSha256);
 const aRaw=fs.readFileSync(confined(root,'authority.json'));assert.equal(hash(aRaw),m.authorityManifestSha256);
 const a=JSON.parse(aRaw);assert.deepEqual(a.origin,m.origin,'export original identity');
 assert.equal(source.manifest.sourceProject,m.origin.project,'export source project differs from reviewer project');
 const authority=readEngineeringArtifacts(root,a,m.authorityManifestSha256);
 const qRaw=fs.readFileSync(confined(root,'qualification.json'));assert.equal(hash(qRaw),m.qualificationManifestSha256);
 const qualified=qualification(JSON.parse(qRaw),source.manifest,source.source,p=>fs.readFileSync(confined(root,'proof/'+p)),JSON.parse(source.preparedFiles.get('work/enterprise/plan.json')),legacy);
 const review=validateEngineeringReview(authority.context,source.manifest,m.qualificationManifestSha256,authority.readReport,qualified.targetExecution);
 if(m.schemaVersion===2)assert.equal(review.att.schemaVersion,4,'current export requires two-runtime review');
 assert.equal(review.reportSha256,m.reportSha256);
 return {manifest:m,source,authority,...qualified,review};
}

// Incomplete directories remain visible for diagnosis. Only the final manifest
// publication makes a complete export readable. Existing targets are never reset.
export function publishEngineeringExport(destination,prepared){
 destination=resolve(destination);assert(!fs.existsSync(destination),'export destination already exists');
 assert([...prepared.files.values()].reduce((n,b)=>n+b.length,0)<=exportLimit(prepared.manifest),'terminal export bound');
 fs.mkdirSync(destination,{mode:0o700});
 for(const [path,raw] of prepared.files){if(path==='export.json')continue;const p=confined(destination,path);fs.mkdirSync(dirname(p),{recursive:true});publishExclusive(destination,path,raw);}
 const raw=prepared.files.get('export.json');assert(raw,'final export manifest absent');publishExclusive(destination,'export.json',raw);
 return readEngineeringExport(destination,hash(raw));
}
