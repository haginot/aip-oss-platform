#!/usr/bin/env node
// Lightweight acceptance runner (replaces the TAKT-session-bound writer gate).
//
//   node scripts/enterprise/accept.mjs run [--jobs N] ENT-801 ENT-802 ...   run plan suites on a clean commit
//   node scripts/enterprise/accept.mjs review <receipt.json> <review.md> APPROVE|BLOCK <issue...>
//   node scripts/enterprise/accept.mjs close <review.md> APPROVE|BLOCK <parent...>
//   node scripts/enterprise/accept.mjs release                         record the release digest of HEAD
//   node scripts/enterprise/accept.mjs status                          summarize the ledger against HEAD
//
// A receipt binds real subprocess results (exit code, TAP counts, required
// assertions, output digests) to an exact commit and tree. An issue becomes
// VERIFIED only when a separate reviewer approves that exact receipt and the
// commit is still current for the issue's inputs. A parent closes only when every
// descendant is VERIFIED and current and a reviewer approves the parent's own
// acceptance. Status prose never counts.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseTap} from './evidence.mjs';
import {ownedSuiteOutput} from './gate-execution.mjs';
import {randomUUID} from 'node:crypto';

export const root=resolve(import.meta.dirname,'../..');
const sha=value=>createHash('sha256').update(value).digest('hex');
const git=(...args)=>spawnSync('git',args,{cwd:root,encoding:'utf8',maxBuffer:256*1024*1024}).stdout.trim();
const ledgerPath=join(root,'work/enterprise/acceptance-ledger.json'),releasePath=join(root,'work/enterprise/release.json');
const readJson=path=>JSON.parse(readFileSync(path,'utf8'));
const writeJson=(path,value)=>{mkdirSync(dirname(path),{recursive:true});writeFileSync(path,JSON.stringify(value,null,2)+'\n');};
export const plan=()=>readJson(join(root,'work/enterprise/plan.json'));
export const ledger=()=>existsSync(ledgerPath)?readJson(ledgerPath):{schemaVersion:1,purpose:'ENTERPRISE_ACCEPTANCE_LEDGER',issues:{}};

function cleanCommit(){
 const dirty=git('status','--porcelain','--untracked-files=all');
 assert.equal(dirty,'','acceptance runs only on a clean, committed tree (no receipt for uncommitted inputs)');
 return {commit:git('rev-parse','HEAD'),tree:git('rev-parse','HEAD^{tree}')};
}

// Supervised suites require an explicit Chromium path; use the same local headless shell
// the browser helper discovers when none is configured.
function chromium(){
 if(process.env.ENTERPRISE_CHROME)return process.env.ENTERPRISE_CHROME;
 const base=join(homedir(),'Library/Caches/ms-playwright');if(!existsSync(base))return undefined;
 for(const version of readdirSync(base).filter(x=>x.startsWith('chromium_headless_shell-')).sort().reverse()){const candidate=join(base,version,'chrome-headless-shell-mac-arm64/chrome-headless-shell');if(existsSync(candidate))return candidate;}
 return undefined;
}
// Each suite gets its own git-ignored output directory under the harness's owned-output
// contract (ENTERPRISE_SUITE_OUTPUT + ENTERPRISE_SUITE_OWNER, bound to this live process).
// The capture helper never overwrites a screenshot, so shared directories would collide.
function runOne(suite,unitRoot){
 return new Promise(resolveRun=>{
  mkdirSync(unitRoot,{recursive:true});const chrome=chromium();
  const begin=Date.now(),child=spawn(suite.command[0],suite.command.slice(1),{cwd:root,env:{...process.env,NODE_TEST_CONTEXT:undefined,...(chrome?{ENTERPRISE_CHROME:chrome}:{}),...ownedSuiteOutput(unitRoot)}});
  const out=[],err=[];let settled=false;
  const timer=setTimeout(()=>child.kill('SIGKILL'),1_800_000);
  child.stdout.on('data',c=>out.push(c));child.stderr.on('data',c=>err.push(c));
  const finish=(code,signal,error)=>{if(settled)return;settled=true;clearTimeout(timer);resolveRun({stdout:Buffer.concat(out).toString('utf8'),stderr:Buffer.concat(err).toString('utf8'),status:code,signal,error,durationMs:Date.now()-begin});};
  child.on('error',e=>finish(null,null,e));child.on('close',(code,signal)=>finish(code,signal,null));
 });
}

async function runSuites(ids,jobs=4){
 const p=plan(),{commit,tree}=cleanCommit(),startedAt=new Date().toISOString(),results=[];
 const outDir=join(root,'evidence/acceptance',commit.slice(0,12)),queue=[];
 for(const issueId of ids){
  const issue=p.issues.find(i=>i.id===issueId);assert.ok(issue,'unknown issue '+issueId);assert.ok(issue.suites?.length,'issue has no executable suites '+issueId);
  for(const suite of issue.suites){assert.ok(existsSync(join(root,suite.path)),`missing suite file ${suite.path}`);queue.push({issueId,suite});}
 }
 mkdirSync(outDir,{recursive:true});let next=0;const runId=randomUUID().slice(0,8);
 const worker=async()=>{for(;;){const item=queue[next++];if(!item)return;const {issueId,suite}=item,r=await runOne(suite,join(root,'evidence/enterprise/acceptance',commit.slice(0,12),runId,suite.id));let tap=null,error=null;
  try{tap=parseTap(r.stdout,suite.requiredAssertions);}catch(e){error=e.message;}
  const status=r.status===0&&r.signal===null&&!r.error&&tap?'passed':'failed',tapFile=join(outDir,suite.id+'.tap');writeFileSync(tapFile,r.stdout);
  results.push({issueId,suiteId:suite.id,argv:suite.command,exitCode:r.status,signal:r.signal,error:r.error?.message??error,durationMs:r.durationMs,
   tests:tap?.tests??null,passed:tap?.passed??null,requiredAssertions:suite.requiredAssertions,tapFile:tapFile.slice(root.length+1),stdoutSha256:sha(r.stdout),stderrSha256:sha(r.stderr),status});
  console.log(`${status==='passed'?'PASS':'FAIL'} ${suite.id} ${tap?`${tap.passed}/${tap.tests}`:error??'no TAP'} (${Math.round(r.durationMs/1000)}s)`);}};
 await Promise.all(Array.from({length:Math.max(1,jobs)},worker));
 const order=new Map(queue.map((q,i)=>[q.suite.id,i]));results.sort((a,b)=>order.get(a.suiteId)-order.get(b.suiteId));
 assert.equal(git('rev-parse','HEAD'),commit,'HEAD moved during the run');
 const receipt={schemaVersion:1,purpose:'ACCEPTANCE_RECEIPT_NOT_APPROVAL',commit,tree,node:process.version,jobs,startedAt,finishedAt:new Date().toISOString(),issues:ids,status:results.every(x=>x.status==='passed')?'passed':'failed',results};
 const path=join(outDir,`receipt-${ids[0]}${ids.length>1?'-'+ids.at(-1):''}.json`);writeJson(path,receipt);
 const l=ledger();
 for(const id of ids){const own=results.filter(x=>x.issueId===id);l.issues[id]={...(l.issues[id]??{}),status:own.every(x=>x.status==='passed')?'READY_FOR_REVIEW':'IN_PROGRESS',commit,receipt:path.slice(root.length+1),receiptSha256:sha(readFileSync(path)),review:null};}
 writeJson(ledgerPath,l);console.log(`receipt ${path.slice(root.length+1)} ${receipt.status}`);
 return receipt;
}

function recordReview(receiptPath,reviewPath,verdict,ids){
 assert.ok(['APPROVE','BLOCK'].includes(verdict),'verdict must be APPROVE or BLOCK');
 const receipt=readJson(join(root,receiptPath)),review=readFileSync(join(root,reviewPath),'utf8'),l=ledger();
 assert.ok(review.includes(receipt.commit),'review must name the exact reviewed commit');
 for(const id of ids){
  const entry=l.issues[id];assert.ok(entry,'issue has no receipt '+id);assert.equal(entry.receipt,receiptPath,'review must target the latest receipt for '+id);
  assert.equal(entry.receiptSha256,sha(readFileSync(join(root,receiptPath))),'receipt changed after the run');
  assert.ok(receipt.results.filter(x=>x.issueId===id).every(x=>x.status==='passed')||verdict==='BLOCK','cannot approve a failed receipt');
  entry.review={path:reviewPath,sha256:sha(review),verdict,commit:receipt.commit};entry.status=verdict==='APPROVE'?'VERIFIED':'BLOCKED';
 }
 writeJson(ledgerPath,l);console.log(`${verdict} recorded for ${ids.join(', ')}`);
}

// An approval stays current while the issue's own inputs (suite files and its
// definition) are unchanged since the reviewed commit. Shared code is re-run and
// re-reviewed as a whole by the final audit (ENT-705) on the release commit.
export const ownInputs=(p,id)=>[...(p.issues.find(i=>i.id===id).suites??[]).map(s=>s.path),`config/enterprise/lifecycles/${id}.json`];
export function issueState(p,l,id,head=git('rev-parse','HEAD')){
 const entry=l.issues[id];if(!entry)return 'OPEN';
 if(entry.status==='VERIFIED'&&!entry.parent&&entry.review?.commit!==head&&git('diff','--name-only',entry.review.commit,head,'--',...ownInputs(p,id)))return 'STALE';
 return entry.status;
}
export const descendants=(p,id)=>{const issue=p.issues.find(i=>i.id===id);return (issue?.children??[]).flatMap(c=>[c,...descendants(p,c)]);};

function closeParents(reviewPath,verdict,ids){
 assert.ok(['APPROVE','BLOCK'].includes(verdict),'verdict must be APPROVE or BLOCK');
 const p=plan(),l=ledger(),head=git('rev-parse','HEAD'),review=readFileSync(join(root,reviewPath),'utf8');
 assert.ok(review.includes(head),'parent review must name the exact current commit');
 for(const id of ids){
  const issue=p.issues.find(i=>i.id===id);assert.ok(issue?.children?.length,'not a parent issue '+id);
  const open=descendants(p,id).filter(c=>issueState(p,l,c,head)!=='VERIFIED');
  assert.ok(verdict==='BLOCK'||!open.length,`${id} has descendants not verified and current: ${open.join(' ')}`);
  l.issues[id]={status:verdict==='APPROVE'?'VERIFIED':'BLOCKED',parent:true,commit:head,descendants:descendants(p,id).length,review:{path:reviewPath,sha256:sha(review),verdict,commit:head}};
 }
 writeJson(ledgerPath,l);console.log(`${verdict} recorded for parents ${ids.join(', ')}`);
}

// The release digest covers every tracked file except acceptance bookkeeping (ledger,
// receipts, reviews, release record), so recording acceptance does not change it.
export const RELEASE_EXCLUDED=['work/enterprise/acceptance-ledger.json','work/enterprise/release.json','evidence/acceptance/','work/enterprise/reviews/'];
export function releaseDigest(rev='HEAD'){
 const entries=git('ls-tree','-r',rev).split('\n').filter(Boolean).map(line=>{const [meta,path]=line.split('\t');return {path,object:meta.split(' ')[2]};});
 const included=entries.filter(x=>!RELEASE_EXCLUDED.some(e=>e.endsWith('/')?x.path.startsWith(e):x.path===e)).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
 return {files:included.length,digest:sha(included.map(x=>`${x.object} ${x.path}`).join('\n'))};
}
function recordRelease(){
 const {commit}=cleanCommit(),{files,digest}=releaseDigest(commit),p=plan(),l=ledger();
 const states=Object.fromEntries(p.issues.map(i=>[i.id,issueState(p,l,i.id,commit)]));
 writeJson(releasePath,{schemaVersion:1,purpose:'RELEASE_DIGEST_OF_ACCEPTED_SOURCE',commit,digest,files,excluded:RELEASE_EXCLUDED,issues:states,recordedAt:new Date().toISOString()});
 console.log(JSON.stringify({commit,digest,files},null,1));
}

function status(){
 const p=plan(),l=ledger(),head=git('rev-parse','HEAD'),counts={},stale=[];
 for(const issue of p.issues){const state=issueState(p,l,issue.id,head);if(state==='STALE')stale.push(issue.id);counts[state]=(counts[state]??0)+1;}
 if(stale.length)console.log('stale: '+stale.join(' '));
 console.log(JSON.stringify({head,total:p.issues.length,...counts},null,1));
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
 const [command,...rest]=process.argv.slice(2);
 if(command==='run'){let jobs=4;const args=[];for(let i=0;i<rest.length;i++){if(rest[i]==='--jobs')jobs=Number(rest[++i]);else args.push(rest[i]);}const r=await runSuites(args,jobs);process.exitCode=r.status==='passed'?0:1;}
 else if(command==='review'){const [receipt,review,verdict,...ids]=rest;recordReview(receipt,review,verdict,ids);}
 else if(command==='close'){const [review,verdict,...ids]=rest;closeParents(review,verdict,ids);}
 else if(command==='release')recordRelease();
 else if(command==='status')status();
 else{console.error('usage: accept.mjs run [--jobs N] <issue...> | review <receipt> <review.md> APPROVE|BLOCK <issue...> | close <review.md> APPROVE|BLOCK <parent...> | release | status');process.exitCode=64;}
}
