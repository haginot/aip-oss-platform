import test from 'node:test';
import {manifest as upstreamContract,originalUpstream} from '../../scripts/native-controls/patch.mjs';
import {prepareFreshRuntime,verifyFreshRuntime} from '../../scripts/native-controls/fresh-runtime.mjs';
import {reserveRuntime,runtime,identifyCopies,until} from '../native-controls/helpers.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync,execFileSync} from 'node:child_process';
import {currentContracts} from '../../scripts/enterprise/fresh-plan.mjs';
import {preparedFiles,preparationRecipe} from '../../scripts/enterprise/release-source.mjs';
import {hash,snapshot} from '../../scripts/enterprise/evidence.mjs';
import {allocatedBytes,admitLiveCapacity} from '../../scripts/enterprise/retention.mjs';
import {decodeSourceStorage} from '../../scripts/native-controls/source-storage.mjs';
import {encode} from '../../scripts/enterprise/product-transaction.mjs';
assert.equal(upstreamContract.version,'0.76.1');
originalUpstream(); // Authenticate independently of the transport install.
const root=resolve(import.meta.dirname,'../..');
test('deterministic preparation preserves 231 bodies and installs revision 7 without the old queue or progress',()=>{
 const {plan}=currentContracts(root);
 // Pure recipe test, deliberately not a signed release or launch permission.
 const manifest={schemaVersion:1,purpose:'FRESH_ENTRY_RELEASE_SOURCE',preparationRecipe,
  files:snapshot(root,['package.json','.takt/tasks.yaml']).entries,protectedFiles:plan.protectedFiles};
 const first=preparedFiles(root,manifest),second=preparedFiles(root,manifest);
 assert.deepEqual(decodeSourceStorage(first.get('evidence/fresh-release/source.json')),encode(manifest));
 assert.deepEqual(first,second);assert.equal(first.get('.takt/tasks.yaml').toString(),'tasks: []\n');assert(!first.has('work/enterprise/progress.json'));
 assert.equal(JSON.parse(first.get('work/enterprise/backlog.json')).items.length,231);
 assert.equal(JSON.parse(first.get('work/enterprise/scope-revision.json')).revision,7);
 for(const issue of plan.issues)assert.equal(hash(first.get('work/enterprise/issues/'+issue.id+'.md')),issue.sourceSpecSha256);
 for(const p of plan.protectedFiles)assert.equal(hash(first.get(p.path)),p.sha256);
 assert.match(first.get('.takt/workflows/enterprise-lifecycle.yaml').toString(),/max_steps: 236/);
 assert.match(first.get('work/enterprise/DELIVERY.md').toString(),/^> FRESH PROJECT REVISION 7/);
});
test('exclusive directory publication cannot replace an existing empty destination',{skip:process.platform!=='darwin'},t=>{
 const p=fs.mkdtempSync(join(tmpdir(),'prepare-directory-'));t.after(()=>fs.rmSync(p,{recursive:true,force:true}));
 const a=join(p,'stage'),b=join(p,'destination');fs.mkdirSync(a);fs.mkdirSync(b);fs.writeFileSync(join(a,'data'),'retained');
 const argv=[join(root,'scripts/enterprise/publish-directory.py'),a,b];
 assert.notEqual(spawnSync('python3',argv).status,0);assert.equal(fs.readFileSync(join(a,'data'),'utf8'),'retained');
 assert.deepEqual(fs.readdirSync(b),[]);fs.rmdirSync(b);
 assert.equal(spawnSync('python3',argv).status,0);assert.equal(fs.readFileSync(join(b,'data'),'utf8'),'retained');
});
test('live capacity refuses supplied usage and measures allocated files without hardlink double counting',t=>{
 const p=fs.mkdtempSync(join(tmpdir(),'capacity-measure-'));t.after(()=>fs.rmSync(p,{recursive:true,force:true}));
 fs.writeFileSync(join(p,'first'),Buffer.alloc(16384));const first=allocatedBytes([p]);fs.linkSync(join(p,'first'),join(p,'second'));
 assert.equal(allocatedBytes([p]),first);assert.throws(()=>allocatedBytes([p,p]),/overlap/);
 assert.throws(()=>admitLiveCapacity(p,{schemaVersion:2,purpose:'FRESH_LIVE_CAPACITY',measurements:{historicalActive:0}}),/caller-supplied/);
 fs.symlinkSync('/missing',join(p,'foreign'));assert.throws(()=>allocatedBytes([p]),/symlinks/);
});
test('locked TAKT 0.76.1 compiler accepts the next regular workflow and bounded budget',async t=>{
 try{prepareFreshRuntime(reserveRuntime(runtime));}finally{identifyCopies();}
 verifyFreshRuntime(runtime);
 const productRuntime=fs.realpathSync(runtime);
 const p=fs.mkdtempSync(join(tmpdir(),'fresh-workflow-'));t.after(()=>fs.rmSync(p,{recursive:true,force:true}));
 const home=join(p,'home'),project=join(p,'project');fs.mkdirSync(home);fs.mkdirSync(join(home,'.takt'));
 fs.mkdirSync(join(project,'.takt/workflows'),{recursive:true});
 fs.cpSync(join(root,'.takt/facets'),join(project,'.takt/facets'),{recursive:true});
 fs.copyFileSync(join(root,preparationRecipe.workflow),join(project,'.takt/workflows/enterprise-lifecycle.yaml'));
 fs.copyFileSync(join(root,preparationRecipe.runtimeConfig),join(project,'.takt/runtime.yaml'));
 fs.copyFileSync(join(root,'.takt/config.yaml'),join(project,'.takt/config.yaml'));
 const executable=join(productRuntime,'bin/takt');
 const deadline=Date.now()+15000;
 const result=spawnSync(process.execPath,[executable,'--no-update-notifier','workflow','doctor','enterprise-lifecycle'],{cwd:project,env:{PATH:process.env.PATH,HOME:home,TMPDIR:p,LANG:'en_US.UTF-8'},encoding:'utf8',timeout:15000});
 assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
 // 0.76.1 starts a detached update worker even with its official opt-out.
 // Await its exit within the existing compiler deadline; the helper's lease
 // protection must still reject any surviving reference or unknown process.
 await until('compiler runtime references quiescent',()=>!execFileSync('/bin/ps',['-axo','pid=,command='],{encoding:'utf8'})
  .split('\n').some(line=>Number(line.trim().split(/\s+/)[0])!==process.pid&&line.includes(productRuntime)),Math.max(1,deadline-Date.now()));
 assert.equal(JSON.parse(fs.readFileSync(join(productRuntime,'package.json'))).version,upstreamContract.version);
});
