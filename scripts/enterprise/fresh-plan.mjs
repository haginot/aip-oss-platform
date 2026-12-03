// Versioned current contract. Historical plan/catalog/validators remain untouched.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {hash, confined} from './evidence.mjs';
const projectionPath='work/enterprise/fresh-entry-design/scope-and-batches.json';
const snapshotPath='work/enterprise/management-input-20261113';
const historical='work/enterprise/fresh-entry-design/historical';
const read=(root,p)=>JSON.parse(fs.readFileSync(confined(root,p)));
const bytes=(root,p)=>fs.readFileSync(confined(root,p));
export const currentContractPaths=['ARCHITECTURE.md','SESSION_BOOTSTRAP.md','SELECTION_V2.md','RESUME_V2.md',
 'v5/ARCHITECTURE.md','v5/IMPLEMENTATION_HANDOFF.md','v5/review-manifest.json',
 'prospective/ARCHITECTURE.md','prospective/CONTRACTS.md','prospective/QUALIFICATION.md','prospective/CAPACITY.md',
 'v7/ARCHITECTURE.md','v7/CAPACITY.md','v7/QUALIFICATION.md','v7/contracts.json',
 'v8/ARCHITECTURE.md','v8/CAPACITY.md','v8/QUALIFICATION.md','v8/contracts.json'];
export const currentContractDigest=root=>hash(JSON.stringify(currentContractPaths.map(path=>({path,sha256:hash(bytes(root,'work/enterprise/fresh-entry-design/'+path))}))));
export function currentContracts(root) {
  const projection=read(root,projectionPath), catalog=read(root,`${snapshotPath}/work/enterprise/backlog.json`);
  const manifest=read(root,`${snapshotPath}/manifest.json`);
  assert.deepEqual([manifest.revision,manifest.issues,manifest.businessUseCases],[7,231,133]);
  for(const [p,e] of Object.entries(manifest.files)) {
    const raw=bytes(root,`${snapshotPath}/work/enterprise/${p}`);
    assert.equal(raw.length,e.bytes,`snapshot bytes ${p}`);assert.equal(hash(raw),e.sha256,`snapshot hash ${p}`);
  }
  const archive=read(root,`${historical}/manifest.json`);
  for(const e of archive.entries)assert.equal(hash(bytes(root,`${historical}/${e.path}`)),e.sha256,`historical contract ${e.path}`);
  const old=read(root,`${historical}/work/enterprise/plan.json`), oldCoverage=read(root,`${historical}/work/enterprise/coverage.json`);
  const github=read(root,'work/enterprise/github-open-20261113.json');
  assert.equal(github.repository,'haginot/aip-oss-platform');assert.equal(github.issues.length,22);
  assert.deepEqual(projection.issues.map(i=>i.original),catalog.items,'exact original objects');
  const issues=projection.issues.map(p=>{
    const i=p.original, prior=old.issues.find(x=>x.id===i.id);
    const suites=prior?.suites??p.proposedTests.map((s,n)=>({...s,id:`${i.id}.${n?'browser':'contract'}`}));
    const acceptanceTests=prior?.acceptanceTests??i.acceptance.map((text,n)=>({id:`${i.id}/AC-${String(n+1).padStart(2,'0')}`,text,
      suiteIds:suites.map(s=>s.id),assertionName:`${i.id} AC-${String(n+1).padStart(2,'0')}`,
      verification:i.children.length?'ALL_DESCENDANTS_AND_PARENT_DEMO_REVIEW':'EXECUTE_NAMED_ASSERTIONS_AND_INDEPENDENT_REVIEW'}));
    assert.equal(hash(bytes(root,p.sourceSpec.path)),p.sourceSpec.sha256,`exact specification ${i.id}`);
    if(p.github){const g=github.issues.find(g=>g.id===i.id);assert(g);assert.equal(hash(g.body),p.github.bodySha256);assert.equal(g.number,p.github.number);}
    return {...i,originalAcceptance:i.acceptance,sourceSpec:p.sourceSpec.path,sourceSpecSha256:p.sourceSpec.sha256,
      expandedLeafDependencies:p.expandedLeafDependencies,batchId:p.batchId,suites,acceptanceTests,github:p.github,
      currentAcceptance:'NONE',models:{implementation:'gpt-6-astra/high',review:'gpt-6-astra/high'}};
  });
  const plan={schemaVersion:2,entryMode:'fresh-project',scopeRevision:7,status:'CURRENT_CONTRACT_NOT_ACCEPTANCE',
    branch:old.branch,githubRepository:github.repository,coverage:'work/enterprise/coverage.json',issues,batches:projection.batches,
    budget:projection.budget,conditionalSelection:projection.conditionalSelection,resumption:projection.resumption,
    protectedFiles:old.protectedFiles,sourceSnapshots:[...old.sourceSnapshots.filter(x=>['PRODUCT_GOAL.md','evidence/FAILURES.md'].includes(x.path)),
      ...[`${snapshotPath}/manifest.json`,'work/enterprise/github-open-20261113.json',projectionPath].map(path=>({path,sha256:hash(bytes(root,path))}))],
    historicalContracts:{path:`${historical}/manifest.json`,sha256:hash(bytes(root,`${historical}/manifest.json`)),status:'UNAUTHENTICATED_HISTORY'},
    contractDigest:currentContractDigest(root),
    currentIndependentArchitectureApproval:null};
  const coverage={schemaVersion:2,scopeRevision:7,status:'PLANNED_NOT_ACCEPTED',
    businessUseCases:issues.filter(i=>i.kind==='use-case').map(i=>oldCoverage.businessUseCases.find(r=>r.issueId===i.id)??
      {issueId:i.id,sourceSpec:i.sourceSpec,acceptanceIds:i.acceptanceTests.map(a=>a.id),suites:i.suites.map(s=>s.id),status:'PLANNED_NOT_EXECUTED'}),
    crossDomain:oldCoverage.crossDomain,requestedScenarios:oldCoverage.requestedScenarios,
    currentRequestedScenarios:Object.keys(manifest.files).filter(p=>p.startsWith('requested-scenarios/')).map(p=>({path:`${snapshotPath}/work/enterprise/${p}`,...manifest.files[p]})),
    allIssues:issues.map(i=>({id:i.id,parent:i.parent,children:i.children,batchId:i.batchId,acceptanceIds:i.acceptanceTests.map(a=>a.id)}))};
  return {plan,catalog,coverage};
}
export function validateCurrentPlan(root,plan,coverage,{ready=false}={}) {
  const expected=currentContracts(root);
  // Exact original obligations and topology; additions to suites may be reviewed,
  // but removing an old assertion/command is never an ordinary implementation edit.
  for(const key of ['schemaVersion','entryMode','scopeRevision','githubRepository','budget','batches','protectedFiles','conditionalSelection','resumption','historicalContracts','contractDigest'])
    assert.deepEqual(plan[key],expected.plan[key],`current plan ${key}`);
  assert.deepEqual(plan.issues.map(i=>i.id),expected.plan.issues.map(i=>i.id),'231 exact issues');
  for(const [n,issue] of plan.issues.entries()){
    const original=expected.plan.issues[n];
    for(const key of ['parent','children','dependsOn','expandedLeafDependencies','originalAcceptance','sourceSpec','sourceSpecSha256','batchId','github'])
      assert.deepEqual(issue[key],original[key],`${issue.id} ${key}`);
    assert.deepEqual(issue.acceptanceTests,original.acceptanceTests,`${issue.id} original AC mapping`);
    for(const s of original.suites){
      const actual=issue.suites.find(x=>x.id===s.id);assert(actual,`missing suite ${s.id}`);
      assert.deepEqual(actual.command,s.command,`changed original command ${s.id}`);
      for(const a of s.requiredAssertions)assert(actual.requiredAssertions.includes(a),`missing original assertion ${a}`);
    }
    if(ready&&!issue.children.length)for(const s of issue.suites){
      assert(s.command.length&&s.requiredAssertions.length,`empty suite ${s.id}`);
      assert(fs.statSync(confined(root,s.path)).isFile(),`missing implementation ${s.id}`);
    }
  }
  assert.deepEqual(coverage,expected.coverage,'current coverage');
  const leaves=plan.issues.filter(i=>!i.children.length), assigned=plan.batches.flatMap(b=>b.issueIds);
  assert.equal(new Set(assigned).size,202);assert.deepEqual([...assigned].sort(),leaves.map(i=>i.id).sort());
  const ordered=new Map(assigned.map((id,n)=>[id,n]));
  for(const i of leaves)for(const d of i.expandedLeafDependencies)assert(ordered.get(d)<ordered.get(i.id),`dependency ${i.id}/${d}`);
  for(const p of plan.protectedFiles)assert.equal(hash(bytes(root,p.path)),p.sha256,`protected ${p.path}`);
  return {status:ready?'IMPLEMENTATION_PATHS_PRESENT_NOT_ACCEPTANCE':'CURRENT_DESIGN_VALID_NOT_ACCEPTANCE',issues:231,leaves:202,
    acceptance:plan.issues.reduce((n,i)=>n+i.originalAcceptance.length,0),businessUseCases:133,batches:70,maxSteps:236};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const root=resolve(import.meta.dirname,'../..'), args=process.argv.slice(2);
  assert(args.length===1&&['check','write','ready'].includes(args[0]),'usage: fresh-plan.mjs check|write|ready');
  const contracts=currentContracts(root);
  if(args[0]==='write'){
    fs.mkdirSync(resolve(root,'work/enterprise/fresh'),{recursive:true});
    for(const [name,value] of Object.entries(contracts))fs.writeFileSync(resolve(root,`work/enterprise/fresh/${name}.json`),JSON.stringify(value,null,2)+'\n');
  }
  console.log(JSON.stringify(validateCurrentPlan(root,contracts.plan,contracts.coverage,{ready:args[0]==='ready'})));
}
