// Deployment readiness (ENT-704). The repository is verified only with synthetic data,
// reference systems and a local node. Production readiness therefore fails closed until
// every deployment prerequisite is verified with evidence and every company-specific
// legal/regulatory setting is confirmed by its named confirmer.
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const STATUSES=new Set(['NOT_VERIFIED','VERIFIED']),POLICY=new Set(['UNCONFIRMED_TEMPLATE','CONFIRMED']);
const nonEmpty=v=>typeof v==='string'&&v.trim().length>0;
const dated=v=>nonEmpty(v)&&Number.isFinite(Date.parse(v));

export function readRegisters(root){
 const read=path=>JSON.parse(readFileSync(new URL(path,root),'utf8'));
 return {prerequisites:read('config/enterprise/deployment-prerequisites.json'),policy:read('config/enterprise/company-policy.json')};
}

// Returns {ready, blockers, problems}. Problems are malformed entries; blockers are
// well-formed entries that are not yet verified or confirmed.
export function deploymentReadiness({prerequisites,policy},definitionIds){
 const blockers=[],problems=[];
 for(const p of prerequisites.prerequisites??[]){
  if(!nonEmpty(p.id)||!nonEmpty(p.owner)||!nonEmpty(p.requirement)||!STATUSES.has(p.status)){problems.push({prerequisite:p.id??null,problem:'malformed'});continue;}
  if(p.status==='VERIFIED'&&!(nonEmpty(p.verifiedBy)&&dated(p.verifiedAt)&&nonEmpty(p.evidence)))problems.push({prerequisite:p.id,problem:'verified-without-evidence'});
  else if(p.status!=='VERIFIED')blockers.push({prerequisite:p.id,owner:p.owner});
 }
 for(const required of ['sso','connections','keys','real-data','rpo-rto','company-policy'])if(!(prerequisites.prerequisites??[]).some(p=>p.id===required))problems.push({prerequisite:required,problem:'missing'});
 if(policy.legalGuarantee!==false)problems.push({policy:'*',problem:'presented-as-legal-guarantee'});
 const covered=new Set();
 for(const e of policy.policies??[]){
  covered.add(e.definition);
  if(!POLICY.has(e.status)||!Array.isArray(e.rules)||!e.rules.length||e.rules.some(r=>!nonEmpty(r.kind)||!nonEmpty(r.confirmer))||!e.rules.some(r=>r.kind==='retention')){problems.push({policy:e.definition,problem:'malformed'});continue;}
  if(e.status==='CONFIRMED'&&!(nonEmpty(e.confirmedBy)&&dated(e.confirmedAt)&&nonEmpty(e.basis)))problems.push({policy:e.definition,problem:'confirmed-without-basis'});
  else if(e.status!=='CONFIRMED')blockers.push({policy:e.definition,confirmers:[...new Set(e.rules.map(r=>r.confirmer))]});
 }
 for(const id of definitionIds)if(!covered.has(id))problems.push({policy:id,problem:'definition-without-company-policy'});
 return {ready:blockers.length===0&&problems.length===0,blockers,problems};
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
 const root=new URL('../../',import.meta.url);const {lifecycleDefinitions}=await import('../../src/enterprise/lifecycle.mjs');
 const result=deploymentReadiness(readRegisters(root),[...lifecycleDefinitions.keys()]);
 console.log(JSON.stringify({ready:result.ready,blockers:result.blockers.length,problems:result.problems,prerequisitesPending:result.blockers.filter(b=>b.prerequisite).map(b=>b.prerequisite)},null,1));
 process.exitCode=result.ready?0:1;
}
