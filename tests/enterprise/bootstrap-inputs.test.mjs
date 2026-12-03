// Isolated reader wiring plus real public refusal checks. No anchor, central
// record, approval or enterprise progress is created by these fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {readPreparationAuthority,verifyPreparationSource} from '../../scripts/enterprise/bootstrap-inputs.mjs';
import {freshInputs} from '../../scripts/enterprise/fresh-inputs.mjs';
import {prepareBootstrap} from '../../scripts/enterprise/fresh-bootstrap.mjs';
import {preparationRecipe,sourceManifestPath} from '../../scripts/enterprise/release-source.mjs';
import {hash} from '../../scripts/enterprise/evidence.mjs';
import {encode} from '../../scripts/enterprise/product-transaction.mjs';
import {preparedDependencies,verifyDependencyTargets} from '../../scripts/enterprise/prepared-dependencies.mjs';
import {decodeSourceStorage,encodeSourceStorage} from '../../scripts/native-controls/source-storage.mjs';

const body=fs.readFileSync(new URL('../../scripts/enterprise/bootstrap-inputs.mjs',import.meta.url),'utf8');
const marker='export function readPreparationAuthority(';
assert.equal(body.split(marker).length,2);
function isolatedReader(read,verify){
 return new Function('assert','fs','readOperatorAuthority','verifyRelocatedRuntime','verifyDependencyTargets','preparationRecipe','sourceManifestPath','hash','verifyPreparationSource','resolve','decodeSourceStorage',
  'return ('+body.slice(body.indexOf(marker)).replace('export ','').replace("import.meta.dirname","'ISOLATED_MODULE_PATH'")+');')(
   assert,fs,read,verify,verifyDependencyTargets,preparationRecipe,sourceManifestPath,hash,()=>{},resolve,decodeSourceStorage);
}
function fixture(t){
 const space=fs.statfsSync(tmpdir());assert(space.bavail*space.bsize>=129*1024**2,'128 MiB reserve plus fixture');
 const root=fs.mkdtempSync(join(tmpdir(),'bootstrap-inputs-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const old=join(root,'old'),runtime=join(root,'runtime');
 fs.mkdirSync(join(old,'node_modules'),{recursive:true});fs.mkdirSync(runtime);
 fs.writeFileSync(join(runtime,'package.json'),'{"name":"takt","dependencies":{}}');
 fs.symlinkSync(runtime,join(old,'node_modules/takt'));
 const manifest={preparationRecipe,preparedDependencies:preparedDependencies(old,runtime),upstreamManifestSha256:'fixture-upstream'};
 const manifestRaw=encode(manifest),digest=hash(manifestRaw);
 const files=new Map([[sourceManifestPath,encodeSourceStorage(manifestRaw)],...preparationRecipe.requiredDescriptors.map(n=>['work/enterprise/fresh/'+n,Buffer.from('{}')])]);
 const authority={source:{manifest,manifestRaw,preparedFiles:files},review:{att:{project:old,runSlug:'ISOLATED_NOT_APPROVAL',iteration:1,upstreamManifestSha256:'fixture-upstream'},reportSha256:'fixture-report'}};
 fs.rmSync(old,{recursive:true});
 return {root,runtime,old,authority,digest};
}
test('portable preparation reader needs no old source and derives launch identity only from the selected anchor',t=>{
 const f=fixture(t);let lookups=0,verifications=0;
 const read=isolatedReader(d=>{assert.equal(d,f.digest);lookups++;return f.authority;},(r,m)=>{assert.equal(r,f.runtime);assert.equal(m,f.authority.source.manifest);verifications++;});
 const result=read(f.runtime,f.digest);
 assert.equal(lookups,1);assert.equal(verifications,1);assert(!fs.existsSync(f.old));
 assert.equal(result.launch.schemaVersion,3);assert.equal(result.launch.sourceManifestSha256,f.digest);
 assert.equal(result.launch.review.reportSha256,'fixture-report');assert.equal(result.links[0].target,f.runtime);
 fs.writeFileSync(join(f.runtime,'package.json'),'changed');
 assert.throws(()=>read(f.runtime,f.digest),/dependency/);
});
test('portable preparation refuses changed source, missing descriptors, missing authority and runtime rejection',t=>{
 const f=fixture(t);
 const read=isolatedReader(()=>f.authority,()=>{});
 assert.throws(()=>read(f.runtime,'0'.repeat(64)),/differs from anchor/);
 f.authority.source.preparedFiles.set(sourceManifestPath,encodeSourceStorage(encode({...f.authority.source.manifest,changed:true})));
 assert.throws(()=>read(f.runtime,f.digest),/manifest differs/);
 f.authority.source.preparedFiles.set(sourceManifestPath,f.authority.source.manifestRaw);
 f.authority.source.preparedFiles.delete('work/enterprise/fresh/provider.json');
 assert.throws(()=>read(f.runtime,f.digest),/missing reviewed deployment descriptor/);
 assert.throws(()=>isolatedReader(()=>{throw Error('authority absent');},()=>{})(f.runtime,f.digest),/authority absent/);
 assert.throws(()=>isolatedReader(()=>f.authority,()=>{throw Error('runtime changed');})(f.runtime,f.digest),/runtime changed/);
 assert.throws(()=>read(f.runtime,f.digest,{}),/overrides forbidden/);
});
test('public preparation rejects an unanchored selector without creating a destination or accepting caller context',async t=>{
 const f=fixture(t),destination=join(f.root,'destination'),before=fs.readdirSync(f.root);
 // The all-zero key is not provisioned by this test. The real fixed namespace
 // reader must refuse it; no fixture implementation substitutes that reader.
 const runtime=fs.realpathSync(resolve('node_modules/takt'));
 assert.throws(()=>readPreparationAuthority(runtime,'not-a-digest'),/reviewed source digest/);
 await assert.rejects(()=>prepareBootstrap(destination,runtime,'0'.repeat(64)),/ENOENT|anchor|authority/);
 await assert.rejects(()=>prepareBootstrap(destination,runtime,f.digest,{}),/overrides forbidden/);
 assert.deepEqual(fs.readdirSync(f.root),before);assert(!fs.existsSync(destination));
});
test('executing source may relocate but changed or unknown authored input invalidates preparation',t=>{
 const f=fixture(t),root=join(f.root,'authored');fs.mkdirSync(root);
 fs.writeFileSync(join(root,'entry.mjs'),'reviewed code');
 const runtimeManifestSha256='a'.repeat(64);
 const manifest={runtimeManifestSha256,files:freshInputs(root,{verified:true,digest:runtimeManifestSha256}).entries};
 const moved=join(f.root,'relocated');fs.renameSync(root,moved);
 verifyPreparationSource(moved,manifest);
 fs.mkdirSync(join(moved,'evidence'));
 fs.writeFileSync(join(moved,'evidence/fresh-launch-registration.json'),'recorded output');
 verifyPreparationSource(moved,manifest);
 fs.writeFileSync(join(moved,'evidence/unknown-registration.json'),'unknown authored input');
 assert.throws(()=>verifyPreparationSource(moved,manifest),/executing bootstrap source differs/);
 fs.unlinkSync(join(moved,'evidence/unknown-registration.json'));
 fs.writeFileSync(join(moved,'entry.mjs'),'changed code');
 assert.throws(()=>verifyPreparationSource(moved,manifest),/executing bootstrap source differs/);
 fs.writeFileSync(join(moved,'entry.mjs'),'reviewed code');fs.writeFileSync(join(moved,'unknown.mjs'),'extra code');
 assert.throws(()=>verifyPreparationSource(moved,manifest),/executing bootstrap source differs/);
});
