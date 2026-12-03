// Read-only observations. Does not launch, clone, approve, initialize or export sessions.
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {currentContext} from '../../../../scripts/enterprise/context.mjs';
import {verifyCopy} from '../../../../scripts/native-controls/run-bounded.mjs';
import {originalUpstream} from '../../../../scripts/native-controls/patch.mjs';
import {runtimeTree} from '../../../../scripts/native-controls/runtime-tree.mjs';
const root=resolve(import.meta.dirname,'../../../..');
const hash=x=>createHash('sha256').update(x).digest('hex');
const record=p=>{const raw=fs.readFileSync(p);return {path:p,bytes:raw.length,sha256:hash(raw)};};
const attempt=f=>{try{return {ok:true,value:f()};}catch(e){return {ok:false,error:e.message};}};
const command=(args)=>{const r=spawnSync(args[0],args.slice(1),{cwd:root,encoding:'utf8',maxBuffer:1024*1024});return {args,exit:r.status,signal:r.signal,stdout:r.stdout,stderr:r.stderr,error:r.error?.message};};
const context=await currentContext(root,{requireSession:false});
const runtime=fs.realpathSync(join(root,'node_modules/takt')),upstream=originalUpstream();
const old='/Users/haginota/Repositories/chatgpt-projects/takt-worktrees/20261011T1824-product-goal-md-wo-toshite-ac-ed915a459ce3d41d';
const archive='/Users/haginota/.local/state/aip-takt-recovery/20261110-protected.h32dnYws';
const oldPlan=JSON.parse(fs.readFileSync(join(root,'work/enterprise/plan.json')));
const protectedRecords=oldPlan.protectedFiles.map(p=>({expected:p.sha256,checkout:record(join(root,p.path)),original:attempt(()=>record(join(old,p.path)))}));
const stat=fs.statfsSync(root),config=fs.readFileSync(join(process.env.HOME,'.codex/config.toml'),'utf8');
const setting=n=>config.match(new RegExp('^'+n+'\\s*=\\s*"([^"\\r\\n]*)"','m'))?.[1]??null;
const checks=[command([process.execPath,'work/enterprise/fresh-entry-design/check-design-contracts.mjs']),
 command([process.execPath,'scripts/enterprise/fresh-plan.mjs','check']),
 command(['python3','work/enterprise/fresh-entry-design/audit.py']),
 command([process.execPath,join(runtime,'bin/takt'),'workflow','doctor','work/enterprise/fresh-entry-design/enterprise-lifecycle.proposed.yaml'])];
const result={purpose:'V5_ENGINEERING_DESIGN_OBSERVATION_NOT_APPROVAL',observedAt:new Date().toISOString(),
 context:{project:root,stateId:context.identity.stateId,runSlug:context.identity.runSlug,workflow:context.identity.workflow,
 workflowRef:context.identity.workflowRef,bundleDigest:context.identity.bundleDigest,step:context.step,iteration:context.iteration,
 sessionKey:context.sessionKey,providerSessionId:context.providerSessionId??null,provider:context.start.provider,model:context.start.model,
 providerOptions:context.start.providerOptions.codex,authority:context.authority},
 registry:{home:process.env.HOME,homeRegistry:fs.realpathSync(join(process.env.HOME,'.takt'))},
 runtime:{path:runtime,tree:runtimeTree(runtime),nativeVerification:attempt(()=>verifyCopy(runtime)),
 upstream:{path:upstream,tree:runtimeTree(upstream)},node:record(process.execPath),nodeVersion:process.version,
 freshRuntimeReceiptPresent:fs.existsSync(join(runtime,'fresh-runtime-receipt.json'))},
 provider:{requested:{model:setting('model'),reasoningEffort:setting('model_reasoning_effort'),serviceTier:setting('service_tier')},
 sessionMetadata:'NOT_RESOLVED_FROM_AUTHENTIC_PERSISTED_ROLE_SESSION',serverSelectedServiceTier:'UNKNOWN'},
 capacity:{availableBytes:stat.bavail*stat.bsize,actualCapacityBytes:stat.blocks*stat.bsize,provisionedReservation:768*1024**2,
 activeHistorical:command(['/usr/bin/du','-skx','/Users/haginota/.takt',join(old,'.takt'),join(old,'evidence/enterprise')]),
 heavyHistorical:command(['/usr/bin/du','-skx',join(old,'evidence/enterprise/preparation'),join(old,'evidence/enterprise/runs')]),
 physical:command(['/bin/df','-k',old])},
 oldAuthority:['work/enterprise/progress.json','work/enterprise/plan.json','evidence/enterprise/runs/index.json'].map(p=>attempt(()=>record(join(old,p)))),
 archiveMetadata:['README.ja.md','archive.py','inventory.sha256','verified.json','native-readonly.json'].map(p=>record(join(archive,p))),
 protectedRecords,checks,mutations:'None by this observer; stdout is saved separately. No current acceptance.'};
console.log(JSON.stringify(result,null,2));
