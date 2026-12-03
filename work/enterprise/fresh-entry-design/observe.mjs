// Read-only observations of source/runtime/history; writes only this design report.
// This is neither an execution attestation nor an approval importer.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {manifest,patchSources,verifyUpstream} from '../../../scripts/native-controls/patch.mjs';

const root=path.resolve(import.meta.dirname,'../../..');
const hash=raw=>createHash('sha256').update(raw).digest('hex');
const raw=p=>fs.readFileSync(p);
const json=p=>JSON.parse(raw(p));
const entry=p=>({sha256:hash(raw(p)),bytes:fs.statSync(p).size});
const upstream='/Users/haginota/Repositories/chatgpt-projects/aip-oss-platform-enterprise-checkpoint-20261112/node_modules/takt';
const selected=fs.realpathSync(path.join(root,'node_modules/takt'));
verifyUpstream(upstream);
function tree(base){
 const entries=[];
 function walk(rel=''){
  for(const name of fs.readdirSync(path.join(base,rel)).sort()){
   const p=path.join(rel,name),absolute=path.join(base,p),s=fs.lstatSync(absolute);
   if(s.isSymbolicLink())entries.push({path:p,type:'symlink',target:fs.readlinkSync(absolute)});
   else if(s.isDirectory())walk(p);
   else {if(!s.isFile())throw Error('Unexpected runtime file type');entries.push({path:p,type:'file',...entry(absolute)});}
  }
 }
 walk();return {digest:hash(JSON.stringify(entries)),entries};
}
const original=tree(upstream),runtime=tree(selected);
const replacements=patchSources(Object.fromEntries([
 'dist/features/web-ui/central-worker.js','dist/core/workflow/quality-gates/commandGateRunner.js','dist/infra/task/project-execution-lock.js',
].map(p=>[p,raw(path.join(upstream,p)).toString()])));
const expected=new Map(original.entries.map(e=>[e.path,e]));
for(const [p,content] of Object.entries(replacements))expected.set(p,{path:p,type:'file',sha256:hash(content),bytes:Buffer.byteLength(content)});
const differences=[];
for(const e of runtime.entries){
 if(e.path==='native-controls-receipt.json')continue;
 if(JSON.stringify(e)!==JSON.stringify(expected.get(e.path)))differences.push(e.path);
 expected.delete(e.path);
}
differences.push(...expected.keys());
if(differences.length)throw Error('Full selected runtime differs from pinned upstream plus patch: '+differences.join(','));
const historical='/Users/haginota/Repositories/chatgpt-projects/takt-worktrees/20261011T1824-product-goal-md-wo-toshite-ac-ed915a459ce3d41d';
const oldArchive='/Users/haginota/.local/state/aip-takt-recovery/20261110-protected.h32dnYws';
const oldAnchors=['work/enterprise/progress.json','work/enterprise/plan.json','evidence/enterprise/runs/index.json',
 'evidence/model-smoke.json','evidence/generated/release/adapter-trace.json'];
const archivedMetadata=['README.ja.md','archive.py','inventory.sha256','verified.json','native-readonly.json'];
const sourcePaths=['ENTERPRISE_MISSION_ORDER.md','scripts/enterprise/context.mjs','scripts/enterprise/evidence.mjs',
 'scripts/enterprise/approval.mjs','scripts/enterprise/selection.mjs','scripts/enterprise/continuation.mjs',
 'scripts/enterprise/verify.mjs','scripts/enterprise/finalization.mjs','scripts/enterprise/closure.mjs',
 'scripts/enterprise/gate-execution.mjs','scripts/enterprise/runtime.mjs','scripts/enterprise/baseline.mjs',
 'scripts/enterprise/check-design.mjs','scripts/native-controls/patch.mjs','scripts/native-controls/run-bounded.mjs',
 'tests/native-controls/helpers.mjs','.takt/workflows/enterprise-lifecycle.yaml','.takt/runtime.yaml','.takt/config.yaml',
 'src/enterprise/service.mjs','src/enterprise/contracts.mjs','src/enterprise/proposals.mjs','src/enterprise/connectors.mjs',
 'work/native-controls/20261113-b3/independent-review-final.md','work/native-controls/20261113-b3/operator-preservation.json'];
const duPaths=['/Users/haginota/.takt',path.join(historical,'.takt'),path.join(historical,'evidence/enterprise')];
const measurements=execFileSync('/usr/bin/du',['-skx',...duPaths],{encoding:'utf8'}).trim().split('\n').map(s=>{
 const [kb,p]=s.split('\t');return {path:p,allocatedBytes:Number(kb)*1024};
});
const stat=fs.statfsSync(root),preserved=json(path.join(root,'work/native-controls/20261113-b3/operator-preservation.json'));
const report={schemaVersion:1,purpose:'DESIGN_OBSERVATION_NOT_EXECUTION_OR_ACCEPTANCE',observedAt:new Date().toISOString(),
 sourceHashes:Object.fromEntries(sourcePaths.map(p=>[p,entry(path.join(root,p))])),
 selectedRuntime:{path:selected,fullManifest:runtime,recipeDifferences:differences,
  receipt:entry(path.join(selected,'native-controls-receipt.json')),actualCentralWorkerFullRuntimeAttestation:'NOT_VERIFIED'},
 upstream:{path:upstream,pinnedManifest:manifest,allEightPinnedHashesMatch:true,fullManifest:original},
 node:{version:process.version,executable:fs.realpathSync(process.execPath),...entry(fs.realpathSync(process.execPath))},
 ownedRegistry:{home:process.env.HOME,homeDotTakt:fs.realpathSync(path.join(process.env.HOME,'.takt')),
  configOverridePresent:Boolean(process.env.TAKT_CONFIG_DIR),centralOwnerEnvironmentNames:Object.keys(process.env).filter(k=>/^TAKT_CENTRAL_/.test(k))},
 historicalAnchors:Object.fromEntries(oldAnchors.map(p=>[p,entry(path.join(historical,p))])),
 priorArchiveMetadata:Object.fromEntries(archivedMetadata.map(p=>[p,entry(path.join(oldArchive,p))])),
 nativeReview:{reportMatchesPreservation:entry(path.join(root,'work/native-controls/20261113-b3/independent-review-final.md')).sha256===preserved.reviewSha256,
  scope:'historical engineering control review only; production/current enterprise approval not inferred'},
 capacity:{historicalMeasurements:measurements,historicalTotal:measurements.reduce((s,x)=>s+x.allocatedBytes,0),
  currentDomainCapacity:stat.blocks*stat.bsize,currentDomainAvailable:stat.bavail*stat.bsize,
  conservativeEngineeringReservation:768*1024**2,totalCap:20*1024**3},
 checks:[
  {command:'python3 work/enterprise/fresh-entry-design/audit.py --write (initial)',exit:1,reason:'ENT-2702 dependency ordering; no generated proposal was published; corrected with deterministic dependency-ready ordering'},
  {command:'node node_modules/takt/bin/takt workflow doctor enterprise-lifecycle',exit:0,result:'Workflow OK; old current source YAML only'},
  {command:'node node_modules/takt/bin/takt workflow doctor work/enterprise/fresh-entry-design/enterprise-lifecycle.proposed.yaml',exit:0,result:'Workflow OK; non-live next-run draft, no execution'},
  {command:'currentContext(root)',exit:1,reason:'context provider session unavailable'},
  {command:'currentContext(root,{requireSession:false})',exit:1,reason:'ENOENT current persona_sessions.json; no invented session'},
  {command:'verifyCopy(realpath(node_modules/takt))',exit:1,reason:'Upstream hash mismatch: dist/features/web-ui/central-worker.js; selected patched package incorrectly used as upstream'},
  {command:'verifyUpstream(checkpoint/node_modules/takt)',exit:0,result:'all eight pins match'},
 ],
 currentServiceTier:'NOT_VERIFIED; config preference is not server-selection evidence',
 enterpriseProgressInitialized:false,oldAuthorityMutated:false};
fs.writeFileSync(path.join(import.meta.dirname,'observations.json'),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({runtimeFiles:runtime.entries.length,upstreamFiles:original.entries.length,
 recipeDifferences:differences,nativeReviewHashMatches:report.nativeReview.reportMatchesPreservation,
 historicalTotal:report.capacity.historicalTotal,ownerEnvNames:report.ownedRegistry.centralOwnerEnvironmentNames}));
