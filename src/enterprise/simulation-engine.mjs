// Deterministic Monte Carlo engine for planning models (ENT-2412). Pure functions only.
//
// Sampling is nested: each OUTER draw picks a model assumption (model uncertainty,
// stratified by weight) and draws the estimated parameters from their sampling
// distribution (parameter uncertainty); each outer draw then runs INNER draws of the
// random variables (observation noise). By the law of total variance
//   Var(Y) = E[Var(Y|θ,M)] + E_M[Var_θ(E[Y|θ,M])] + Var_M(E[Y|M])
// the three sources are reported separately. Every outer draw has its own PRNG
// stream derived from (seed, draw index), so results do not depend on chunking,
// on which runner computed a chunk, or on the order chunks were computed.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fail,digest} from '../contracts.mjs';

export const ENGINE_VERSION='1.0.0';
export const codeDigest=createHash('sha256').update(readFileSync(new URL(import.meta.url))).digest('hex');
export const runtime=()=>({node:process.version,platform:process.platform,arch:process.arch,engine:ENGINE_VERSION});

// --- PRNG: sfc32 with state derived from (seed, stream) by an integer hash ----------
const mix=x=>{x=Math.imul(x^x>>>16,0x7feb352d);x=Math.imul(x^x>>>15,0x846ca68b);return (x^x>>>16)>>>0;};
export function stream(seed,index){
 let a=mix(seed^0x9e3779b9),b=mix(a^index),c=mix(b^0x85ebca6b),d=mix(c^Math.imul(index,0x27d4eb2f)^seed);
 const next=()=>{const t=(a+b|0)+d|0;d=d+1|0;a=b^b>>>9;b=c+(c<<3)|0;c=c<<21|c>>>11;c=c+t|0;return t>>>0;};
 for(let i=0;i<15;i++)next();
 // 53-bit uniform strictly inside (0,1).
 return ()=>((next()>>>5)*67108864+(next()>>>6)+0.5)/9007199254740992;
}

// --- special functions ------------------------------------------------------------
// Standard normal CDF, Hart (1968) double precision as given by West (2005).
export function normalCdf(x){
 const z=Math.abs(x);let c=0;
 if(z<=37){const e=Math.exp(-z*z/2);
  if(z<7.07106781186547){let n=3.52624965998911e-2*z+0.700383064443688;n=n*z+6.37396220353165;n=n*z+33.912866078383;n=n*z+112.079291497871;n=n*z+221.213596169931;n=n*z+220.206867912376;
   let d=8.83883476483184e-2*z+1.75566716318264;d=d*z+16.064177579207;d=d*z+86.7807322029461;d=d*z+296.564248779674;d=d*z+637.333633378831;d=d*z+793.826512519948;d=d*z+440.413735824752;c=e*n/d;}
  else{let d=z+0.65;d=z+4/d;d=z+3/d;d=z+2/d;d=z+1/d;c=e/d/2.506628274631;}}
 return x>0?1-c:c;
}
// Inverse standard normal CDF: Acklam's rational approximation refined by one Halley step.
const A=[-3.969683028665376e+01,2.209460984245205e+02,-2.759285104469687e+02,1.383577518672690e+02,-3.066479806614716e+01,2.506628277459239e+00];
const B=[-5.447609879822406e+01,1.615858368580409e+02,-1.556989798598866e+02,6.680131188771972e+01,-1.328068155288572e+01];
const C=[-7.784894002430293e-03,-3.223964580411365e-01,-2.400758277161838e+00,-2.549732539343734e+00,4.374664141464968e+00,2.938163982698783e+00];
const D=[7.784695709041462e-03,3.224671290700398e-01,2.445134137142996e+00,3.754408661907416e+00];
export function normalQuantile(p){
 let x;
 if(p<0.02425){const q=Math.sqrt(-2*Math.log(p));x=(((((C[0]*q+C[1])*q+C[2])*q+C[3])*q+C[4])*q+C[5])/((((D[0]*q+D[1])*q+D[2])*q+D[3])*q+1);}
 else if(p<=1-0.02425){const q=p-0.5,r=q*q;x=(((((A[0]*r+A[1])*r+A[2])*r+A[3])*r+A[4])*r+A[5])*q/(((((B[0]*r+B[1])*r+B[2])*r+B[3])*r+B[4])*r+1);}
 else{const q=Math.sqrt(-2*Math.log(1-p));x=-(((((C[0]*q+C[1])*q+C[2])*q+C[3])*q+C[4])*q+C[5])/((((D[0]*q+D[1])*q+D[2])*q+D[3])*q+1);}
 const e=normalCdf(x)-p,u=e*Math.sqrt(2*Math.PI)*Math.exp(x*x/2);return x-u/(1+x*u/2);
}
export function lgamma(x){
 const g=[0.99999999999980993,676.5203681218851,-1259.1392167224028,771.32342877765313,-176.61502916214059,12.507343278686905,-0.13857109526572012,9.9843695780195716e-6,1.5056327351493116e-7];
 if(x<0.5)return Math.log(Math.PI/Math.abs(Math.sin(Math.PI*x)))-lgamma(1-x);
 x-=1;let a=g[0];const t=x+7.5;for(let i=1;i<9;i++)a+=g[i]/(x+i);return 0.5*Math.log(2*Math.PI)+(x+0.5)*Math.log(t)-t+Math.log(a);
}
function betacf(a,b,x){
 const tiny=1e-300;let c=1,d=1-(a+b)*x/(a+1);if(Math.abs(d)<tiny)d=tiny;d=1/d;let h=d;
 for(let m=1;m<=400;m++){const m2=2*m;let aa=m*(b-m)*x/((a-1+m2)*(a+m2));d=1+aa*d;if(Math.abs(d)<tiny)d=tiny;c=1+aa/c;if(Math.abs(c)<tiny)c=tiny;d=1/d;h*=d*c;
  aa=-(a+m)*(a+b+m)*x/((a+m2)*(a+1+m2));d=1+aa*d;if(Math.abs(d)<tiny)d=tiny;c=1+aa/c;if(Math.abs(c)<tiny)c=tiny;d=1/d;const del=d*c;h*=del;if(Math.abs(del-1)<1e-15)break;}
 return h;
}
// Regularized incomplete beta function I_x(a,b).
export function betaCdf(x,a,b){
 if(x<=0)return 0;if(x>=1)return 1;const bt=Math.exp(lgamma(a+b)-lgamma(a)-lgamma(b)+a*Math.log(x)+b*Math.log(1-x));
 return x<(a+1)/(a+b+2)?bt*betacf(a,b,x)/a:1-bt*betacf(b,a,1-x)/b;
}
// Newton steps on the CDF, kept inside a shrinking bisection bracket.
function betaQuantile(u,a,b){
 const lb=lgamma(a)+lgamma(b)-lgamma(a+b);let lo=0,hi=1,x=a/(a+b);
 for(let i=0;i<100;i++){
  const f=betaCdf(x,a,b)-u;if(Math.abs(f)<1e-13)break;if(f<0)lo=x;else hi=x;
  const pdf=Math.exp((a-1)*Math.log(x)+(b-1)*Math.log(1-x)-lb);let next=x-f/pdf;
  if(!(next>lo&&next<hi))next=(lo+hi)/2;if(Math.abs(next-x)<1e-15)break;x=next;
 }
 return x;
}
function poissonQuantile(u,lambda){
 let k=0,p=Math.exp(-lambda),F=p;const limit=Math.ceil(lambda+40*Math.sqrt(lambda)+60);
 while(u>F&&k<limit){k++;p*=lambda/k;F+=p;}
 return k;
}

// --- distributions -------------------------------------------------------------
const DIST={
 normal:{params:['mean','sd'],valid:p=>p.sd>0,fromZ:(z,p)=>p.mean+p.sd*z,quantile:(u,p)=>p.mean+p.sd*normalQuantile(u)},
 lognormal:{params:['mu','sigma'],valid:p=>p.sigma>0&&Math.abs(p.mu)<700,fromZ:(z,p)=>Math.exp(p.mu+p.sigma*z),quantile:(u,p)=>Math.exp(p.mu+p.sigma*normalQuantile(u))},
 triangular:{params:['min','mode','max'],valid:p=>p.min<p.max&&p.min<=p.mode&&p.mode<=p.max,quantile:(u,p)=>{const w=p.max-p.min,f=(p.mode-p.min)/w;return u<f?p.min+Math.sqrt(u*w*(p.mode-p.min)):p.max-Math.sqrt((1-u)*w*(p.max-p.mode));}},
 uniform:{params:['min','max'],valid:p=>p.min<p.max,quantile:(u,p)=>p.min+(p.max-p.min)*u},
 beta:{params:['alpha','beta'],valid:p=>p.alpha>0&&p.beta>0&&p.alpha<=1e4&&p.beta<=1e4,quantile:(u,p)=>betaQuantile(u,p.alpha,p.beta)},
 poisson:{params:['lambda'],valid:p=>p.lambda>0&&p.lambda<=500,quantile:(u,p)=>poissonQuantile(u,p.lambda)}};
export const DISTRIBUTIONS=Object.keys(DIST);

// --- expressions: + - * / ( ) numbers, names and min/max/abs/exp/log -------------
const FUNCTIONS={min:Math.min,max:Math.max,abs:Math.abs,exp:Math.exp,log:Math.log};
export function parse(source){
 if(typeof source!=='string'||!source.trim()||source.length>500)fail('INVALID_ARGUMENT',{reason:'EXPRESSION'});
 const tokens=source.match(/\s*(\d+(?:\.\d+)?(?:e[+-]?\d+)?|[A-Za-z_][A-Za-z0-9_]*|[-+*/(),]|\S)/g).map(t=>t.trim());let i=0;
 const bad=()=>fail('INVALID_ARGUMENT',{reason:'EXPRESSION',source});
 const peek=()=>tokens[i],take=t=>{if(tokens[i]!==t)bad();i++;};
 const expr=()=>{let n=term();while(peek()==='+'||peek()==='-'){const op=tokens[i++];n={op,args:[n,term()]};}return n;};
 const term=()=>{let n=factor();while(peek()==='*'||peek()==='/'){const op=tokens[i++];n={op,args:[n,factor()]};}return n;};
 const factor=()=>{
  const t=tokens[i++];if(t===undefined)bad();
  if(t==='-')return {op:'neg',args:[factor()]};if(t==='(') {const n=expr();take(')');return n;}
  if(/^\d/.test(t))return {num:Number(t)};
  if(/^[A-Za-z_]/.test(t)){if(peek()==='('){if(!FUNCTIONS[t])bad();i++;const args=[expr()];while(peek()===','){i++;args.push(expr());}take(')');if(['abs','exp','log'].includes(t)!==(args.length===1))bad();return {fn:t,args};}return {name:t};}
  bad();
 };
 const tree=expr();if(i!==tokens.length)bad();return tree;
}
const names=n=>n.name?[n.name]:(n.args??[]).flatMap(names);
function compile(n,index){
 if(n.num!==undefined)return ()=>n.num;
 if(n.name!==undefined){const k=index.get(n.name);return v=>v[k];}
 const f=n.args.map(a=>compile(a,index));
 if(n.fn){const fn=FUNCTIONS[n.fn];return f.length===1?v=>fn(f[0](v)):v=>fn(...f.map(g=>g(v)));}
 const [a,b]=f;return n.op==='+'?v=>a(v)+b(v):n.op==='-'?v=>a(v)-b(v):n.op==='*'?v=>a(v)*b(v):n.op==='/'?v=>a(v)/b(v):v=>-a(v);
}

// --- specification ---------------------------------------------------------------
const num=(x,reason='INVALID_ARGUMENT')=>{if(typeof x!=='number'||!Number.isFinite(x))fail(reason);return x;};
const name=x=>{if(typeof x!=='string'||!/^[A-Za-z_][A-Za-z0-9_]{0,40}$/.test(x)||FUNCTIONS[x])fail('INVALID_ARGUMENT',{reason:'NAME'});return x;};
const plain=(x,allowed,required=allowed)=>{if(!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).some(k=>!allowed.includes(k))||required.some(k=>!Object.hasOwn(x,k)))fail('INVALID_ARGUMENT');return x;};
// Cholesky factor of a correlation matrix; anything not symmetric positive definite is rejected.
export function cholesky(m){
 const n=m.length,L=Array.from({length:n},()=>new Array(n).fill(0));
 for(let i=0;i<n;i++)for(let j=0;j<=i;j++){let s=m[i][j];for(let k=0;k<j;k++)s-=L[i][k]*L[j][k];
  if(i===j){if(!(s>1e-10))fail('NOT_POSITIVE_DEFINITE');L[i][i]=Math.sqrt(s);}else L[i][j]=s/L[j][j];}
 return L;
}
export function validate(spec){
 plain(spec,['variables','parameters','assumptions','correlation','shocks','constraints','outputs','applicability','targets','inner'],['variables','outputs']);
 if(!spec.variables||!spec.outputs)fail('INVALID_ARGUMENT');
 const parameters={};
 for(const [p,v] of Object.entries(spec.parameters??{})){name(p);plain(v,['estimate','standardError','source'],['estimate','standardError']);num(v.estimate);if(num(v.standardError)<0)fail('INVALID_ARGUMENT');parameters[p]={estimate:v.estimate,standardError:v.standardError,...(v.source?{source:v.source}:{})};}
 const variables={};
 if(!Object.keys(spec.variables).length||Object.keys(spec.variables).length>20)fail('INVALID_ARGUMENT');
 for(const [v,d] of Object.entries(spec.variables)){
  name(v);if(parameters[v])fail('INVALID_ARGUMENT',{reason:'NAME'});if(!d||!DIST[d.dist])fail('INVALID_DISTRIBUTION',{variable:v,reason:'unknown distribution'});plain(d,['dist',...DIST[d.dist].params]);
  const p={};for(const k of DIST[d.dist].params){const x=d[k];if(x&&typeof x==='object'){plain(x,['param']);if(!parameters[x.param])fail('INVALID_ARGUMENT',{reason:'unknown parameter',variable:v});p[k]={param:x.param};}else p[k]=num(x,'INVALID_DISTRIBUTION');}
  // Distributions with fixed parameters are checked now; parameter-driven ones at every draw.
  const fixed=Object.fromEntries(Object.entries(p).map(([k,x])=>[k,typeof x==='number'?x:parameters[x.param].estimate]));
  if(!DIST[d.dist].valid(fixed))fail('INVALID_DISTRIBUTION',{variable:v,dist:d.dist});
  variables[v]={dist:d.dist,...p};
 }
 const assumptions=(spec.assumptions??[{id:'base',weight:1,set:{}}]).map(a=>{plain(a,['id','weight','set','description'],['id','weight']);name(a.id);if(!(num(a.weight)>0))fail('INVALID_ARGUMENT');
  const set=plain(a.set??{},Object.keys(parameters),[]);for(const x of Object.values(set))num(x);return {id:a.id,weight:a.weight,set,...(a.description?{description:String(a.description).slice(0,200)}:{})};});
 if(!assumptions.length||assumptions.length>10||new Set(assumptions.map(a=>a.id)).size!==assumptions.length||Math.abs(assumptions.reduce((s,a)=>s+a.weight,0)-1)>1e-9)fail('INVALID_ARGUMENT',{reason:'assumption weights must sum to 1'});
 let correlation=null;
 if(spec.correlation){
  plain(spec.correlation,['variables','matrix']);const vs=spec.correlation.variables,m=spec.correlation.matrix;
  if(!Array.isArray(vs)||vs.length<2||new Set(vs).size!==vs.length||vs.some(v=>!variables[v])||!Array.isArray(m)||m.length!==vs.length)fail('INVALID_ARGUMENT');
  for(let i=0;i<m.length;i++){if(!Array.isArray(m[i])||m[i].length!==vs.length)fail('INVALID_ARGUMENT');for(let j=0;j<m.length;j++){num(m[i][j]);if(Math.abs(m[i][j])>1)fail('NOT_POSITIVE_DEFINITE');}if(m[i][i]!==1)fail('NOT_POSITIVE_DEFINITE');}
  for(let i=0;i<m.length;i++)for(let j=0;j<i;j++)if(m[i][j]!==m[j][i])fail('NOT_POSITIVE_DEFINITE',{reason:'not symmetric'});
  cholesky(m);correlation={variables:[...vs],matrix:m.map(r=>[...r])};
 }
 const shocks=(spec.shocks??[]).map(s=>{plain(s,['id','probability','effects','description'],['id','probability','effects']);name(s.id);if(!(num(s.probability)>0&&s.probability<1))fail('INVALID_ARGUMENT');
  if(!Array.isArray(s.effects)||!s.effects.length)fail('INVALID_ARGUMENT');return {id:s.id,probability:s.probability,effects:s.effects.map(e=>{plain(e,['variable','multiply','add'],['variable']);if(!variables[e.variable]||(e.multiply===undefined)===(e.add===undefined))fail('INVALID_ARGUMENT');return {variable:e.variable,...(e.multiply!==undefined?{multiply:num(e.multiply)}:{add:num(e.add)})};}),...(s.description?{description:String(s.description).slice(0,200)}:{})};});
 const outputs={},known=new Set([...Object.keys(variables),...Object.keys(parameters)]);
 for(const [o,source] of Object.entries(spec.outputs)){name(o);if(known.has(o))fail('INVALID_ARGUMENT',{reason:'NAME'});const tree=parse(source);for(const n of names(tree))if(!known.has(n))fail('INVALID_ARGUMENT',{reason:'unknown name in expression',name:n});outputs[o]=source;known.add(o);}
 if(!Object.keys(outputs).length||Object.keys(outputs).length>12)fail('INVALID_ARGUMENT');
 const constraints=(spec.constraints??[]).map(x=>{plain(x,['target','min','max','mode'],['target','mode']);if(!['cap','flag'].includes(x.mode)||x.min===undefined&&x.max===undefined)fail('INVALID_ARGUMENT');
  if(x.mode==='cap'&&!variables[x.target]||x.mode==='flag'&&!variables[x.target]&&!outputs[x.target])fail('INVALID_ARGUMENT');if(x.min!==undefined)num(x.min);if(x.max!==undefined)num(x.max);if(x.min!==undefined&&x.max!==undefined&&x.min>x.max)fail('INVALID_ARGUMENT');return {...x};});
 const applicability=Object.fromEntries(Object.entries(spec.applicability??{}).map(([v,r])=>{if(!variables[v])fail('INVALID_ARGUMENT');plain(r,['min','max']);if(num(r.min)>=num(r.max))fail('INVALID_ARGUMENT');return [v,{min:r.min,max:r.max}];}));
 const targets=Object.fromEntries(Object.entries(spec.targets??{}).map(([o,t])=>{if(!outputs[o])fail('INVALID_ARGUMENT');return [o,num(t)];}));
 const inner=spec.inner??100;if(!Number.isSafeInteger(inner)||inner<10||inner>10000)fail('INVALID_ARGUMENT');
 // Evaluation order is explicit: JSON objects stored in PostgreSQL (jsonb) do not keep key order.
 return {variables,parameters,assumptions,correlation,shocks,constraints,outputs,applicability,targets,inner,order:{variables:Object.keys(variables),parameters:Object.keys(parameters),outputs:Object.keys(outputs)}};
}
const V=s=>s.order.variables,P=s=>s.order.parameters,O=s=>s.order.outputs;
export const columnsOf=s=>[...V(s),...s.shocks.map(x=>'shock_'+x.id),...O(s)];
export const costPerTrial=s=>columnsOf(s).length;

// --- simulation ----------------------------------------------------------------
// Assumption of outer draw k: stratified by cumulative weight on the grid (k+0.5)/K.
export function assumptionOf(s,k,outer){let acc=0;const u=(k+0.5)/outer;for(let g=0;g<s.assumptions.length;g++){acc+=s.assumptions[g].weight;if(u<acc||g===s.assumptions.length-1)return g;}}
export function simulate(s,{seed,outerFrom,outerTo,outer}){
 const vars=V(s),cols=columnsOf(s),nv=vars.length,S=s.shocks.length,width=cols.length,n=s.inner;
 const index=new Map([...cols.map((c,i)=>[c,i]),...P(s).map((p,i)=>[p,width+i])]);
 const outs=O(s).map(o=>({at:index.get(o),f:compile(parse(s.outputs[o]),index)}));
 const corr=s.correlation?{at:s.correlation.variables.map(v=>vars.indexOf(v)),L:cholesky(s.correlation.matrix)}:null;
 const inCorr=new Set(corr?.at??[]),caps=s.constraints.filter(x=>x.mode==='cap').map(x=>({...x,at:vars.indexOf(x.target)}));
 const values=new Float64Array((outerTo-outerFrom)*n*width),meta=[];const row=new Float64Array(width+P(s).length);
 for(let k=outerFrom;k<outerTo;k++){
  const random=stream(seed,k),g=assumptionOf(s,k,outer),a=s.assumptions[g];
  // Outer draw: parameters from their estimation uncertainty around the assumption's value.
  const theta={};for(const p of P(s)){const v=s.parameters[p],centre=a.set[p]??v.estimate;theta[p]=v.standardError>0?centre+v.standardError*normalQuantile(random()):centre;}
  const params=vars.map(v=>{const d=s.variables[v],p={};for(const k_ of DIST[d.dist].params)p[k_]=typeof d[k_]==='number'?d[k_]:theta[d[k_].param];
   if(!DIST[d.dist].valid(p))fail('INVALID_DISTRIBUTION',{variable:v,draw:k,parameters:p});return p;});
  meta.push({draw:k,assumption:a.id,parameters:theta});
  P(s).forEach((p,i)=>{row[width+i]=theta[p];});
  for(let t=0;t<n;t++){
   const base=((k-outerFrom)*n+t)*width;
   for(let i=0;i<nv;i++)if(!inCorr.has(i))row[i]=DIST[s.variables[vars[i]].dist].quantile(random(),params[i]);
   if(corr){
    const z=corr.at.map(()=>normalQuantile(random()));
    corr.at.forEach((vi,r)=>{let y=0;for(let c=0;c<=r;c++)y+=corr.L[r][c]*z[c];const d=DIST[s.variables[vars[vi]].dist];row[vi]=d.fromZ?d.fromZ(y,params[vi]):d.quantile(Math.min(1-1e-16,Math.max(1e-300,normalCdf(y))),params[vi]);});
   }
   for(let j=0;j<S;j++){const hit=random()<s.shocks[j].probability;row[nv+j]=hit?1:0;if(hit)for(const e of s.shocks[j].effects){const vi=vars.indexOf(e.variable);row[vi]=e.multiply!==undefined?row[vi]*e.multiply:row[vi]+e.add;}}
   for(const x of caps){if(x.min!==undefined&&row[x.at]<x.min)row[x.at]=x.min;if(x.max!==undefined&&row[x.at]>x.max)row[x.at]=x.max;}
   for(const o of outs){const y=o.f(row);if(!Number.isFinite(y))fail('NON_FINITE_OUTPUT',{draw:k,trial:t});row[o.at]=y;}
   for(let i=0;i<width;i++)values[base+i]=row[i];
  }
 }
 return {values,meta,columns:cols};
}

// --- statistics ------------------------------------------------------------------
export function quantile(sorted,p){const h=(sorted.length-1)*p,lo=Math.floor(h),hi=Math.ceil(h);return sorted[lo]+(h-lo)*(sorted[hi]-sorted[lo]);}
const mean=a=>{let s=0;for(const x of a)s+=x;return s/a.length;};
const variance=a=>{const m=mean(a);let s=0;for(const x of a)s+=(x-m)**2;return s/(a.length-1);};
function ranks(a){const idx=Array.from(a.keys()).sort((i,j)=>a[i]-a[j]),r=new Float64Array(a.length);for(let i=0;i<idx.length;){let j=i;while(j+1<idx.length&&a[idx[j+1]]===a[idx[i]])j++;const avg=(i+j)/2+1;for(let q=i;q<=j;q++)r[idx[q]]=avg;i=j+1;}return r;}
export function pearson(x,y){const mx=mean(x),my=mean(y);let sxy=0,sx=0,sy=0;for(let i=0;i<x.length;i++){const a=x[i]-mx,b=y[i]-my;sxy+=a*b;sx+=a*a;sy+=b*b;}return sx>0&&sy>0?sxy/Math.sqrt(sx*sy):0;}
export const spearman=(x,y)=>pearson(ranks(x),ranks(y));
const round=x=>x===null?null:Number(x.toPrecision(12));
// Summarize complete chunks (in draw order). Only a complete run is summarized.
export function summarize(s,{values,meta,outer}){
 const cols=columnsOf(s),width=cols.length,n=s.inner,N=outer*n;if(values.length!==N*width||meta.length!==outer)fail('INCONSISTENT_STATE');
 const column=c=>{const i=cols.indexOf(c),out=new Float64Array(N);for(let t=0;t<N;t++)out[t]=values[t*width+i];return out;};
 const vars=V(s),data=Object.fromEntries(cols.map(c=>[c,column(c)]));
 const outerMeans=(x,K=outer)=>{const m=new Float64Array(K);for(let k=0;k<K;k++){let sum=0;for(let t=0;t<n;t++)sum+=x[k*n+t];m[k]=sum/n;}return m;};
 const result={trials:N,outer,inner:n,outputs:{},variables:{},shocks:{},constraints:[],applicability:null,correlation:null};
 for(const o of O(s)){
  const x=data[o],sorted=Float64Array.from(x).sort(),m=mean(x),sd=Math.sqrt(variance(x)),om=outerMeans(x);
  const se=K=>Math.sqrt(variance(om.subarray(0,K))/K);
  // Law of total variance, bias-corrected for the finite number of inner and outer draws.
  const groups=s.assumptions.map(a=>({a,ks:[...meta.keys()].filter(k=>meta[k].assumption===a.id)})).filter(g=>g.ks.length);
  let noise=0,param=0,modelVar=0;const grand=mean(om);
  for(const g of groups){
   const p=g.ks.length/outer,inner=g.ks.map(k=>variance(x.subarray(k*n,(k+1)*n))),gm=g.ks.map(k=>om[k]),within=gm.length>1?variance(gm):0,noiseG=mean(inner);
   noise+=p*noiseG;param+=p*Math.max(0,within-noiseG/n);modelVar+=p*(mean(gm)-grand)**2-(gm.length>1?p*within/gm.length:0);
  }
  const target=s.targets[o];let hits=0;if(target!==undefined)for(const v of x)if(v>=target)hits++;
  const q05=quantile(sorted,0.05);let tail=0,tn=0;for(const v of x)if(v<=q05){tail+=v;tn++;}
  result.outputs[o]={mean:round(m),sd:round(sd),standardError:round(se(outer)),
   quantiles:Object.fromEntries([0.01,0.05,0.1,0.25,0.5,0.75,0.9,0.95,0.99].map(p=>['p'+String(Math.round(p*100)).padStart(2,'0'),round(quantile(sorted,p))])),
   interval90:[round(quantile(sorted,0.05)),round(quantile(sorted,0.95))],interval50:[round(quantile(sorted,0.25)),round(quantile(sorted,0.75))],
   target:target===undefined?null:{value:target,probability:round(hits/N),standardError:round(Math.sqrt(Math.max(hits/N*(1-hits/N),1/N)/N))},
   tailLoss5:round(tail/tn),uncertainty:{observation:round(noise),parameter:round(param),model:round(Math.max(0,modelVar)),total:round(variance(x))},
   convergence:[4,2,1].filter(d=>outer/d>=2).map(d=>({trials:outer/d*n,standardError:round(se(Math.floor(outer/d)))})),
   sensitivity:Object.fromEntries([...vars,...s.shocks.map(x_=>'shock_'+x_.id)].map(v=>[v,round(spearman(data[v],x))]))};
 }
 for(const v of vars){const x=data[v];result.variables[v]={mean:round(mean(x)),sd:round(Math.sqrt(variance(x)))};}
 for(const sh of s.shocks)result.shocks[sh.id]={declared:sh.probability,realized:round(mean(data['shock_'+sh.id]))};
 for(const c of s.constraints){const x=data[c.target];let k=0;for(const v of x)if(c.min!==undefined&&v<c.min||c.max!==undefined&&v>c.max)k++;
  result.constraints.push({target:c.target,mode:c.mode,min:c.min??null,max:c.max??null,probability:round(c.mode==='cap'?mean(Float64Array.from(x,v=>(c.min!==undefined&&v<=c.min||c.max!==undefined&&v>=c.max)?1:0)):k/N)});}
 if(s.correlation){const vs=s.correlation.variables;result.correlation={variables:vs,declared:s.correlation.matrix,realizedPearson:vs.map(a=>vs.map(b=>round(pearson(data[a],data[b])))),realizedSpearman:vs.map(a=>vs.map(b=>round(spearman(data[a],data[b]))))};}
 // Applicability: share of trials whose inputs fall outside the declared valid range.
 const ranges=Object.entries(s.applicability);
 if(ranges.length){const by={};let outside=0;for(let t=0;t<N;t++){let out=false;for(const [v,r] of ranges){const x=data[v][t];if(x<r.min||x>r.max){by[v]=(by[v]??0)+1;out=true;}}if(out)outside++;}
  result.applicability={ranges:s.applicability,outsideShare:round(outside/N),byVariable:Object.fromEntries(ranges.map(([v])=>[v,round((by[v]??0)/N)])),applicable:outside/N<=0.05};}
 result.assumptions=s.assumptions.map(a=>({id:a.id,weight:a.weight,draws:meta.filter(m=>m.assumption===a.id).length}));
 return result;
}
// Deterministic scenarios evaluate the outputs at fixed variable values (no sampling).
export function evaluate(s,values){
 const cols=columnsOf(s),width=cols.length,index=new Map([...cols.map((c,i)=>[c,i]),...P(s).map((p,i)=>[p,width+i])]);
 const row=new Float64Array(width+P(s).length);
 P(s).forEach((p,i)=>{row[width+i]=s.parameters[p].estimate;});
 for(const [v,x] of Object.entries(values)){if(!index.has(v))fail('INVALID_ARGUMENT');row[index.get(v)]=num(x);}
 const out={};for(const o of O(s)){const y=compile(parse(s.outputs[o]),index)(row);row[index.get(o)]=y;out[o]=round(y);}return out;
}
// Marginal quantile of a variable at its base parameters (for pessimistic/base/optimistic scenarios).
export function marginalQuantile(s,v,p){const d=s.variables[v],q={};for(const k of DIST[d.dist].params)q[k]=typeof d[k]==='number'?d[k]:s.parameters[d[k].param].estimate;return DIST[d.dist].quantile(p,q);}
export function run(s,{seed,outer}){const r=simulate(s,{seed,outerFrom:0,outerTo:outer,outer});return summarize(s,{values:r.values,meta:r.meta,outer});}
export const resultDigest=r=>digest(r);
