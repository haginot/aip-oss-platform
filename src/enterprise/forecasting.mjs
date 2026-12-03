// ENT-2413 forecast models: declaration, training, validation, evaluation and registry.
//
// The target, purpose and the accuracy required for a use are declared first and
// are immutable. Training reads a point-in-time training set (ENT-2411), checks it
// for leakage (future information, target leakage, overlapping time splits and,
// for customer-level targets, the same customers in training and evaluation),
// fits a transparent statistical model on the training window, calibrates its
// intervals on the validation window, and evaluates once on the independent
// window against a simple baseline. A missed target, a baseline that is not beaten
// or uncalibrated intervals is FAILED_QUALITY; any leak is REJECTED_LEAKAGE. Both
// are quarantined: never approved, never used for prediction. Data classified
// above what a model endpoint is approved for is never sent to it.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {exact,fail,digest} from '../contracts.mjs';
import {id} from './contracts.mjs';
import {LEVELS,now,time,list,month,ownScope,mergeConstraints,load,insert,save,summary,who,same,expectRevision} from './planning-store.mjs';
import {readArtifact} from './planning-semantic.mjs';
import {ownConstraints} from './simulation-models.mjs';

export const TARGETS={demand:'regression',unitPrice:'regression',unitCost:'regression',churn:'classification'};
// Model endpoints and the highest classification each is approved to receive.
export const ENDPOINTS={'local-statistics':{external:false,approvedFor:LEVELS},'external-public-only':{external:true,approvedFor:['PUBLIC','INTERNAL']},'external-unapproved':{external:true,approvedFor:[]}};
const codeDigest=createHash('sha256').update(readFileSync(new URL(import.meta.url))).digest('hex');
const environment=()=>({codeDigest,node:process.version,platform:process.platform,arch:process.arch});
const round=x=>x===null||x===undefined||!Number.isFinite(x)?null:Number(x.toPrecision(10));
const mean=a=>a.reduce((s,x)=>s+x,0)/a.length;

// --- linear algebra ------------------------------------------------------------
function solve(A,b){
 const n=b.length,M=A.map((r,i)=>[...r,b[i]]);
 for(let c=0;c<n;c++){let p=c;for(let r=c+1;r<n;r++)if(Math.abs(M[r][c])>Math.abs(M[p][c]))p=r;[M[c],M[p]]=[M[p],M[c]];if(Math.abs(M[c][c])<1e-12)fail('INVALID_ARGUMENT',{reason:'singular design'});
  for(let r=0;r<n;r++)if(r!==c){const f=M[r][c]/M[c][c];for(let k=c;k<=n;k++)M[r][k]-=f*M[c][k];}}
 return M.map((r,i)=>r[n]/r[i]);
}
const design=(rows,names,transform)=>rows.map(r=>[1,...names.map(n=>transform(r.features[n]))]);
function ridge(X,y,lambda){const p=X[0].length,A=Array.from({length:p},(_,i)=>Array.from({length:p},(_,j)=>X.reduce((s,r)=>s+r[i]*r[j],0)+(i===j&&i>0?lambda:0))),b=Array.from({length:p},(_,i)=>X.reduce((s,r,k)=>s+r[i]*y[k],0));return solve(A,b);}
const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0),sigmoid=z=>1/(1+Math.exp(-z));
// Logistic regression by Newton-Raphson (IRLS) with a small L2 penalty.
function logistic(X,y,lambda=1e-2){
 const p=X[0].length;let w=new Array(p).fill(0);
 for(let it=0;it<50;it++){
  const H=Array.from({length:p},()=>new Array(p).fill(0)),g=new Array(p).fill(0);
  X.forEach((x,k)=>{const q=sigmoid(dot(w,x)),s=q*(1-q);for(let i=0;i<p;i++){g[i]+=(y[k]-q)*x[i];for(let j=0;j<p;j++)H[i][j]+=s*x[i]*x[j];}});
  for(let i=1;i<p;i++){g[i]-=lambda*w[i];H[i][i]+=lambda;}
  const step=solve(H,g);w=w.map((v,i)=>v+step[i]);if(Math.max(...step.map(Math.abs))<1e-9)break;
 }
 return w;
}
function quantile(a,p){const s=[...a].sort((x,y)=>x-y),h=(s.length-1)*p,lo=Math.floor(h),hi=Math.ceil(h);return s[lo]+(h-lo)*(s[hi]-s[lo]);}
const entityKey=r=>JSON.stringify(r.entity);
// Stable assignment of an entity to the customer holdout.
const heldOut=(key,fraction)=>parseInt(createHash('sha256').update(key).digest('hex').slice(0,8),16)/0xffffffff<fraction;

// --- checks ------------------------------------------------------------------------
function leakage(rows,art,b,kind){
 const findings=[];const content=art.data.content;
 const future=rows.filter(r=>Object.values(r.featureRecordedAt).some(t=>t&&Date.parse(t)>Date.parse(r.predictionTime))).length;
 if(future)findings.push({check:'FUTURE_INFORMATION',rows:future,detail:'feature values recorded after the prediction time'});
 for(const f of content.features)if(f.type===content.target.type&&f.measure===content.target.measure&&f.lag===0)findings.push({check:'TARGET_LEAKAGE',feature:f.name,detail:'the target itself is used as a feature'});
 if(!(b.split.trainTo<b.split.validationTo&&b.split.validationTo<b.split.evaluationTo))findings.push({check:'TIME_SPLIT_OVERLAP',detail:'training, validation and evaluation windows must be strictly ordered'});
 if(kind==='classification'&&!b.split.entityHoldout)findings.push({check:'CUSTOMER_OVERLAP',detail:'customer-level targets need customers held out of training for evaluation'});
 return findings;
}
function checks(train,validation,evaluation,names,trainError,validationError,parameters,population,kind){
 const out={};
 out.overfit={trainError:round(trainError),validationError:round(validationError),ratio:round(validationError/trainError),rowsPerParameter:round(train.length/parameters),flagged:validationError>2*trainError||train.length<10*parameters};
 // Extrapolation: evaluation inputs outside the range seen in training.
 const ranges=Object.fromEntries(names.map(n=>{const v=train.map(r=>r.features[n]);return [n,[Math.min(...v),Math.max(...v)]];}));
 const outside=evaluation.filter(r=>names.some(n=>r.features[n]<ranges[n][0]||r.features[n]>ranges[n][1])).length/evaluation.length;
 out.extrapolation={share:round(outside),ranges,flagged:outside>0.1};
 // Selection bias: rows dropped for missing inputs or entities never represented in training.
 const dropped=population.dropped/population.total,coverage=new Set(train.map(entityKey)).size/population.entities;
 out.selectionBias={droppedShare:round(dropped),entityCoverage:round(coverage),flagged:dropped>0.2||coverage<0.5};
 if(kind==='classification'){const share=mean(train.map(r=>r.target));out.imbalance={minorityShare:round(Math.min(share,1-share)),flagged:Math.min(share,1-share)<0.1};}
 else{const counts=[...train.reduce((m,r)=>m.set(entityKey(r),(m.get(entityKey(r))??0)+1),new Map()).values()];out.imbalance={largestEntityShare:round(Math.max(...counts)/train.length),flagged:Math.max(...counts)/train.length>0.8};}
 return out;
}

// --- fitting and evaluation ------------------------------------------------------
function regression(train,validation,evaluation,names,interval,baselineFeature){
 // Log-linear model: proportional effects work across products of very different scale.
 const tx=v=>Math.log1p(Math.max(0,v)),X=d=>design(d,names,tx);const w=ridge(X(train),train.map(r=>tx(r.target)),1e-6);
 const predict=r=>Math.expm1(dot(w,[1,...names.map(n=>tx(r.features[n]))]));
 // Split-conformal interval: empirical quantiles of validation residuals on the log scale.
 const res=validation.map(r=>tx(r.target)-Math.log1p(predict(r))),lo=quantile(res,(1-interval)/2),hi=quantile(res,(1+interval)/2);
 const ape=(y,p)=>Math.abs(y-p)/Math.abs(y);
 const score=(d,f)=>{const ys=d.filter(r=>r.target!==0);return {mape:round(mean(ys.map(r=>ape(r.target,f(r))))),mae:round(mean(d.map(r=>Math.abs(r.target-f(r))))),rmse:round(Math.sqrt(mean(d.map(r=>(r.target-f(r))**2))))};};
 const baseline=r=>r.features[baselineFeature];
 const predictions=evaluation.map(r=>{const p=predict(r);return {entity:r.entity,period:r.period,actual:r.target,predicted:round(p),lower:round(Math.expm1(Math.log1p(p)+lo)),upper:round(Math.expm1(Math.log1p(p)+hi)),baseline:baseline(r)};});
 const covered=predictions.filter(p=>p.actual>=p.lower&&p.actual<=p.upper).length/predictions.length;
 const model=score(evaluation,predict),base=score(evaluation,baseline);
 return {coefficients:w.map(round),transform:'log1p',interval:{nominal:interval,lowerResidual:round(lo),upperResidual:round(hi)},
  metrics:{model,baseline:base,skill:round(1-model.mae/base.mae),coverage:{nominal:interval,observed:round(covered),meanWidth:round(mean(predictions.map(p=>p.upper-p.lower)))}},
  trainError:score(train,predict).mape,validationError:score(validation,predict).mape,predictions,parameters:w.length};
}
function classification(train,validation,evaluation,names){
 // Standardize with training statistics only.
 const stats=Object.fromEntries(names.map(n=>{const v=train.map(r=>r.features[n]),m=mean(v),s=Math.sqrt(mean(v.map(x=>(x-m)**2)))||1;return [n,{mean:m,sd:s}];}));
 const vec=r=>[1,...names.map(n=>(r.features[n]-stats[n].mean)/stats[n].sd)];const w=logistic(train.map(vec),train.map(r=>r.target));
 const prob=r=>sigmoid(dot(w,vec(r))),rate=mean(train.map(r=>r.target));
 const brier=(d,f)=>mean(d.map(r=>(f(r)-r.target)**2));
 const bins=Array.from({length:5},(_,i)=>({lo:i/5,hi:(i+1)/5,rows:[]}));for(const r of evaluation){const p=prob(r);bins[Math.min(4,Math.floor(p*5))].rows.push([p,r.target]);}
 const calibration=bins.filter(b=>b.rows.length).map(b=>({lo:b.lo,hi:b.hi,n:b.rows.length,predicted:round(mean(b.rows.map(x=>x[0]))),observed:round(mean(b.rows.map(x=>x[1])))}));
 const ece=calibration.reduce((s,b)=>s+b.n/evaluation.length*Math.abs(b.predicted-b.observed),0);
 const model=round(brier(evaluation,prob)),base=round(brier(evaluation,()=>rate));
 return {coefficients:w.map(round),standardization:stats,baseRate:round(rate),
  metrics:{model:{brier:model},baseline:{brier:base,kind:'training base rate'},skill:round(1-model/base),brierSkill:round(1-model/base),calibration:{bins:calibration,ece:round(ece)}},
  trainError:brier(train,prob),validationError:brier(validation,prob),predictions:evaluation.map(r=>({entity:r.entity,period:r.period,actual:r.target,probability:round(prob(r)),baseline:round(rate)})),parameters:w.length};
}

export async function run(k,u,r,c,op,b,actionId){
 if(op==='fcDeclare'){
  exact(b,['id','scope','target','use','purpose','accuracy','coverage'],['id','scope','target','use','purpose','accuracy']);id(b.id);ownScope(c,b.scope);id(b.use);id(b.purpose);
  const kind=TARGETS[b.target];if(!kind)fail('INVALID_ARGUMENT');exact(b.accuracy,['metric','max','min'],['metric']);
  const metrics=kind==='regression'?{mape:'max',mae:'max'}:{brierSkill:'min',brier:'max'};const side=metrics[b.accuracy.metric];
  if(!side||typeof b.accuracy[side]!=='number'||!Number.isFinite(b.accuracy[side])||b.accuracy[side==='max'?'min':'max']!==undefined)fail('INVALID_ARGUMENT',{reason:'accuracy target'});
  let coverage=null;if(kind==='regression'){exact(b.coverage,['nominal','min','max']);const v=b.coverage;if(!(v.nominal>0&&v.nominal<1&&v.min>0&&v.min<=v.nominal&&v.nominal<=v.max&&v.max<1))fail('INVALID_ARGUMENT');coverage={...v};}else if(b.coverage!==undefined)fail('INVALID_ARGUMENT');
  const data={target:b.target,kind,use:b.use,purpose:b.purpose,accuracy:{metric:b.accuracy.metric,[side]:b.accuracy[side]},coverage,declaredAt:now(k),declaredBy:who(c),constraints:ownConstraints(b.scope,b.purpose)};
  data.digest=digest({target:data.target,use:data.use,purpose:data.purpose,accuracy:data.accuracy,coverage,declaredAt:data.declaredAt});
  return view(k,r,c,await insert(k,r,c,{id:b.id,kind:'declaration',scope:b.scope,state:'DECLARED',data},actionId,{event:'TARGET_DECLARED',digest:data.digest}));
 }
 if(op==='fcTrain'){
  exact(b,['id','scope','declaration','dataset','split','endpoint','interval','baseline'],['id','scope','declaration','dataset','split','endpoint']);id(b.id);ownScope(c,b.scope);
  const d=await load(k,r,c,b.declaration,{kind:'declaration'});const kind=d.data.kind;
  exact(b.split,['trainTo','validationTo','evaluationTo','entityHoldout'],['trainTo','validationTo']);
  if(b.split.entityHoldout!==undefined&&!(b.split.entityHoldout>0&&b.split.entityHoldout<0.9))fail('INVALID_ARGUMENT');
  const endpoint=ENDPOINTS[b.endpoint];if(!endpoint)fail('INVALID_ARGUMENT');
  const {x:art,current}=await readArtifact(k,r,c,b.dataset,{purpose:d.data.purpose});if(art.data.artifactKind!=='training-set')fail('INVALID_ARGUMENT',{reason:'a point-in-time training set is required'});if(current.stale)fail('STALE_INPUT');
  // Confidential data is never sent to a model endpoint that is not approved for its classification.
  if(!endpoint.approvedFor.includes(art.data.constraints.classification)||art.data.constraints.personal&&endpoint.external)fail('PERMISSION_DENIED',{reason:'UNAPPROVED_MODEL_ENDPOINT',classification:art.data.constraints.classification});
  const interval=b.interval??d.data.coverage?.nominal??0.8;if(kind==='regression'&&interval!==d.data.coverage.nominal)fail('INVALID_ARGUMENT',{reason:'interval must be the declared nominal coverage'});
  const content=art.data.content,names=content.features.map(f=>f.name);
  // The independent evaluation window runs to the last period of the training set unless stated.
  b.split={...b.split,evaluationTo:b.split.evaluationTo??content.rows.reduce((m,x)=>x.period>m?x.period:m,'0000-01')};for(const x of ['trainTo','validationTo','evaluationTo'])month(b.split[x]);
  let baselineFeature=null;if(kind==='regression'){baselineFeature=b.baseline??content.features.find(f=>f.type===content.target.type&&f.measure===content.target.measure&&f.lag===12)?.name;if(!baselineFeature||!names.includes(baselineFeature))fail('INVALID_ARGUMENT',{reason:'a seasonal-naive baseline feature (lag 12 of the target) is required'});}
  const all=content.rows,complete=all.filter(x=>names.every(n=>x.features[n]!==null&&x.features[n]!==undefined));
  const s=b.split,hold=row=>s.entityHoldout!==undefined&&heldOut(entityKey(row),s.entityHoldout);
  const population={total:all.length,dropped:all.length-complete.length,entities:new Set(all.filter(x=>!hold(x)&&x.period<=s.trainTo).map(entityKey)).size||1};
  const findings=leakage(complete,art,b,kind);
  const train=complete.filter(x=>x.period<=s.trainTo&&!hold(x)),validation=complete.filter(x=>x.period>s.trainTo&&x.period<=s.validationTo&&!hold(x)),
   evaluation=complete.filter(x=>x.period>s.validationTo&&x.period<=s.evaluationTo&&(s.entityHoldout===undefined||hold(x)));
  if(s.entityHoldout!==undefined){const seen=new Set(train.map(entityKey));if(evaluation.some(x=>seen.has(entityKey(x))))findings.push({check:'CUSTOMER_OVERLAP',detail:'evaluation customers also appear in training'});}
  const constraints=mergeConstraints(ownConstraints(b.scope,d.data.purpose),art.data.constraints);
  const registry={declaration:{id:d.id,digest:d.data.digest,declaredAt:d.data.declaredAt,accuracy:d.data.accuracy,coverage:d.data.coverage},
   dataset:{id:art.id,contentDigest:art.data.contentDigest,asOf:art.data.asOf,definitions:art.data.definitions,availability:content.availability},
   features:content.features,target:{name:d.data.target,...content.target},method:kind==='regression'?'log-linear-regression':'logistic-regression',endpoint:b.endpoint,environment:environment(),
   split:{...s,counts:{train:train.length,validation:validation.length,evaluation:evaluation.length,droppedMissing:population.dropped},...(s.entityHoldout!==undefined?{heldOut:[...new Set(all.filter(hold).map(entityKey))].sort()}:{})},trainedAt:now(k),trainedBy:who(c),approval:null,constraints};
  if(findings.length){
   registry.leakage=findings;registry.evaluation=null;
   return view(k,r,c,await insert(k,r,c,{id:b.id,kind:'forecast',scope:b.scope,state:'REJECTED_LEAKAGE',data:registry},actionId,{event:'LEAKAGE_DETECTED',checks:findings.map(f=>f.check)}));
  }
  if(train.length<5||validation.length<3||evaluation.length<3)fail('INVALID_ARGUMENT',{reason:'too few rows in a window'});
  const fit=kind==='regression'?regression(train,validation,evaluation,names,interval,baselineFeature):classification(train,validation,evaluation,names);
  const quality=checks(train,validation,evaluation,names,fit.trainError,fit.validationError,fit.parameters,population,kind);
  // The declared target decides; a miss is never a pass.
  const a=d.data.accuracy,value=a.metric==='brierSkill'?fit.metrics.brierSkill:a.metric==='brier'?fit.metrics.model.brier:fit.metrics.model[a.metric];
  const met=a.max!==undefined?value<=a.max:value>=a.min;
  const failures=[...(!met?['ACCURACY_TARGET_MISSED']:[]),...(!(fit.metrics.skill>0)?['BASELINE_NOT_BEATEN']:[]),...(quality.overfit.flagged?['OVERFIT']:[]),
   ...(kind==='regression'&&!(fit.metrics.coverage.observed>=d.data.coverage.min&&fit.metrics.coverage.observed<=d.data.coverage.max)?['INTERVAL_NOT_CALIBRATED']:[])];
  const warnings=['extrapolation','selectionBias','imbalance'].filter(n=>quality[n].flagged);
  registry.model={coefficients:fit.coefficients,transform:fit.transform??null,interval:fit.interval??null,standardization:fit.standardization??null,baseRate:fit.baseRate??null};
  registry.modelDigest=digest(registry.model);
  registry.evaluation={at:now(k),declarationDigest:d.data.digest,metric:a.metric,value,threshold:a.max??a.min,comparator:a.max!==undefined?'<=':'>=',met,metrics:fit.metrics,checks:quality,failures,warnings,predictions:fit.predictions};
  registry.evaluationDigest=digest(registry.evaluation);
  const state=failures.length?'FAILED_QUALITY':'PASSED';
  return view(k,r,c,await insert(k,r,c,{id:b.id,kind:'forecast',scope:b.scope,state,data:registry},actionId,{event:state==='PASSED'?'EVALUATED_PASSED':'EVALUATED_FAILED',failures,warnings,evaluationDigest:registry.evaluationDigest}));
 }
 if(op==='fcApprove'){
  exact(b,['id','revision','expiresAt','acknowledge'],['id','revision','expiresAt']);const x=await load(k,r,c,b.id,{kind:'forecast',lock:true});expectRevision(x,b.revision);
  if(x.state!=='PASSED')fail('INVALID_STATE',{reason:'only a passed evaluation can be approved'});if(same(x.data.trainedBy,c))fail('PERMISSION_DENIED',{reason:'self-approval'});
  const expires=time(b.expiresAt);if(Date.parse(expires)<=k.clock()||Date.parse(expires)>k.clock()+366*86400000)fail('INVALID_ARGUMENT');
  const ack=list(b.acknowledge??[],5);if(x.data.evaluation.warnings.some(w=>!ack.includes(w)))fail('INVALID_STATE',{reason:'warnings must be acknowledged',warnings:x.data.evaluation.warnings});
  x.state='APPROVED';x.data.approval={by:who(c),at:now(k),expiresAt:expires,acknowledged:ack,evaluationDigest:x.data.evaluationDigest};x.data.resultDigest=x.data.evaluationDigest;
  return view(k,r,c,await save(k,r,c,x,actionId,{event:'MODEL_APPROVED',expiresAt:expires}));
 }
 if(op==='fcPredict'){
  exact(b,['id','dataset','purpose']);const x=await load(k,r,c,b.id,{kind:'forecast'});id(b.purpose);if(!x.data.constraints.purposes.includes(b.purpose))fail('PERMISSION_DENIED',{reason:'PURPOSE'});
  const {x:art,current}=await readArtifact(k,r,c,b.dataset,{purpose:b.purpose});if(current.stale)fail('STALE_INPUT');
  // Only an approved, unexpired model may receive data, and only up to its endpoint's classification.
  if(x.state!=='APPROVED')fail('PERMISSION_DENIED',{reason:'UNAPPROVED_MODEL'});if(Date.parse(x.data.approval.expiresAt)<=k.clock())fail('INVALID_STATE',{reason:'EXPIRED'});
  if(!ENDPOINTS[x.data.endpoint].approvedFor.includes(art.data.constraints.classification))fail('PERMISSION_DENIED',{reason:'UNAPPROVED_MODEL_ENDPOINT'});
  if(digest(art.data.content.features.map(f=>[f.name,f.type,f.measure,f.lag]))!==digest(x.data.features.map(f=>[f.name,f.type,f.measure,f.lag])))fail('INVALID_ARGUMENT',{reason:'feature definitions differ from training'});
  const names=x.data.features.map(f=>f.name),m=x.data.model,ranges=x.data.evaluation.checks.extrapolation.ranges;
  const rows=art.data.content.rows.filter(row=>names.every(n=>row.features[n]!==null)).map(row=>{
   const outside=names.filter(n=>row.features[n]<ranges[n][0]||row.features[n]>ranges[n][1]);
   if(m.transform==='log1p'){const p=Math.expm1(dot(m.coefficients,[1,...names.map(n=>Math.log1p(Math.max(0,row.features[n])))]));return {entity:row.entity,period:row.period,predicted:round(p),lower:round(Math.expm1(Math.log1p(p)+m.interval.lowerResidual)),upper:round(Math.expm1(Math.log1p(p)+m.interval.upperResidual)),extrapolated:outside};}
   return {entity:row.entity,period:row.period,probability:round(sigmoid(dot(m.coefficients,[1,...names.map(n=>(row.features[n]-m.standardization[n].mean)/m.standardization[n].sd)]))),extrapolated:outside};
  });
  return {model:x.id,modelDigest:x.data.modelDigest,dataset:art.id,predictions:rows,constraints:mergeConstraints(x.data.constraints,art.data.constraints)};
 }
 fail('UNSUPPORTED_CAPABILITY');
}
// Prediction with a registered model for one row of features (used by rolling forecasts).
export function predictRow(m,names,features){
 if(m.transform==='log1p'){const p=Math.expm1(dot(m.coefficients,[1,...names.map(n=>Math.log1p(Math.max(0,features[n])))]));return {predicted:round(p),lower:round(Math.expm1(Math.log1p(p)+m.interval.lowerResidual)),upper:round(Math.expm1(Math.log1p(p)+m.interval.upperResidual))};}
 return {probability:round(sigmoid(dot(m.coefficients,[1,...names.map(n=>(features[n]-m.standardization[n].mean)/m.standardization[n].sd)])))};
}
export async function view(k,r,c,x){
 const d=x.data;
 if(x.kind==='declaration')return {...summary(x),target:d.target,kind_:d.kind,use:d.use,purpose:d.purpose,accuracy:d.accuracy,coverage:d.coverage,declaredAt:d.declaredAt,declaredBy:d.declaredBy.actor,digest:d.digest,
  facts:{'予測対象':d.target,'用途':d.use,'目的':d.purpose,'精度目標':`${d.accuracy.metric} ${d.accuracy.max!==undefined?'≤ '+d.accuracy.max:'≥ '+d.accuracy.min}`,'区間被覆率の目標':d.coverage?`${d.coverage.min}〜${d.coverage.max}（名目 ${d.coverage.nominal}）`:'—','宣言時刻':d.declaredAt}};
 const e=d.evaluation,expired=d.approval&&Date.parse(d.approval.expiresAt)<=k.clock();
 return {...summary(x),declaration:d.declaration,dataset:d.dataset,features:d.features,target:d.target,method:d.method,endpoint:d.endpoint,environment:d.environment,split:d.split,leakage:d.leakage??[],
  model:d.model??null,modelDigest:d.modelDigest??null,evaluation:e,evaluationDigest:d.evaluationDigest??null,approval:d.approval,expired:!!expired,trainedBy:d.trainedBy.actor,
  facts:{'手法':d.method,'学習データ':`${d.dataset.id}@${d.dataset.asOf}（${d.dataset.availability}）`,'目標の宣言':`${d.declaration.id} ${d.declaration.declaredAt}`,'送信先モデル':d.endpoint,
   '分割（学習/検証/評価）':`〜${d.split.trainTo} / 〜${d.split.validationTo} / 〜${d.split.evaluationTo}${d.split.entityHoldout?`（顧客の${d.split.entityHoldout*100}%を評価用に分離）`:''}`,'件数':`${d.split.counts.train}/${d.split.counts.validation}/${d.split.counts.evaluation}`,
   '漏洩検査':(d.leakage??[]).map(f=>f.check).join(', ')||'検出なし','評価':e?`${e.metric}=${e.value}（目標 ${e.comparator} ${e.threshold}: ${e.met?'達成':'未達'}）`:'未評価（隔離）',
   '基準予測との比較':e?`スキル ${e.metrics.skill}`:'—','校正':e?(e.metrics.coverage?`区間被覆率 ${e.metrics.coverage.observed}（名目 ${e.metrics.coverage.nominal}）`:`ECE ${e.metrics.calibration.ece}`):'—',
   '品質上の不合格':e?.failures.join(', ')||'なし','確認が必要な注意':e?.warnings.join(', ')||'なし','承認':d.approval?`${d.approval.by.actor}（有効期限 ${d.approval.expiresAt}${expired?' 失効':''}）`:'未承認','実行環境':`${d.environment.node} ${d.environment.codeDigest.slice(0,12)}`}};
}
