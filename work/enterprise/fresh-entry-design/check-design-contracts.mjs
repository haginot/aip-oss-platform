// Finite design-model checks only; not a product selector, approval or worker test.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';
import {parse} from 'yaml';
import {loadWorkflowFromFile} from '../../../node_modules/takt/dist/infra/config/loaders/workflowFileLoader.js';
import {validateReadonlyDefinition} from '../../../scripts/enterprise/approval.mjs';
const dir=dirname(fileURLToPath(import.meta.url));
const plan=JSON.parse(readFileSync(join(dir,'scope-and-batches.json')));
const workflow=parse(readFileSync(join(dir,'enterprise-lifecycle.proposed.yaml'),'utf8'));
const byId=new Map(plan.batches.map(b=>[b.id,b]));
const branches=new Set(['B58','B59','B60','B61']);
const core=plan.batches.slice(0,plan.batches.findIndex(b=>branches.has(b.id))).map(b=>b.id);
assert.equal(plan.schemaVersion,'fresh-entry-design/3');
assert.equal(core.length,64);
assert.equal(plan.issues.reduce((n,i)=>n+i.acceptanceIds.length,0),773);
for(const id of branches) {
  assert.equal(byId.get(id).selectionPolicy,'CONDITIONAL_FRONTIER_V2');
  assert.deepEqual(byId.get(id).requiredCorePrefix,core);
}
assert.deepEqual(byId.get('B60').dependsOnBatches,['B01','B02','B59']);
assert.deepEqual(byId.get('B61').dependsOnBatches,['B57']);
assert.deepEqual(byId.get('B61').conditionalDependencies,{
  UNTRAINED_PERMITTED_MODEL:[], ADDITIONALLY_TRAINED_ARTIFACT:['B59','B60']});
for(const id of ['B22','B23']) assert.equal(byId.get(id).selectionPolicy,'ALL_ISSUE_RELEASE_V2');

function required(target,mode,previouslyAccepted=[]) {
  const batch=byId.get(target);
  const result=new Set(batch.requiredCorePrefix);
  const visit=id=>{
    if(result.has(id))return;
    result.add(id);
    for(const dep of byId.get(id).dependsOnBatches)visit(dep);
  };
  for(const dep of batch.dependsOnBatches)visit(dep);
  for(const dep of batch.conditionalDependencies?.[mode]??[])visit(dep);
  for(const id of previouslyAccepted)visit(id);
  return result;
}
// These inputs stand for obligations proved by real validators in implementation.
// Passing booleans here is NOT a way for a real caller to assert authority.
const decision=(disposition,mode)=>({disposition,mode,authenticated:true,current:true});
const baseDecisions={B58:decision('DEFERRED'),B59:decision('DEFERRED'),
  B60:decision('DEPENDENCY_BLOCKED'),B61:decision('READY','UNTRAINED_PERMITTED_MODEL')};
function canSelect({target='B61',mode='UNTRAINED_PERMITTED_MODEL',
  currentApproved=new Set(core),decisions=baseDecisions,previouslyAccepted=[],
  pendingFailuresReviewed=true}={}) {
  if(!branches.has(target)||!pendingFailuresReviewed)return false;
  if(Object.keys(decisions).length!==4)return false;
  for(const id of branches)if(!decisions[id]?.authenticated||!decisions[id]?.current)return false;
  if(decisions[target].disposition!=='READY')return false;
  if(target==='B61'&&(!Object.hasOwn(byId.get(target).conditionalDependencies,mode)||decisions[target].mode!==mode))return false;
  return [...required(target,mode,previouslyAccepted)].every(id=>currentApproved.has(id));
}
let scenarios=0;
const check=(name,actual,expected)=>{assert.equal(actual,expected,name);scenarios++;};
check('untrained B61 with B58-B60 open',canSelect(),true);
check('B60 independent of exploration',canSelect({target:'B60',
  decisions:{...baseDecisions,B60:decision('READY')},currentApproved:new Set([...core,'B59'])}),true);
check('B60 needs accepted rights branch',canSelect({target:'B60',
  decisions:{...baseDecisions,B60:decision('READY')}}),false);
check('trained B61 requires training gates',canSelect({mode:'ADDITIONALLY_TRAINED_ARTIFACT',
  decisions:{...baseDecisions,B61:decision('READY','ADDITIONALLY_TRAINED_ARTIFACT')}}),false);
check('trained B61 with exact required gates',canSelect({mode:'ADDITIONALLY_TRAINED_ARTIFACT',
  decisions:{...baseDecisions,B61:decision('READY','ADDITIONALLY_TRAINED_ARTIFACT')},
  currentApproved:new Set([...core,'B59','B60'])}),true);
check('missing core B00 cannot be omitted',canSelect({currentApproved:new Set(core.filter(x=>x!=='B00'))}),false);
check('missing decision cannot masquerade as deferred',canSelect({decisions:{...baseDecisions,B58:undefined}}),false);
check('stale disposition rejects',canSelect({decisions:{...baseDecisions,B58:{...baseDecisions.B58,current:false}}}),false);
check('forged disposition rejects',canSelect({decisions:{...baseDecisions,B58:{...baseDecisions.B58,authenticated:false}}}),false);
check('unknown branch rejects',canSelect({target:'B99'}),false);
check('model mode mismatch rejects',canSelect({mode:'ADDITIONALLY_TRAINED_ARTIFACT'}),false);
check('later accepted branch must remain current',canSelect({target:'B60',
  decisions:{...baseDecisions,B60:decision('READY')},previouslyAccepted:['B61'],
  currentApproved:new Set([...core,'B59'])}),false);
check('failure cannot disappear under deferral',canSelect({pendingFailuresReviewed:false}),false);
const canRelease=approved=>[...core,...branches].every(id=>approved.has(id));
check('open conditional branches block release',canRelease(new Set([...core,'B61'])),false);
check('all required branches enable release prerequisite',canRelease(new Set([...core,...branches])),true);

// BF-03 transition model. Symbols below are fixture evidence, never real session
// or approval assertions. Entry-time proof and current acceptance are distinct.
assert.deepEqual([plan.resumption.newSelectionPredicate,plan.resumption.sameBatchPredicate,
  plan.resumption.completionPredicate],['SELECT_CURRENT','RESUME_REGENERATE','ACCEPT_AND_ADVANCE']);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function selectedState(target='B61') {
  const isBranch=branches.has(target);
  const members=[...(isBranch?required(target,'UNTRAINED_PERMITTED_MODEL'):
    new Set(byId.get(target).requiredCorePrefix)),target];
  const entry={input:'I0',target,members,planSemantics:'P0',mode:isBranch?'UNTRAINED_PERMITTED_MODEL':'CORE',
    facts:'F0',runtime:'R0',envelope:'E0',run:'same-fresh-run'};
  return {entry,entryAuthentic:true,entryBytesIntact:true,entryOutputsIntact:true,
    actualWriter:true,permissionCurrent:true,capacityAdmitted:true,
    input:'I0',target,members:[...members],planSemantics:'P0',mode:entry.mode,facts:'F0',
    runtime:'R0',envelope:'E0',run:'same-fresh-run',changesInEnvelope:true,
    requiredACsPreserved:true,supersedingRejection:false,unknownReview:false,
    latestAttempt:'passed',chainAuthentic:true,
    currentApproved:new Set(members),decisionsCurrent:true,candidate:null,imported:false};
}
function ordinaryEdit(s,input) {
  return {...s,input,currentApproved:new Set(),decisionsCurrent:false,candidate:null,imported:false};
}
function mayResume(s) {
  const e=s.entry;
  return s.entryAuthentic&&s.entryBytesIntact&&s.entryOutputsIntact&&s.actualWriter&&
    s.permissionCurrent&&s.capacityAdmitted&&s.changesInEnvelope&&s.requiredACsPreserved&&
    s.chainAuthentic&&!s.supersedingRejection&&!s.unknownReview&&
    ['passed','none'].includes(s.latestAttempt)&&same(s.members,e.members)&&
    ['target','planSemantics','mode','facts','runtime','envelope','run'].every(k=>s[k]===e[k]);
}
function generate(s) {
  assert.ok(mayResume(s),'regeneration admission');
  return {...s,candidate:{entry:s.entry,input:s.input,members:[...s.entry.members],
    receipts:s.entry.members.map(id=>({id,input:s.input,status:'passed'})),
    proposedDecisionInput:s.input},latestAttempt:'passed'};
}
function reviewAndImport(s,{closure=true,decisions=true,independent=true,phaseMatch=true,
  input=s.input,members=s.entry.members}={}) {
  const c=s.candidate;
  if(!c||!mayResume(s)||!closure||!decisions||!independent||!phaseMatch||
    input!==s.input||c.input!==s.input||c.proposedDecisionInput!==s.input||
    !same(c.members,members)||!same(c.members,s.entry.members)||
    !same(c.receipts.map(r=>r.id),s.entry.members)||
    c.receipts.some(r=>r.input!==s.input||r.status!=='passed'))return s;
  return {...s,currentApproved:new Set(c.members),decisionsCurrent:true,imported:true};
}
function mayAdvance(s) {
  return s.imported&&s.decisionsCurrent&&s.entry.members.every(id=>s.currentApproved.has(id));
}
const before=selectedState(),entryBytes=JSON.stringify(before.entry),edited=ordinaryEdit(before,'I1');
check('BF03 valid entry survives ordinary source edit for regeneration only',mayResume(edited),true);
check('BF03 old predicate still rejects current selection after edit',canSelect({
  currentApproved:edited.currentApproved,decisions:Object.fromEntries(Object.entries(baseDecisions)
    .map(([k,v])=>[k,{...v,current:edited.decisionsCurrent}]))}),false);
check('BF03 no advancement before regeneration',mayAdvance(edited),false);
const generated=generate(edited);
check('BF03 complete new evidence still grants no approval',mayAdvance(generated),false);
check('BF03 fixed entry unchanged by generation',JSON.stringify(generated.entry)===entryBytes,true);
check('BF03 every fixed member regenerated at I1',generated.candidate.receipts.every(r=>r.input==='I1'),true);
check('BF03 closure alone cannot commit',mayAdvance(reviewAndImport(generated,{decisions:false})),false);
check('BF03 decisions alone cannot commit',mayAdvance(reviewAndImport(generated,{closure:false})),false);
check('BF03 stale review cannot commit',mayAdvance(reviewAndImport(generated,{input:'I0'})),false);
check('BF03 self review cannot commit',mayAdvance(reviewAndImport(generated,{independent:false})),false);
check('BF03 mixed phases cannot commit',mayAdvance(reviewAndImport(generated,{phaseMatch:false})),false);
check('BF03 missing closure member cannot commit',mayAdvance(reviewAndImport(generated,{members:[]})),false);
const imported=reviewAndImport(generated);
check('BF03 exact current compound review enables advancement',mayAdvance(imported),true);
check('BF03 current selection becomes eligible only after import',canSelect({
  currentApproved:imported.currentApproved,decisions:baseDecisions}),true);
const editedAgain=ordinaryEdit(generated,'I2');
check('BF03 second ordinary edit needs no fabricated rejection',mayResume(editedAgain),true);
check('BF03 second edit revokes current eligibility',mayAdvance(editedAgain),false);
check('BF03 core-only source edit resumes',mayResume(ordinaryEdit(selectedState('B01'),'I1')),true);
check('BF03 B00 authentic empty entry resumes',mayResume(ordinaryEdit(selectedState('B00'),'I1')),true);
const coreGenerated=generate(ordinaryEdit(selectedState('B01'),'I1'));
const maySelectNextCore=s=>mayAdvance(s)&&byId.get('B02').requiredCorePrefix.every(id=>s.currentApproved.has(id));
check('BF03 actual next core B02 refused before B01 closure import',maySelectNextCore(coreGenerated),false);
check('BF03 actual next core B02 eligible after B01 closure import',maySelectNextCore(reviewAndImport(coreGenerated)),true);
for(const [field,value] of Object.entries({entryAuthentic:false,entryBytesIntact:false,
  entryOutputsIntact:false,actualWriter:false,permissionCurrent:false,capacityAdmitted:false,
  changesInEnvelope:false,requiredACsPreserved:false,chainAuthentic:false,
  supersedingRejection:true,unknownReview:true,target:'B60',members:[],planSemantics:'P1',
  mode:'ADDITIONALLY_TRAINED_ARTIFACT',facts:'F1',runtime:'R1',envelope:'E1',run:'other-run'})) {
  check('BF03 refuses changed '+field,mayResume({...edited,[field]:value}),false);
}
for(const latestAttempt of ['failed','running'])check('BF03 refuses '+latestAttempt+' tail',mayResume({...edited,latestAttempt}),false);

for(const name of ['review-architecture','review-foundation','final-audit']) {
  const step=workflow.steps.find(s=>s.name===name);
  const bootstrap=step.rules.find(r=>r.condition.startsWith('First reviewer session bootstrap only'));
  assert.equal(bootstrap.next,name);
  assert.equal(bootstrap.command_gates,'skip');
  assert.equal(step.capabilities,'readonly');
  assert.equal(step.edit,false);
  assert.ok(step.instruction.includes('SESSION_BOOTSTRAP_ONLY'));
}
const builder=workflow.steps.find(s=>s.name==='build-foundation');
const pending=builder.rules.find(r=>r.condition==='Fresh B00 initialization pending, no verification claimed');
assert.equal(pending.next,'build-foundation');
assert.notEqual(pending.command_gates,'skip');
assert.equal(builder.quality_gates[0].command,'mise exec -- node scripts/enterprise/verify.mjs batch');
const proposal=builder.rules.find(r=>r.condition.startsWith('Branch activation proposal only'));
assert.equal(proposal.next,'review-foundation');
assert.equal(proposal.command_gates,'skip');
assert.equal(builder.rules.find(r=>r.condition.startsWith('No eligible authorized batch')).next,'ABORT');
const regenerate=builder.rules.find(r=>r.condition.startsWith('Same active batch ordinary regeneration requested'));
assert.equal(regenerate.next,'review-foundation');
assert.notEqual(regenerate.command_gates,'skip');
assert.equal(workflow.steps.find(s=>s.name==='review-foundation').rules.find(r=>
  r.condition.startsWith('Compound regeneration review')).next,'build-foundation');
const budget=plan.budget;
assert.equal(budget.baseProductSteps+budget.reviewSessionBootstrapOccurrences+
  budget.initializationPendingOccurrence+budget.branchDecisionSteps,budget.nominalSteps);
assert.equal(budget.nominalSteps+budget.repairSteps+budget.handoffReserve,236);
assert.equal(workflow.max_steps,budget.proposedMaxSteps);
// Inspect actual 0.71.0 normalization as well as authored YAML. No worker runs.
const compiled=loadWorkflowFromFile(join(dir,'enterprise-lifecycle.proposed.yaml'),join(dir,'../../..'));
assert.equal(compiled.maxSteps,236);
for(const name of ['review-architecture','review-foundation','final-audit']) {
  const step=compiled.steps.find(s=>s.name===name);
  validateReadonlyDefinition(step,name);
  const rule=step.rules.find(r=>r.condition.label.startsWith('First reviewer session bootstrap only'));
  assert.equal(rule.next,name); assert.equal(rule.commandGates,'skip');
}
const compiledBuilder=compiled.steps.find(s=>s.name==='build-foundation');
const compiledPending=compiledBuilder.rules.find(r=>r.condition.label==='Fresh B00 initialization pending, no verification claimed');
assert.equal(compiledPending.next,'build-foundation');
assert.notEqual(compiledPending.commandGates,'skip');
assert.equal(compiledBuilder.qualityGates[0].command,builder.quality_gates[0].command);
const compiledRegeneration=compiledBuilder.rules.find(r=>r.condition.label.startsWith('Same active batch ordinary regeneration requested'));
assert.equal(compiledRegeneration.next,'review-foundation');
assert.notEqual(compiledRegeneration.commandGates,'skip');
console.log(JSON.stringify({status:'DESIGN_MODEL_ONLY_NOT_RUNTIME_ACCEPTANCE',scenarios,
  compiler:'installed TAKT 0.71.0',reviewerBootstrapRules:3,pendingInitializationGate:'ENABLED',issues:231,acceptanceConditions:773,
  batches:70,nominalSteps:152,maxSteps:236}));
