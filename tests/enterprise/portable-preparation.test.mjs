// Exact prepare body with isolated authority/capacity inputs. The compiler,
// helper, locks, staging, recovery and filesystem are real. This is not a
// public launch qualification or a synthetic substitute for a terminal review.
import test from 'node:test';
import {manifest as upstreamContract,originalUpstream} from '../../scripts/native-controls/patch.mjs';
import {prepareFreshRuntime,verifyFreshRuntime} from '../../scripts/native-controls/fresh-runtime.mjs';
import {reserveRuntime,runtime,identifyCopies} from '../native-controls/helpers.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {resolve,join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {hash,snapshot} from '../../scripts/enterprise/evidence.mjs';
import {encode} from '../../scripts/enterprise/product-transaction.mjs';
import {preparationStore} from '../../scripts/enterprise/preparation-store.mjs';
import {runSuiteProcess} from '../../scripts/enterprise/suite-process.mjs';
import {bootstrapExecutables,preparationEnvironment} from '../../scripts/enterprise/bootstrap-executables.mjs';
import {preparedFiles,preparationRecipe,sourceManifestPath} from '../../scripts/enterprise/release-source.mjs';
import {currentContracts} from '../../scripts/enterprise/fresh-plan.mjs';
import {capacityPolicy} from '../../scripts/enterprise/retention.mjs';

assert.equal(upstreamContract.version,'0.76.1');
originalUpstream(); // Authenticate independently of the transport install.
try{prepareFreshRuntime(reserveRuntime(runtime));}finally{identifyCopies();}
verifyFreshRuntime(runtime);
const productRuntime=fs.realpathSync(runtime);
const project=resolve(import.meta.dirname,'../..');
const text=fs.readFileSync(join(project,'scripts/enterprise/fresh-bootstrap.mjs'),'utf8');
const start=text.indexOf('export async function prepareBootstrap('),end=text.indexOf("const launchIntentPath=",start);
assert(start>=0&&end>start);
const body=text.slice(start,end).replace('export ','');
function prepare(reader,capacity){
 return new Function('assert','fs','resolve','dirname','join','source','hash','sourceManifestPath','readPreparationAuthority',
  'admitPreparationCapacity','capacityPolicy','preparationStore','preparationEnvironment','runSuiteProcess','encode','return ('+body+');')(
   assert,fs,resolve,dirname,join,'/missing-original-project',hash,sourceManifestPath,reader,capacity,capacityPolicy,
   preparationStore,expected=>({...preparationEnvironment(expected),NO_UPDATE_NOTIFIER:'1'}),runSuiteProcess,encode);
}
function fixture(t){
 const space=fs.statfsSync(tmpdir());assert(space.bavail*space.bsize>=144*1024**2,'128 MiB reserve plus 16 MiB fixture');
 const parent=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'portable-prepare-')));
 t.after(()=>fs.rmSync(parent,{recursive:true,force:true}));
 const runtime=productRuntime;
 const manifest={schemaVersion:1,purpose:'FRESH_ENTRY_RELEASE_SOURCE',preparationRecipe,
  preparationRecipeSha256:hash(encode(preparationRecipe)),runtimePackageSha256:'ISOLATED_FIXTURE_NOT_RUNTIME_ATTESTATION',
  bootstrapExecutables:bootstrapExecutables(),protectedFiles:currentContracts(project).plan.protectedFiles,
  files:snapshot(project,['.takt/facets','.takt/config.yaml','.takt/.gitignore','package.json']).entries};
 const sourceRaw=encode(manifest),files=preparedFiles(project,manifest),digest=hash(sourceRaw);
 const launch={schemaVersion:3,purpose:'FRESH_REGULAR_ENTERPRISE_LAUNCH',runtime,sourceManifestSha256:digest,
  review:{project:'/missing-original-project',runSlug:'ISOLATED_NOT_APPROVAL'}};
 files.set('work/enterprise/fresh/capacity.json',encode({schemaVersion:3,purpose:'ISOLATED_CAPACITY_NOT_ADMISSION'}));
 return {parent,runtime,digest,value:{manifest,sourceRaw,files,links:[{name:'takt',target:runtime}],launch,
  authority:{anchorSha256:'ISOLATED_ANCHOR_NOT_APPROVAL',exportRoot:parent}}};
}
test('detached prepare wiring materializes through the real helper and installed compiler without reading original source',async t=>{
 const f=fixture(t);let reads=0,admissions=0;
 const run=prepare((runtime,digest)=>{assert.equal(runtime,f.runtime);assert.equal(digest,f.digest);reads++;return f.value;},(root,descriptor,files,archive)=>{
  admissions++;assert.equal(root,f.parent);assert.equal(archive,f.parent);assert.equal(files,f.value.files);
  assert(files.has('work/enterprise/plan.json'));assert(!fs.existsSync(join(f.parent,'work/enterprise/plan.json')));
 });
 const destination=join(f.parent,'new-project'),result=await run(destination,f.runtime,f.digest);
 assert.equal(result.destination,destination);assert(reads>=5&&admissions>=5);
 assert.equal(fs.readFileSync(join(destination,'.takt/tasks.yaml'),'utf8'),'tasks: []\n');
 assert(!fs.existsSync(join(destination,'work/enterprise/progress.json')));
 assert.deepEqual(JSON.parse(fs.readFileSync(join(destination,'work/enterprise/fresh/launch.json'))).review,f.value.launch.review);
 assert.equal(JSON.parse(fs.readFileSync(join(f.runtime,'package.json'))).version,upstreamContract.version);
});
test('capacity refusal precedes materialization and changed authority prevents staged publication',async t=>{
 const f=fixture(t),destination=join(f.parent,'new-project');
 const before=fs.readdirSync(f.parent);
 await assert.rejects(()=>prepare(()=>f.value,()=>{throw Error('capacity refused');})(destination,f.runtime,f.digest),/capacity refused/);
 assert.deepEqual(fs.readdirSync(f.parent),before);
 let reads=0;
 const run=prepare(()=>{reads++;return reads<3?f.value:{...f.value,authority:{...f.value.authority,anchorSha256:'changed'}};},()=>{});
 await assert.rejects(()=>run(destination,f.runtime,f.digest),/authority changed/);
 assert(!fs.existsSync(destination));
 // preparationStore awaited helper exit before this owned fixture is removed.
});
