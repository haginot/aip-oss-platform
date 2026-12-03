// ENT-2404 scenario comparison, ENT-2405 approval and reflection into change
// proposals, ENT-2406 rolling forecasts and effect tracking.
//
// Initiatives are compared only when every simulation used the same as-of data and
// definitions. Probabilistic results (quantiles, target probability, tail loss,
// computed from the stored draws) are kept apart from deterministic
// pessimistic/base/optimistic scenarios, and sensitivities are labelled as
// associations, never causal effects. An approved decision is reflected only as
// change PROPOSALS (budget and headcount); a simulation never changes a confirmed
// budget, an order, a hire or spending. Rolling forecasts append immutable snapshots
// and lower their validity on drift, extrapolation or deviating assumptions, which
// opens a review for the owner.
import {exact,fail,digest} from '../contracts.mjs';
import {id} from './contracts.mjs';
import * as engine from './simulation-engine.mjs';
import {now,time,text,list,finite,month,addMonths,monthStart,nextMonth,ownScope,mergeConstraints,load,findObject,insert,save,summary,who,same,expectRevision} from './planning-store.mjs';
import {asOfRows} from './planning-semantic.mjs';
import {ownConstraints} from './simulation-models.mjs';
import {jobSamples,jobUsable} from './simulation-jobs.mjs';
import {predictRow} from './forecasting.mjs';

const round=x=>x===null||x===undefined||!Number.isFinite(x)?null:Number(x.toPrecision(10));
const CAUSAL_NOTE='感度と施策間の差はモデル前提と観測上の関連に基づく試算であり、施策の因果効果ではありません。';

// --- ENT-2404 ------------------------------------------------------------------
function distribution(x,target){
 const sorted=Float64Array.from(x).sort(),q=p=>engine.quantile(sorted,p),n=x.length;let hits=0,tail=0,tn=0;const p05=q(0.05);
 for(const v of x){if(target!==undefined&&v>=target)hits++;if(v<=p05){tail+=v;tn++;}}
 const lo=sorted[0],hi=sorted[n-1],bins=Array.from({length:10},(_,i)=>({from:round(lo+(hi-lo)*i/10),to:round(lo+(hi-lo)*(i+1)/10),share:0}));
 for(const v of x)bins[Math.min(9,Math.floor((v-lo)/((hi-lo)||1)*10))].share+=1/n;
 return {mean:round(x.reduce((s,v)=>s+v,0)/n),p05:round(p05),p50:round(q(0.5)),p95:round(q(0.95)),targetProbability:target===undefined?null:round(hits/n),tailLoss5:round(tail/tn),histogram:bins.map(b=>({...b,share:round(b.share)}))};
}
// Deterministic scenarios: each variable at a fixed marginal quantile, chosen by the
// sign of its rank association with the target output; no sampling, no probability.
function scenarios(spec,result,output){
 const vars=spec.order.variables,sign=v=>Math.sign(result.outputs[output].sensitivity[v]??0)||1;
 const at=p=>Object.fromEntries(vars.map(v=>[v,engine.marginalQuantile(spec,v,sign(v)>0?p:1-p)]));
 return {pessimistic:{inputs:at(0.1),outputs:engine.evaluate(spec,at(0.1))},base:{inputs:at(0.5),outputs:engine.evaluate(spec,at(0.5))},optimistic:{inputs:at(0.9),outputs:engine.evaluate(spec,at(0.9))},
  kind:'deterministic-scenario',note:'各変数を固定値（10%/50%/90%点）に置いた試算。確率的な結果ではありません。'};
}
async function compare(k,r,c,b){
 exact(b,['id','scope','initiatives','outputs','target','assumptionChanges','claim'],['id','scope','initiatives','outputs','target']);id(b.id);ownScope(c,b.scope);
 if(b.claim!==undefined&&b.claim!=='association')fail('CAUSAL_CLAIM_UNSUPPORTED',{reason:'an observational or simulated difference cannot be presented as a causal effect'});
 list(b.initiatives,6);if(b.initiatives.length<2)fail('INVALID_ARGUMENT');list(b.outputs,6).forEach(o=>{if(typeof o!=='string')fail('INVALID_ARGUMENT');});
 exact(b.target,['output','value']);finite(b.target.value);if(!b.outputs.includes(b.target.output))fail('INVALID_ARGUMENT');
 const known=new Set((await asOfRows(k,r,c,'initiative',now(k),'simulation')).map(x=>x.data.values.initiative));
 const loadJob=async key=>{const j=await load(k,r,c,key,{kind:'job'});if(!await jobUsable(r,c,j))fail('INVALID_STATE',{reason:'only complete, current simulation results can be compared',job:key,state:j.state});return j;};
 const entries=[];
 for(const i of b.initiatives){exact(i,['initiative','job']);const job=await loadJob(i.job);if(!known.has(i.initiative))fail('INVALID_REFERENCE',{initiative:i.initiative});entries.push({initiative:i.initiative,job});}
 if(new Set(entries.map(e=>e.initiative)).size!==entries.length)fail('DOUBLE_COUNT');
 // Same as-of data and definitions for every initiative.
 const basis=j=>({asOf:j.data.snapshot.asOf,definitions:j.data.snapshot.definitions});const first=basis(entries[0].job);
 for(const e of entries){const x=basis(e.job);if(digest(x.asOf)!==digest(first.asOf))fail('ASOF_MISMATCH',{initiative:e.initiative});if(digest(x.definitions)!==digest(first.definitions))fail('DEFINITION_MISMATCH',{initiative:e.initiative});
  for(const o of b.outputs)if(!e.job.data.spec.outputs[o])fail('INVALID_ARGUMENT',{reason:'output missing',initiative:e.initiative,output:o});}
 const results=[];
 for(const e of entries){const samples=await jobSamples(r,c,e.job),res=e.job.data.result;
  results.push({initiative:e.initiative,job:e.job.id,resultDigest:e.job.data.resultDigest,seed:e.job.data.snapshot.seed,trials:e.job.data.snapshot.trials,
   probabilistic:Object.fromEntries(b.outputs.map(o=>[o,distribution(samples[o],o===b.target.output?b.target.value:undefined)])),
   uncertainty:res.outputs[b.target.output].uncertainty,sensitivity:{kind:'rank-association',values:res.outputs[b.target.output].sensitivity},
   correlation:res.correlation,shocks:res.shocks,constraints:res.constraints,scenarios:scenarios(e.job.data.spec,res,b.target.output)});}
 const base=results[0].probabilistic[b.target.output].mean;
 for(const x of results)x.differenceFromFirst={output:b.target.output,mean:round(x.probabilistic[b.target.output].mean-base),kind:'model-difference',causal:false};
 const changes=[];
 for(const a of list(b.assumptionChanges??[],6)){exact(a,['initiative','job','description']);text(a.description,200);const main=results.find(x=>x.initiative===a.initiative);if(!main)fail('INVALID_ARGUMENT');
  const j=await loadJob(a.job);if(digest(basis(j).asOf)!==digest(first.asOf)||digest(basis(j).definitions)!==digest(first.definitions))fail('ASOF_MISMATCH');
  const d=distribution((await jobSamples(r,c,j))[b.target.output],b.target.value),m=main.probabilistic[b.target.output];
  changes.push({initiative:a.initiative,description:a.description,job:j.id,resultDigest:j.data.resultDigest,mean:{before:m.mean,after:d.mean,change:round(d.mean-m.mean)},p05:{before:m.p05,after:d.p05,change:round(d.p05-m.p05)},targetProbability:{before:m.targetProbability,after:d.targetProbability}});}
 return {asOf:first.asOf,definitions:first.definitions,target:b.target,outputs:b.outputs,results,assumptionChanges:changes,interpretation:{causal:false,note:CAUSAL_NOTE},
  constraints:mergeConstraints(ownConstraints(b.scope,'simulation'),...entries.map(e=>e.job.data.constraints))};
}
async function comparisonCurrent(k,r,c,x){for(const res of x.data.results){const j=await findObject(r,c,res.job);if(!j||j.data.resultDigest!==res.resultDigest||!await jobUsable(r,c,j))return false;}return true;}

// --- ENT-2405 ----------------------------------------------------------------------
function proposalContent(b){
 const changes=b.changes;exact(changes,['budget','headcount'],[]);
 if(changes.budget){exact(changes.budget,['budget','lines']);id(changes.budget.budget);list(changes.budget.lines,20).forEach(l=>{exact(l,['key','field','value']);text(l.key,200);if(!['units','price','retention','unitCost','headcount','costPerHead'].includes(l.field))fail('INVALID_ARGUMENT');finite(l.value,{min:0});});}
 if(changes.headcount){exact(changes.headcount,['additions']);list(changes.headcount.additions,20).forEach(a=>{exact(a,['business','skill','count','from']);id(a.business);id(a.skill);finite(a.count,{min:1,max:100});month(a.from);});}
 if(!changes.budget&&!changes.headcount)fail('INVALID_ARGUMENT',{reason:'a decision must name the plan changes it proposes'});
 return {choice:b.choice,basis:text(b.basis,500),constraints:list(b.constraints,10).map(x=>text(x,200)),risks:list(b.risks,10).map(x=>text(x,200)),owner:b.owner,changes};
}
const decisionDigest=x=>digest({comparison:x.data.comparison,comparisonDigests:x.data.comparisonDigests,...x.data.content});
async function reflectTarget(k,r,c,x,target,actionId){
 const existing=await r.one('SELECT * FROM enterprise_planning_reflections WHERE tenant=$1 AND decision=$2 AND target=$3',[c.tenant,x.id,target]);
 // A duplicate event or a restart finds the existing proposal: never a second one.
 if(existing?.state==='PROPOSED')return {target,state:'PROPOSED',proposal:existing.proposal,duplicate:true};
 const content=x.data.content,key=`${x.id}-${target}`;
 try{
  let data;
  if(target==='budget'){
   const budget=await load(k,r,c,content.changes.budget.budget,{kind:'budget'});if(budget.state!=='CONFIRMED')fail('INVALID_STATE',{reason:'changes are proposed against a confirmed budget'});
   // The proposal is built on the confirmed version seen at approval; a budget confirmed since is a conflict.
   if(budget.data.confirmed.digest!==x.data.baseBudgetDigest)fail('CONFLICT',{reason:'the confirmed budget changed after the decision was approved'});
   const lines=budget.data.versions.find(v=>v.version===budget.data.confirmed.version).lines;for(const l of content.changes.budget.lines)if(!lines.some(y=>y.key===l.key))fail('INVALID_REFERENCE',{line:l.key});
   // Two open proposals may not change the same line of the same confirmed budget.
   const open=await r.query("SELECT id,data FROM enterprise_planning_objects WHERE tenant=$1 AND kind='proposal' AND state='PROPOSED' AND data->>'budget'=$2 AND id<>$3",[c.tenant,budget.id,key]);
   const mine=new Set(content.changes.budget.lines.map(l=>l.key)),clash=open.find(o=>o.data.lines.some(l=>mine.has(l.key)));if(clash)fail('CONFLICT',{reason:'another open proposal changes the same budget line',proposal:clash.id});
   data={target:'budget',budget:budget.id,baseVersion:budget.data.confirmed.version,baseDigest:budget.data.confirmed.digest,lines:content.changes.budget.lines};
  }else data={target:'headcount',additions:content.changes.headcount.additions,note:'採用の申請案。採用・発注・支出は実行されません。'};
  const p=await insert(k,r,c,{id:key,kind:'proposal',scope:x.scope,state:'PROPOSED',data:{...data,decision:x.id,decisionRevision:x.revision,decisionDigest:x.data.approval.digest,constraints:x.data.constraints}},actionId,{event:'CHANGE_PROPOSED',decision:x.id});
  if(existing)await r.query("UPDATE enterprise_planning_reflections SET state='PROPOSED',proposal=$4,decision_revision=$5,data=$6,action_id=$7 WHERE tenant=$1 AND decision=$2 AND target=$3",[c.tenant,x.id,target,p.id,x.revision,JSON.stringify({at:now(k)}),actionId]);
  else await r.query("INSERT INTO enterprise_planning_reflections VALUES($1,$2,$3,$4,$5,'PROPOSED',$6,$7)",[c.tenant,x.id,target,x.revision,p.id,JSON.stringify({at:now(k)}),actionId]);
  return {target,state:'PROPOSED',proposal:p.id};
 }catch(error){
  if(!['CONFLICT','INVALID_STATE','INVALID_REFERENCE','NOT_FOUND'].includes(error.code))throw error;
  // A failed target is recorded and retried later; targets already proposed stay.
  if(existing)await r.query("UPDATE enterprise_planning_reflections SET state='FAILED',data=$4,action_id=$5 WHERE tenant=$1 AND decision=$2 AND target=$3",[c.tenant,x.id,target,JSON.stringify({at:now(k),code:error.code}),actionId]);
  else await r.query("INSERT INTO enterprise_planning_reflections VALUES($1,$2,$3,$4,'-','FAILED',$5,$6)",[c.tenant,x.id,target,x.revision,JSON.stringify({at:now(k),code:error.code}),actionId]);
  return {target,state:'FAILED',code:error.code};
 }
}

// --- ENT-2406 -------------------------------------------------------------------------
async function roll(k,r,c,x,b,actionId){
 const asOf=time(b.asOf);if(Date.parse(asOf)>k.clock())fail('FUTURE_INFORMATION');
 const m=await load(k,r,c,x.data.model,{kind:'forecast'});const approval=m.data.approval;
 // A forecast made at T may not use a model trained on data recorded after T.
 if(Date.parse(m.data.dataset.asOf)>Date.parse(asOf))fail('FUTURE_INFORMATION',{reason:'the model was trained on data recorded after the forecast time'});
 if(x.data.snapshots.length&&Date.parse(asOf)<=Date.parse(x.data.snapshots.at(-1).asOf))fail('INVALID_ARGUMENT',{reason:'forecast times only move forward'});
 const names=m.data.features.map(f=>f.name),target=m.data.target,entityKeys=m.data.dataset?Object.keys(m.data.evaluation?.predictions?.[0]?.entity??{}):[];
 // Every version known at asOf, so each feature uses the value available at the forecast time.
 const rows=await r.query('SELECT * FROM enterprise_planning_records WHERE tenant=$1 AND type=$2 AND recorded_at<=$3 ORDER BY id,version',[c.tenant,target.type,asOf]);
 const visible=new Map();for(const y of (await asOfRows(k,r,c,target.type,asOf,'forecast')))visible.set(y.id,true);
 const latest=new Map();for(const y of rows)if(visible.has(y.id))latest.set(y.id,y);
 const value=(entity,p)=>{const y=[...latest.values()].find(z=>entityKeys.every(n=>z.data.values[n]===entity[n])&&z.data.values.month===p);return y?y.data.values[target.measure]:null;};
 const entities=[...new Map([...latest.values()].map(y=>[JSON.stringify(entityKeys.map(n=>y.data.values[n])),Object.fromEntries(entityKeys.map(n=>[n,y.data.values[n]]))])).values()].filter(e=>!x.data.entity||digest(e)===digest(x.data.entity));
 const lastClosed=[...latest.values()].reduce((mx,y)=>y.data.values.month>mx?y.data.values.month:mx,'0000-01'),periods=[nextMonth(lastClosed),addMonths(lastClosed,2)];
 const ranges=m.data.evaluation.checks.extrapolation.ranges,predictions=[];
 for(const e of entities)for(const p of periods){
  const features=Object.fromEntries(m.data.features.map(f=>[f.name,value(e,addMonths(p,-f.lag))]));if(Object.values(features).some(v=>v===null))continue;
  const outside=names.filter(n=>features[n]<ranges[n][0]||features[n]>ranges[n][1]);predictions.push({entity:e,period:p,features,...predictRow(m.data.model,names,features),extrapolated:outside});
 }
 // Validity: model expiry, accuracy of earlier snapshots now known, extrapolation and assumptions.
 const reasons=[];if(m.state!=='APPROVED'||Date.parse(approval.expiresAt)<=k.clock())reasons.push({check:'MODEL_NOT_APPROVED_OR_EXPIRED'});
 const known=evaluateSnapshots(x.data.snapshots,(e,p)=>value(e,p));const recent=known.flatMap(s=>s.rows).slice(-12);
 const a=m.data.declaration.accuracy;
 if(recent.length>=3&&a.metric==='mape'){const mape=recent.reduce((s,y)=>s+y.ape,0)/recent.length;if(mape>a.max)reasons.push({check:'MODEL_DRIFT',mape:round(mape),declared:a.max});}
 const extrapolated=predictions.filter(p=>p.extrapolated.length).length;if(extrapolated)reasons.push({check:'EXTRAPOLATION',rows:extrapolated});
 const missing=entities.length*periods.length-predictions.length;if(missing)reasons.push({check:'DATA_MISSING',rows:missing});
 const kpis=await asOfRows(k,r,c,'kpi',asOf,'forecast');
 for(const s of x.data.assumptions){const obs=kpis.filter(y=>y.data.values.business===s.business&&y.data.values.metric===s.metric).sort((p,q)=>p.data.values.month.localeCompare(q.data.values.month)).at(-1);
  if(obs&&Math.abs(obs.data.values.value-s.expected)>s.tolerance)reasons.push({check:'ASSUMPTION_DEVIATION',name:s.name,expected:s.expected,observed:obs.data.values.value,record:{id:obs.id,version:obs.version}});}
 const validity=reasons.some(y=>['MODEL_DRIFT','MODEL_NOT_APPROVED_OR_EXPIRED'].includes(y.check))?'INVALID':reasons.length?'DEGRADED':'VALID';
 const snapshot={number:x.data.snapshots.length+1,asOf,madeAt:now(k),model:{id:m.id,digest:m.data.modelDigest},periods,predictions,validity,reasons};snapshot.digest=digest(snapshot);
 x.data.snapshots.push(snapshot);x.state=validity;
 if(validity!=='VALID')x.data.reviews.push({id:`review-${x.data.reviews.length+1}`,snapshot:snapshot.number,openedAt:now(k),owner:x.data.owner,reasons:reasons.map(y=>y.check),state:'OPEN',due:new Date(k.clock()+7*86400000).toISOString()});
 return save(k,r,c,x,actionId,{event:'FORECAST_ROLLED',snapshot:snapshot.number,validity,reasons:reasons.map(y=>y.check)});
}
function evaluateSnapshots(snapshots,actual){
 return snapshots.map(s=>({snapshot:s.number,asOf:s.asOf,rows:s.predictions.map(p=>{const y=actual(p.entity,p.period);if(y===null||p.predicted===undefined)return null;return {entity:p.entity,period:p.period,predicted:p.predicted,lower:p.lower,upper:p.upper,actual:y,error:round(y-p.predicted),ape:round(Math.abs(y-p.predicted)/Math.abs(y)),covered:y>=p.lower&&y<=p.upper};}).filter(Boolean)}));
}

export async function run(k,u,r,c,op,b,actionId){
 if(op==='scenarioCompare'){
  const result=await compare(k,r,c,b);
  return view(k,r,c,await insert(k,r,c,{id:b.id,kind:'comparison',scope:b.scope,state:'CURRENT',data:result},actionId,{event:'COMPARED',initiatives:result.results.map(x=>x.initiative)}));
 }
 if(op==='decisionPropose'){
  exact(b,['id','scope','comparison','choice','basis','constraints','risks','owner','changes']);id(b.id);ownScope(c,b.scope);
  const cmp=await load(k,r,c,b.comparison,{kind:'comparison'});if(!await comparisonCurrent(k,r,c,cmp))fail('STALE_INPUT');
  if(!cmp.data.results.some(x=>x.initiative===b.choice))fail('INVALID_ARGUMENT',{reason:'the chosen initiative was not compared'});if(!await u.principal(id(b.owner)))fail('INVALID_ARGUMENT',{reason:'owner'});
  const content=proposalContent(b);let baseBudgetDigest=null;
  if(content.changes.budget){const budget=await load(k,r,c,content.changes.budget.budget,{kind:'budget'});if(budget.state!=='CONFIRMED')fail('INVALID_STATE');baseBudgetDigest=budget.data.confirmed.digest;}
  const data={comparison:cmp.id,comparisonDigests:cmp.data.results.map(x=>x.resultDigest),content,baseBudgetDigest,proposedBy:who(c),approval:null,reflection:{},constraints:mergeConstraints(ownConstraints(b.scope,'simulation'),cmp.data.constraints)};
  return view(k,r,c,await insert(k,r,c,{id:b.id,kind:'decision',scope:b.scope,state:'PROPOSED',data},actionId,{event:'DECISION_PROPOSED',choice:b.choice}));
 }
 if(op==='forecastRoll'&&!await findObject(r,c,b?.id)){
  exact(b,['id','scope','model','asOf','entity','owner','assumptions','track'],['id','scope','model','asOf','owner']);id(b.id);ownScope(c,b.scope);await load(k,r,c,b.model,{kind:'forecast'});
  // Decisions to compare with outcomes: the approved choice's simulated distribution for a period.
  const tracking=[];for(const t of list(b.track??[],10)){exact(t,['decision','entity','period','output']);month(t.period);
   const dx=await load(k,r,c,t.decision,{kind:'decision'});if(!['APPROVED','REFLECTED','PARTIALLY_REFLECTED'].includes(dx.state))fail('INVALID_STATE',{reason:'only approved decisions are tracked'});
   const cmp=await load(k,r,c,dx.data.comparison,{kind:'comparison'}),res=cmp.data.results.find(y=>y.initiative===dx.data.content.choice),dist=res.probabilistic[t.output];if(!dist)fail('INVALID_ARGUMENT');
   tracking.push({decision:dx.id,initiative:res.initiative,entity:t.entity,period:t.period,output:t.output,expected:dist.mean,interval:[dist.p05,dist.p95],trackedAt:now(k)});}
  const assumptions=list(b.assumptions??[],10).map(a=>{exact(a,['name','business','metric','expected','tolerance']);id(a.name);id(a.business);id(a.metric);finite(a.expected);finite(a.tolerance,{min:0});return a;});
  if(!await u.principal(id(b.owner)))fail('INVALID_ARGUMENT');if(b.entity!==undefined&&(typeof b.entity!=='object'||Array.isArray(b.entity)))fail('INVALID_ARGUMENT');
  const m=await load(k,r,c,b.model,{kind:'forecast'});
  const x=await insert(k,r,c,{id:b.id,kind:'rolling',scope:b.scope,state:'VALID',data:{model:b.model,entity:b.entity??null,owner:b.owner,assumptions,tracking,snapshots:[],reviews:[],constraints:mergeConstraints(ownConstraints(b.scope,'forecast'),m.data.constraints)}},actionId,{event:'SERIES_CREATED'});
  return view(k,r,c,await roll(k,r,c,x,b,actionId));
 }
 if(op==='forecastRoll'){exact(b,['id','asOf']);const x=await load(k,r,c,b.id,{kind:'rolling',lock:true});return view(k,r,c,await roll(k,r,c,x,b,actionId));}
 if(op==='forecastCompare'){
  exact(b,['id']);const x=await load(k,r,c,b.id,{kind:'rolling'});const m=await load(k,r,c,x.data.model,{kind:'forecast'});
  const records=await asOfRows(k,r,c,m.data.target.type,now(k),'forecast'),keys=Object.keys(x.data.snapshots[0]?.predictions[0]?.entity??{});
  const actual=(e,p)=>{const y=records.find(z=>keys.every(n=>z.data.values[n]===e[n])&&z.data.values.month===p);return y?y.data.values[m.data.target.measure]:null;};
  const bySnapshot=evaluateSnapshots(x.data.snapshots,actual).map(s=>({...s,mape:s.rows.length?round(s.rows.reduce((t,y)=>t+y.ape,0)/s.rows.length):null,coverage:s.rows.length?round(s.rows.filter(y=>y.covered).length/s.rows.length):null}));
  const decisions=[];
  for(const d of x.data.tracking??[]){const y=actual(d.entity,d.period);decisions.push({...d,actual:y,difference:y===null?null:round(y-d.expected),withinInterval:y===null?null:y>=d.interval[0]&&y<=d.interval[1],note:'計画と結果の差は施策だけの効果ではありません（他の要因を含む）。'});}
  return {id:x.id,validity:x.state,bySnapshot,decisions,reviews:x.data.reviews};
 }
 if(op==='reviewResolve'){
  exact(b,['id','revision','review','resolution']);text(b.resolution,500);const x=await load(k,r,c,b.id,{kind:'rolling',lock:true});expectRevision(x,b.revision);
  const review=x.data.reviews.find(v=>v.id===b.review);if(!review)fail('NOT_FOUND');if(review.state!=='OPEN')fail('INVALID_STATE');if(review.owner!==c.subject)fail('PERMISSION_DENIED',{reason:'only the owner resolves a review'});
  Object.assign(review,{state:'RESOLVED',resolvedAt:now(k),resolution:b.resolution});
  return view(k,r,c,await save(k,r,c,x,actionId,{event:'REVIEW_RESOLVED',review:review.id}));
 }
 if(op==='planAcceptance'){
  // Three separate scopes. Passing model evaluation is not business acceptance, and
  // neither connects anything to production: reflection only ever creates proposals.
  exact(b,['decision','forecast'],['decision']);const x=await load(k,r,c,b.decision,{kind:'decision'});const cmp=await load(k,r,c,x.data.comparison,{kind:'comparison'});
  const jobs=[];for(const res of cmp.data.results){const j=await load(k,r,c,res.job,{kind:'job'});jobs.push({initiative:res.initiative,job:j.id,state:j.state,reproduced:j.data.verifications.some(v=>v.outcome==='REPRODUCED'&&v.resultDigest===j.data.resultDigest),approved:j.state==='APPROVED',resultDigest:j.data.resultDigest});}
  let forecast=null;if(b.forecast!==undefined){const f=await load(k,r,c,b.forecast,{kind:'forecast'});forecast={id:f.id,state:f.state,evaluationDigest:f.data.evaluationDigest??null,met:f.data.evaluation?.met??null,approvedBy:f.data.approval?.by.actor??null,expiresAt:f.data.approval?.expiresAt??null};}
  const proposals=[];for(const row of await r.query('SELECT * FROM enterprise_planning_reflections WHERE tenant=$1 AND decision=$2 ORDER BY target',[c.tenant,x.id])){
   const p=row.proposal!=='-'?await findObject(r,c,row.proposal):null;let budgetChanged=null;
   if(p?.data.budget){const bud=await findObject(r,c,p.data.budget);budgetChanged=bud.data.confirmed.digest!==p.data.baseDigest;}
   proposals.push({target:row.target,reflection:row.state,proposal:row.proposal,proposalState:p?.state??null,confirmedBudgetChanged:budgetChanged});}
  return {decision:x.id,modelEvaluation:{jobs,forecast,complete:jobs.every(j=>j.reproduced)&&(!forecast||forecast.state==='APPROVED')},
   businessAcceptance:{state:x.state,approvedBy:x.data.approval?.by.actor??null,choice:x.data.content.choice,owner:x.data.content.owner},
   productionConnection:{state:'NOT_CONNECTED',proposals,note:'変更案は確定予算・発注・採用・支出に接続されていません。接続は別の承認と検証の対象です。'},
   independentReview:{state:'PENDING',note:'現行のコード・入力・出力・実行結果に結び付いた独立レビューが完了するまで完了扱いにしません。'},complete:false};
 }
 const x=await load(k,r,c,b?.id,{kind:'decision',lock:true});
 if(op==='decisionRevise'){
  exact(b,['id','revision','choice','basis','constraints','risks','owner','changes']);expectRevision(x,b.revision);if(!['PROPOSED','APPROVED'].includes(x.state))fail('INVALID_STATE');
  if(Object.keys(x.data.reflection).length)fail('INVALID_STATE',{reason:'already reflected; cancel and propose again'});
  const cmp=await load(k,r,c,x.data.comparison,{kind:'comparison'});if(!cmp.data.results.some(y=>y.initiative===b.choice))fail('INVALID_ARGUMENT');
  x.data.content=proposalContent(b);x.data.approval=null;x.state='PROPOSED';
  if(x.data.content.changes.budget){const budget=await load(k,r,c,x.data.content.changes.budget.budget,{kind:'budget'});x.data.baseBudgetDigest=budget.data.confirmed?.digest??null;}
  return view(k,r,c,await save(k,r,c,x,actionId,{event:'DECISION_REVISED',reapprovalRequired:true}));
 }
 if(op==='decisionApprove'){
  exact(b,['id','revision']);expectRevision(x,b.revision);if(x.state!=='PROPOSED')fail('INVALID_STATE');if(same(x.data.proposedBy,c))fail('PERMISSION_DENIED',{reason:'self-approval'});
  const cmp=await load(k,r,c,x.data.comparison,{kind:'comparison'});if(!await comparisonCurrent(k,r,c,cmp))fail('STALE_INPUT');
  x.state='APPROVED';x.data.approval={by:who(c),at:now(k),digest:decisionDigest(x),revision:x.revision+1};
  return view(k,r,c,await save(k,r,c,x,actionId,{event:'DECISION_APPROVED',digest:x.data.approval.digest}));
 }
 if(op==='decisionReflect'){
  exact(b,['id']);if(!['APPROVED','PARTIALLY_REFLECTED','REFLECTED'].includes(x.state))fail('INVALID_STATE',{reason:'only an approved decision is reflected'});
  // Only the approved version is reflected: any change after approval needs re-approval.
  if(x.data.approval?.digest!==decisionDigest(x))fail('STALE_APPROVAL');
  const targets=['budget','headcount'].filter(t=>x.data.content.changes[t]);const outcome=[];
  for(const t of targets)outcome.push(await reflectTarget(k,r,c,x,t,actionId));
  x.data.reflection=Object.fromEntries(outcome.map(o=>[o.target,o]));x.state=outcome.every(o=>o.state==='PROPOSED')?'REFLECTED':'PARTIALLY_REFLECTED';
  return view(k,r,c,await save(k,r,c,x,actionId,{event:'DECISION_REFLECTED',targets:outcome.map(o=>`${o.target}:${o.state}${o.duplicate?':duplicate':''}`)}));
 }
 if(op==='decisionCancel'){
  exact(b,['id','reason']);text(b.reason,300);if(x.state==='CANCELLED')fail('INVALID_STATE');if(!same(x.data.proposedBy,c)&&x.data.content.owner!==c.subject)fail('PERMISSION_DENIED');
  // Proposals already created are withdrawn; nothing confirmed was ever changed.
  for(const row of await r.query("SELECT * FROM enterprise_planning_reflections WHERE tenant=$1 AND decision=$2 AND state='PROPOSED'",[c.tenant,x.id])){
   const p=await load(k,r,c,row.proposal,{kind:'proposal',lock:true});p.state='WITHDRAWN';await save(k,r,c,p,actionId,{event:'PROPOSAL_WITHDRAWN',reason:b.reason});
   await r.query("UPDATE enterprise_planning_reflections SET state='WITHDRAWN' WHERE tenant=$1 AND decision=$2 AND target=$3",[c.tenant,x.id,row.target]);}
  x.state='CANCELLED';x.data.cancellation={by:who(c),at:now(k),reason:b.reason};
  return view(k,r,c,await save(k,r,c,x,actionId,{event:'DECISION_CANCELLED',reason:b.reason}));
 }
 fail('UNSUPPORTED_CAPABILITY');
}
export async function view(k,r,c,x){
 const d=x.data;
 if(x.kind==='comparison'){const current=await comparisonCurrent(k,r,c,x);return {...summary(x),...d,stale:!current,
  facts:{'施策':d.results.map(y=>y.initiative).join(' / '),'時点':d.asOf.join(', ')||'前提のみ','定義版':JSON.stringify(d.definitions),'目標':`${d.target.output} ≥ ${d.target.value}`,'解釈':d.interpretation.note,'最新性':current?'最新':'入力の試算が無効になりました'}};}
 if(x.kind==='decision')return {...summary(x),comparison:d.comparison,content:d.content,approval:d.approval,reflection:d.reflection,cancellation:d.cancellation??null,proposedBy:d.proposedBy.actor,
  facts:{'採用する施策':d.content.choice,'根拠':d.content.basis,'制約':d.content.constraints.join(' / '),'リスク':d.content.risks.join(' / '),'担当者':d.content.owner,'承認':d.approval?`${d.approval.by.actor} ${d.approval.at}`:'未承認',
   '反映':Object.values(d.reflection).map(o=>`${o.target}:${o.state}`).join(', ')||'未反映'}};
 if(x.kind==='proposal')return {...summary(x),...Object.fromEntries(Object.entries(d).filter(([n])=>n!=='constraints')),facts:{'種類':d.target==='budget'?'予算変更案':'人員計画変更案','決定':d.decision,'状態':x.state,'内容':d.target==='budget'?d.lines.map(l=>`${l.key} ${l.field}=${l.value}`).join(', '):d.additions.map(a=>`${a.business}/${a.skill} +${a.count}（${a.from}〜）`).join(', ')}};
 if(x.kind==='rolling')return {...summary(x),model:d.model,owner:d.owner,assumptions:d.assumptions,snapshots:d.snapshots,reviews:d.reviews,
  facts:{'モデル':d.model,'予測回数':String(d.snapshots.length),'有効性':x.state,'見直し':d.reviews.map(v=>`${v.id}:${v.state}`).join(', ')||'なし','責任者':d.owner}};
 fail('UNSUPPORTED_CAPABILITY');
}
