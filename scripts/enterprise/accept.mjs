#!/usr/bin/env node
// Lightweight acceptance runner (replaces the TAKT-session-bound writer gate).
//
//   node scripts/enterprise/accept.mjs run ENT-801 ENT-802 ...   run plan suites on a clean commit
//   node scripts/enterprise/accept.mjs review <receipt.json> <review.md> APPROVE|BLOCK <issue...>
//   node scripts/enterprise/accept.mjs status                    summarize the ledger against HEAD
//
// A receipt binds real subprocess results (exit code, TAP counts, required
// assertions, output digests) to an exact commit and tree. An issue becomes
// VERIFIED only when a separate reviewer approves that exact receipt and the
// commit is still current for the issue's inputs. Status prose never counts.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {parseTap} from './evidence.mjs';

const root=resolve(import.meta.dirname,'../..');
const sha=value=>createHash('sha256').update(value).digest('hex');
const git=(...args)=>spawnSync('git',args,{cwd:root,encoding:'utf8'}).stdout.trim();
const ledgerPath=join(root,'work/enterprise/acceptance-ledger.json');
const readJson=path=>JSON.parse(readFileSync(path,'utf8'));
const writeJson=(path,value)=>{mkdirSync(dirname(path),{recursive:true});writeFileSync(path,JSON.stringify(value,null,2)+'\n');};
const plan=()=>readJson(join(root,'work/enterprise/plan.json'));
const ledger=()=>existsSync(ledgerPath)?readJson(ledgerPath):{schemaVersion:1,purpose:'ENTERPRISE_ACCEPTANCE_LEDGER',issues:{}};

function cleanCommit(){
 const dirty=git('status','--porcelain','--untracked-files=all');
 assert.equal(dirty,'','acceptance runs only on a clean, committed tree (no receipt for uncommitted inputs)');
 return {commit:git('rev-parse','HEAD'),tree:git('rev-parse','HEAD^{tree}')};
}

function runSuites(ids){
 const p=plan(),{commit,tree}=cleanCommit(),startedAt=new Date().toISOString(),results=[];
 const outDir=join(root,'evidence/acceptance',commit.slice(0,12));
 for(const issueId of ids){
  const issue=p.issues.find(i=>i.id===issueId);assert.ok(issue,'unknown issue '+issueId);assert.ok(issue.suites.length,'issue has no executable suites '+issueId);
  for(const suite of issue.suites){
   assert.ok(existsSync(join(root,suite.path)),`missing suite file ${suite.path}`);
   const begin=Date.now(),r=spawnSync(suite.command[0],suite.command.slice(1),{cwd:root,encoding:'utf8',timeout:1_800_000,maxBuffer:64*1024*1024,env:{...process.env,NODE_TEST_CONTEXT:undefined}});
   const stdout=r.stdout??'',stderr=r.stderr??'';let tap=null,error=null;
   try{tap=parseTap(stdout,suite.requiredAssertions);}catch(e){error=e.message;}
   const status=r.status===0&&r.signal===null&&!r.error&&tap?'passed':'failed';
   const tapFile=join(outDir,suite.id+'.tap');mkdirSync(outDir,{recursive:true});writeFileSync(tapFile,stdout);
   results.push({issueId,suiteId:suite.id,argv:suite.command,exitCode:r.status,signal:r.signal,error:r.error?.message??error,durationMs:Date.now()-begin,
    tests:tap?.tests??null,passed:tap?.passed??null,requiredAssertions:suite.requiredAssertions,tapFile:tapFile.slice(root.length+1),stdoutSha256:sha(stdout),stderrSha256:sha(stderr),status});
   console.log(`${status==='passed'?'PASS':'FAIL'} ${suite.id} ${tap?`${tap.passed}/${tap.tests}`:error??'no TAP'} (${Math.round((Date.now()-begin)/1000)}s)`);
  }
 }
 assert.equal(git('rev-parse','HEAD'),commit,'HEAD moved during the run');
 const receipt={schemaVersion:1,purpose:'ACCEPTANCE_RECEIPT_NOT_APPROVAL',commit,tree,node:process.version,startedAt,finishedAt:new Date().toISOString(),issues:ids,status:results.every(x=>x.status==='passed')?'passed':'failed',results};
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
const ownInputs=(p,id)=>[...p.issues.find(i=>i.id===id).suites.map(s=>s.path),`config/enterprise/lifecycles/${id}.json`];
function status(){
 const p=plan(),l=ledger(),head=git('rev-parse','HEAD'),counts={},stale=[];
 for(const [id,entry] of Object.entries(l.issues)){
  let state=entry.status;
  if(state==='VERIFIED'&&entry.review.commit!==head&&git('diff','--name-only',entry.review.commit,head,'--',...ownInputs(p,id))){state='STALE';stale.push(id);}
  counts[state]=(counts[state]??0)+1;
 }
 if(stale.length)console.log('stale: '+stale.join(' '));
 const total=p.issues.length;console.log(JSON.stringify({head,total,...counts,open:total-Object.keys(l.issues).length},null,1));
}

const [command,...args]=process.argv.slice(2);
if(command==='run'){const r=runSuites(args);process.exitCode=r.status==='passed'?0:1;}
else if(command==='review'){const [receipt,review,verdict,...ids]=args;recordReview(receipt,review,verdict,ids);}
else if(command==='status')status();
else{console.error('usage: accept.mjs run <issue...> | review <receipt> <review.md> APPROVE|BLOCK <issue...> | status');process.exitCode=64;}
