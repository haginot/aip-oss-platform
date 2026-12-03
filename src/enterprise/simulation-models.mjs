// ENT-2412 versioned probabilistic model specifications.
//
// A model version is immutable: distributions, estimated parameters (optionally
// estimated from a derived dataset, with their standard error), assumptions with
// weights, correlations, constraints, shocks, outputs, applicability and targets.
// It inherits the constraints of every dataset it was estimated from.
import {exact,fail,digest} from '../contracts.mjs';
import {id} from './contracts.mjs';
import * as engine from './simulation-engine.mjs';
import {text,list,ownScope,mergeConstraints,load,insert,summary} from './planning-store.mjs';
import {readArtifact} from './planning-semantic.mjs';

export const modelKey=(model,version)=>`${model}:v${version}`;
export const baseId=x=>{id(x);if(x.includes(':'))fail('INVALID_ARGUMENT');return x;};
export const ownConstraints=(scope,purpose)=>({classification:scope.classification,scopes:[scope],purposes:[purpose],columns:[],units:[],personal:false});

// Mean and standard error of a measure over the rows (or groups) of a dataset.
function estimate(x,measure){
 const c=x.data.content,values=(c.rows?c.rows.map(row=>row.values?.[measure]??row[measure]):c.groups.map(g=>g.value)).filter(v=>typeof v==='number'&&Number.isFinite(v));
 if(values.length<3)fail('INVALID_ARGUMENT',{reason:'too few observations to estimate a parameter'});
 const n=values.length,m=values.reduce((s,v)=>s+v,0)/n,sd=Math.sqrt(values.reduce((s,v)=>s+(v-m)**2,0)/(n-1));
 return {estimate:m,standardError:sd/Math.sqrt(n),n};
}
export async function run(k,u,r,c,op,b,actionId){
 if(op!=='simModelCreate')fail('UNSUPPORTED_CAPABILITY');
 exact(b,['id','version','scope','purpose','description','inputs','spec'],['id','version','scope','purpose','description','spec']);
 baseId(b.id);if(!Number.isSafeInteger(b.version)||b.version<1)fail('INVALID_ARGUMENT');ownScope(c,b.scope);id(b.purpose);text(b.description,300);
 const prev=b.version>1?await r.one('SELECT * FROM enterprise_planning_objects WHERE tenant=$1 AND id=$2',[c.tenant,modelKey(b.id,b.version-1)]):null;
 if(b.version>1){if(!prev)fail('CONFLICT',{reason:'model versions are sequential'});await load(k,r,c,prev.id,{kind:'model'});}
 let constraints=ownConstraints(b.scope,b.purpose);const inputs=[],artifacts=new Map();
 for(const a of list(b.inputs??[],10)){
  const {x,current}=await readArtifact(k,r,c,a,{purpose:b.purpose});if(current.stale)fail('STALE_INPUT',{artifact:a});
  inputs.push({artifact:x.id,contentDigest:x.data.contentDigest,asOf:x.data.asOf,definitions:x.data.definitions});artifacts.set(x.id,x);constraints=mergeConstraints(constraints,x.data.constraints);
 }
 // Parameters estimated from data keep their sampling error as parameter uncertainty.
 const spec=structuredClone(b.spec);if(!spec||typeof spec!=='object'||Array.isArray(spec))fail('INVALID_ARGUMENT');
 for(const [p,v] of Object.entries(spec.parameters??{})){
  if(v&&typeof v==='object'&&'fromArtifact' in v){exact(v,['fromArtifact','measure']);const x=artifacts.get(v.fromArtifact);if(!x)fail('INVALID_ARGUMENT',{reason:'parameter source must be a declared input'});
   const e=estimate(x,v.measure);spec.parameters[p]={estimate:e.estimate,standardError:e.standardError,source:{artifact:x.id,measure:v.measure,n:e.n,contentDigest:x.data.contentDigest}};}
 }
 const normalized=engine.validate(spec);
 if(!constraints.purposes.includes(b.purpose))fail('PERMISSION_DENIED',{reason:'PURPOSE'});
 const data={model:b.id,version:b.version,description:b.description,purpose:b.purpose,inputs,spec:normalized,specDigest:digest(normalized),
  previous:prev?{version:prev.data.version,specDigest:prev.data.specDigest}:null,constraints,engine:engine.ENGINE_VERSION};
 const x=await insert(k,r,c,{id:modelKey(b.id,b.version),kind:'model',scope:b.scope,state:'ACTIVE',data},actionId,{event:'MODEL_VERSION_CREATED',specDigest:data.specDigest});
 return view(k,r,c,x);
}
export async function view(k,r,c,x){
 const d=x.data,s=d.spec;
 return {...summary(x),model:d.model,version:d.version,purpose:d.purpose,description:d.description,specDigest:d.specDigest,spec:s,inputs:d.inputs,previous:d.previous,
  facts:{'モデル':`${d.model} 版${d.version}`,'説明':d.description,'仕様ダイジェスト':d.specDigest.slice(0,16),'変数と分布':Object.entries(s.variables).map(([v,p])=>`${v}: ${p.dist}`).join(', '),
   '推定パラメータ':Object.entries(s.parameters).map(([p,v])=>`${p}=${Number(v.estimate.toPrecision(6))}±${Number(v.standardError.toPrecision(3))}`).join(', ')||'なし',
   'モデル仮定（重み）':s.assumptions.map(a=>`${a.id}(${a.weight})`).join(', '),'相関':s.correlation?s.correlation.variables.join('×'):'なし','外部ショック':s.shocks.map(x_=>`${x_.id} p=${x_.probability}`).join(', ')||'なし',
   '入力データ':d.inputs.map(i=>`${i.artifact}@${i.asOf}`).join(', ')||'なし（前提のみ）','前の版':d.previous?`版${d.previous.version}`:'なし'}};
}
