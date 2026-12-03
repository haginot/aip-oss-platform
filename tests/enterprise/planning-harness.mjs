// Shared setup for the business planning suites (ENT-2401..2415). All data is a
// synthetic company generated here with its own PRNG, independently of the code
// under test, so expected values can be computed from the generator alone.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {startCluster,enterpriseFixture,scope as baseScope} from '../../scripts/enterprise/fixture.mjs';
import {Kernel} from '../../src/kernel.mjs';
import {RecoveryJournal} from '../../src/adapters/journal.mjs';

// Departments are row scopes. 'other' is an HR-only user (the fixture gives it the HR scope).
export const FIN={...baseScope,departmentId:'synthetic-corporate'},SALES={...baseScope,departmentId:'synthetic-sales'},MKT={...baseScope,departmentId:'synthetic-marketing'},HR={...baseScope,departmentId:'synthetic-hr'};
export const SCOPES=[FIN,SALES,MKT,HR];
// planner: owner of plans and records (all fields); approver: second person; worker: job runner;
// analyst: may query and run but not see RESTRICTED personal data; hrOnly: HR department only.
export const PLANNER='manager',APPROVER='reviewer',WORKER='publisher',ANALYST='operator',HR_ONLY='other',OUTSIDER='tenant2';
export const PURPOSES=['budget','forecast','simulation','workforce-planning'];
export async function code(promise){try{await promise;}catch(error){return error.code;}assert.fail('expected rejection');}
export async function rejects(promise,codes){const value=await code(promise);assert.ok([codes].flat().includes(value),`expected ${[codes].flat().join('|')}, got ${value}`);return value;}
export const tag=()=>randomUUID().slice(0,8);

export async function planningEnvironment({fixtureOptions={}}={}){
 let point=null;
 const fault=async name=>{if(name===point){point=null;const error=new Error('injected '+name);error.code='UNAVAILABLE';throw error;}};
 const cluster=await startCluster();let f;
 try{
  f=await enterpriseFixture(cluster,{fault,enterpriseScopes:SCOPES,...fixtureOptions});
  await setupGrants(f);
  const env={cluster,f,inject(name){point=name;},
   call:(who,operation,body={},key=randomUUID())=>env.f.kernel.enterprise(env.f.credentials[who],{operation,body,key}),
   restart(){f.kernel=new Kernel(f.state,new RecoveryJournal(f.journal.path),{fault});f.call=(who,operation,body={},key=randomUUID())=>f.kernel.enterprise(f.credentials[who],{operation,body,key});},
   async close(){await f.close();await cluster.close();}};
  return env;
 }catch(error){await f?.close();await cluster.close();throw error;}
}
export async function setupGrants(f){
 // The analyst may see confidential business data but not RESTRICTED personal data.
 await f.owner.query(`UPDATE enterprise_grants SET fields='["PUBLIC","INTERNAL","CONFIDENTIAL"]' WHERE principal=$1`,[ANALYST]);
}

// --- ontology ---------------------------------------------------------------
const C='CONFIDENTIAL',I='INTERNAL',R='RESTRICTED';
const key=(classification=I,extra={})=>({role:'key',classification,...extra}),ref=(to,classification=I)=>({role:'ref',ref:to,classification}),attr=(classification=I)=>({role:'attribute',classification});
const measure=(unit,aggregation,classification=C,extra={})=>({role:'measure',unit,aggregation,classification,...(unit==='currency'?{currency:'JPY'}:{}),...extra});
const period={role:'period',classification:I};
export const ONTOLOGY={
 business:{description:'事業',grain:['business'],fields:{business:key(),name:attr(),segment:attr()}},
 product:{description:'製品',grain:['product'],fields:{product:key(),business:ref('business'),name:attr()}},
 deal:{description:'案件',grain:['deal'],fields:{deal:key(),business:ref('business'),customer:attr(C),expectedAmount:measure('currency','sum'),plannedMonth:attr(I)}},
 contract:{description:'契約（月次）',grain:['contract','month'],fields:{contract:key(C),month:period,business:ref('business'),segment:attr(I),usage:measure('hours','sum'),tickets:measure('count','sum'),tenure:measure('months','mean'),churned:measure('count','sum'),monthlyFee:measure('currency','sum')}},
 revenue:{description:'売上（月次・製品別）',grain:['business','product','month'],fields:{business:ref('business'),product:ref('product'),month:period,units:measure('count','sum',C,{meaning:'出荷数量'}),amount:measure('currency','sum',C,{meaning:'税抜売上高'}),series:attr(I)}},
 cost:{description:'費用（月次・勘定別）',grain:['business','account','month'],fields:{business:ref('business'),account:key(I),month:period,amount:measure('currency','sum',C,{meaning:'税抜費用'}),series:attr(I)}},
 headcount:{description:'人員（月次・個人別）',grain:['person','month'],minGroupSize:3,fields:{person:key(R,{personal:true}),month:period,business:ref('business'),skill:attr(C),fte:measure('fte','sum'),salary:measure('currency','sum',R,{personal:true})}},
 equipment:{description:'設備（月次）',grain:['equipment','month'],fields:{equipment:key(),month:period,business:ref('business'),capacityHours:measure('hours','sum'),usedHours:measure('hours','sum')}},
 initiative:{description:'施策',grain:['initiative'],fields:{initiative:key(),business:ref('business'),name:attr(),owner:attr()}},
 kpi:{description:'KPI（月次）',grain:['business','metric','month'],fields:{business:ref('business'),metric:key(),month:period,value:measure('ratio','none')}}};
export async function defineOntology(env,who=PLANNER){
 for(const [type,d] of Object.entries(ONTOLOGY))await env.call(who,'planDefine',{type,version:1,...structuredClone(d)});
}

// --- synthetic company --------------------------------------------------------
export function mulberry32(seed){let a=seed>>>0;return ()=>{a=a+0x6D2B79F5>>>0;let t=a;t=Math.imul(t^t>>>15,t|1);t^=t+Math.imul(t^t>>>7,t|61);return ((t^t>>>14)>>>0)/4294967296;};}
export const months=(from,to)=>{const out=[];let [y,m]=from.split('-').map(Number);for(;;){const s=`${y}-${String(m).padStart(2,'0')}`;if(s>to)break;out.push(s);m++;if(m>12){m=1;y++;}}return out;};
export const addMonths=(m,n)=>{const [y,mo]=m.split('-').map(Number),t=y*12+mo-1+n;return `${Math.floor(t/12)}-${String(t%12+1).padStart(2,'0')}`;};
export const nextMonth=m=>addMonths(m,1);
// A month closes five days after it ends; its actuals become available then.
export const closeOf=m=>`${nextMonth(m)}-05T09:00:00.000Z`;
export const LAST_CLOSED=(()=>{let m='2022-01';for(const x of months('2022-01','2030-12')){if(Date.parse(closeOf(x))<=Date.now())m=x;}return m;})();
export const lineage=(source='synthetic://erp/gl',sourceVersion='v1')=>({source,sourceVersion});
export const PRODUCTS=[{product:'prod-basic',business:'biz-saas',name:'ベーシック',base:1200,trend:8,price:9800,amplitude:0.12},
 {product:'prod-pro',business:'biz-saas',name:'プロ',base:400,trend:4,price:29800,amplitude:0.08},
 {product:'prod-advisory',business:'biz-consult',name:'アドバイザリー',base:60,trend:0.5,price:450000,amplitude:0.2}];
// Seasonality peaks in March (fiscal year end) and dips in August.
export const season=m=>{const mo=Number(m.slice(5));return 1+(mo===3?1:mo===8?-1:Math.cos((mo-3)/12*2*Math.PI)*0.4);};
export function demand(p,m,index,rng){return Math.max(0,Math.round((p.base+p.trend*index)*(1+p.amplitude*(season(m)-1))*(1+0.04*(rng()*2-1))));}
export async function seedMasters(env,who=PLANNER){
 await env.call(who,'planRecord',{type:'business',version:1,scope:FIN,rows:[{values:{business:'biz-saas',name:'SaaS事業',segment:'subscription'},validFrom:'2020-04-01T00:00:00.000Z',recordedAt:'2021-12-01T00:00:00.000Z',purposes:PURPOSES,lineage:lineage('synthetic://master/business')},
  {values:{business:'biz-consult',name:'コンサル事業',segment:'project'},validFrom:'2020-04-01T00:00:00.000Z',recordedAt:'2021-12-01T00:00:00.000Z',purposes:PURPOSES,lineage:lineage('synthetic://master/business')}]});
 await env.call(who,'planRecord',{type:'product',version:1,scope:FIN,rows:PRODUCTS.map(p=>({values:{product:p.product,business:p.business,name:p.name},validFrom:'2020-04-01T00:00:00.000Z',recordedAt:'2021-12-02T00:00:00.000Z',purposes:PURPOSES,lineage:lineage('synthetic://master/product')}))});
}
// Monthly actual revenue per product. Returns the generated truth for independent expectations.
export function revenueTruth({from='2022-01',to=LAST_CLOSED,seed=2411}={}){
 const rng=mulberry32(seed),rows=[];const all=months('2022-01',to);
 for(const [index,m] of all.entries())for(const p of PRODUCTS){const units=demand(p,m,index,rng);if(m>=from)rows.push({business:p.business,product:p.product,month:m,units,amount:units*p.price});}
 return rows;
}
export async function seedRevenue(env,{from='2022-01',to=LAST_CLOSED,seed=2411,who=PLANNER,scope=SALES,purposes=PURPOSES}={}){
 const truth=revenueTruth({from,to,seed});
 for(let i=0;i<truth.length;i+=500)await env.call(who,'planRecord',{type:'revenue',version:1,scope,rows:truth.slice(i,i+500).map(x=>({values:{business:x.business,product:x.product,month:x.month,units:x.units,amount:x.amount,series:'actual'},units:{units:'count',amount:'JPY'},recordedAt:closeOf(x.month),purposes,lineage:lineage('synthetic://erp/sales-ledger',`close-${x.month}`)}))});
 return truth;
}
// Twelve synthetic employees; names are personal data (RESTRICTED).
export const PEOPLE=Array.from({length:12},(_,i)=>({person:`emp-${String(i+1).padStart(3,'0')}`,business:i<9?'biz-saas':'biz-consult',skill:['engineer','engineer','sales','engineer','support','sales','engineer','data','support','consultant','consultant','consultant'][i],salary:480000+i*23000}));
export async function seedHeadcount(env,{from='2026-04',to=LAST_CLOSED,who=PLANNER}={}){
 const rows=[];for(const m of months(from,to))for(const p of PEOPLE)rows.push({values:{person:p.person,month:m,business:p.business,skill:p.skill,fte:1,salary:p.salary},units:{fte:'fte',salary:'JPY'},recordedAt:closeOf(m),purposes:['workforce-planning','budget'],lineage:lineage('synthetic://hr/payroll',`payroll-${m}`)});
 await env.call(who,'planRecord',{type:'headcount',version:1,scope:HR,rows});
 return rows;
}
export function rowsOf(result){return result.rows.map(x=>x.values);}

// --- simulation helpers -------------------------------------------------------
export const LIMITS={maxTrials:400000,maxCostUnits:1e9,maxMillis:120000};
export const TERMINAL=['SUCCEEDED','FAILED','CANCELLED','TRUNCATED','REVOKED','ENVIRONMENT_CHANGED','STALE','APPROVED'];
export async function createModel(env,{id='model-'+tag(),version=1,scope=FIN,purpose='simulation',inputs=[],spec,description='合成モデル',who=PLANNER}={}){
 return env.call(who,'simModelCreate',{id,version,scope,purpose,description,inputs,spec});
}
export async function createJob(env,{id='job-'+tag(),model,version=1,scope=FIN,purpose='simulation',seed=20261203,trials=20000,limits=LIMITS,tolerance,who=ANALYST}={}){
 return env.call(who,'simJobCreate',{id,scope,model,version,purpose,seed,trials,limits,...(tolerance?{tolerance}:{})});
}
export async function runJob(env,id,{who=WORKER,steps=500}={}){
 let j;for(let i=0;i<steps;i++){j=await env.call(who,'simJobStep',{id});if(TERMINAL.includes(j.state))return j;}
 throw Error('job did not finish');
}
export async function simulateModel(env,spec,{seed=20261203,trials=20000,limits=LIMITS,purpose='simulation'}={}){
 const m=await createModel(env,{spec,purpose});const j=await createJob(env,{model:m.model,seed,trials,limits,purpose});return {model:m,job:await runJob(env,j.id)};
}

// --- churn and demand forecasting data ------------------------------------------
// Monthly contract snapshots. Churn in month t is drawn from a known logistic model of
// the month t-2 snapshot (what is available at the start of month t), so the true
// probability of every row is known to the test and independent of the code under test.
export const churnProbability=x=>1/(1+Math.exp(-(-4.2+0.95*x.tickets-0.03*(x.usage-100))));
export function contractTruth({contracts=200,seed=2413,to=LAST_CLOSED}={}){
 const rng=mulberry32(seed),rows=[];
 for(let i=0;i<contracts;i++){
  const start=addMonths('2024-01',Math.floor(i/contracts*20)),base=60+80*rng(),risk=rng()<0.3,history=[];
  for(const m of months(start,to)){
   const tenure=history.length,usage=Math.max(0,Math.round(base*(1+0.3*(rng()-0.5))-(risk?tenure*1.5:0))),tickets=Math.floor(rng()*(risk?5:2.2));
   const lag=history.at(-2),p=lag?churnProbability(lag):0,churned=lag&&rng()<p?1:0;
   const row={contract:`ct-${String(i).padStart(4,'0')}`,month:m,segment:i%3===0?'enterprise':'smb',usage,tickets,tenure,churned,probability:p};history.push(row);rows.push(row);
   if(churned)break;
  }
 }
 return rows;
}
export async function seedContracts(env,options={}){
 const truth=contractTruth(options);
 for(let i=0;i<truth.length;i+=1000)await env.call(options.who??PLANNER,'planRecord',{type:'contract',version:1,scope:SALES,rows:truth.slice(i,i+1000).map(x=>({values:{contract:x.contract,month:x.month,business:'biz-saas',segment:x.segment,usage:x.usage,tickets:x.tickets,tenure:x.tenure,churned:x.churned,monthlyFee:98000},units:{usage:'hours',tickets:'count',tenure:'months',churned:'count',monthlyFee:'JPY'},recordedAt:closeOf(x.month),purposes:PURPOSES,lineage:lineage('synthetic://crm/contracts',`snapshot-${x.month}`)}))});
 return truth;
}
export const churnTraining=(env,{id='ts-churn-'+tag(),availability='point-in-time',lag=2,periodFrom='2024-04',periodTo=LAST_CLOSED,who=PLANNER}={})=>env.call(who,'planDerive',{id,kind:'training-set',scope:FIN,training:{asOf:new Date().toISOString(),purpose:'forecast',entity:['contract'],target:{type:'contract',measure:'churned'},
 features:['usage','tickets','tenure'].map(measure=>({name:`${measure}_lag${lag}`,type:'contract',measure,lag})),periodFrom,periodTo,availability}});
export const demandTraining=(env,{id='ts-demand-'+tag(),availability='point-in-time',features=[{name:'lag12',lag:12},{name:'lag2',lag:2}],periodFrom='2023-01',periodTo=LAST_CLOSED,who=PLANNER}={})=>env.call(who,'planDerive',{id,kind:'training-set',scope:FIN,training:{asOf:new Date().toISOString(),purpose:'forecast',entity:['business','product'],target:{type:'revenue',measure:'units'},
 features:features.map(f=>({name:f.name,type:'revenue',measure:'units',lag:f.lag})),periodFrom,periodTo,availability}});
export const declare=(env,{id='decl-'+tag(),target='demand',use='budget-planning',accuracy={metric:'mape',max:0.1},coverage={nominal:0.8,min:0.65,max:0.95},who=PLANNER}={})=>
 env.call(who,'fcDeclare',{id,scope:FIN,target,use,purpose:'forecast',accuracy,...(TARGET_KIND[target]==='regression'?{coverage}:{})});
const TARGET_KIND={demand:'regression',unitPrice:'regression',unitCost:'regression',churn:'classification'};
export const train=(env,{id='fc-'+tag(),declaration,dataset,split={trainTo:'2025-06',validationTo:'2025-12',evaluationTo:LAST_CLOSED},endpoint='local-statistics',who=PLANNER}={})=>
 env.call(who,'fcTrain',{id,scope:FIN,declaration,dataset,split,endpoint});

// --- budgets ----------------------------------------------------------------------
export const RULES={currency:'JPY',fiscalYearStartMonth:4,allocation:{pool:'shared-it',basis:'headcount'}};
export const SALES_DRIVERS=[{business:'biz-saas',product:'prod-basic',segment:'smb',units:1500,price:9800,retention:0.97,unitCost:2500,headcount:6,costPerHead:650000},
 {business:'biz-saas',product:'prod-pro',segment:'enterprise',units:500,price:29800,retention:0.98,unitCost:9000,headcount:3,costPerHead:700000}];
export const CORP_DRIVERS=[{business:'biz-consult',product:'prod-advisory',segment:'enterprise',units:70,price:450000,retention:1,unitCost:150000,headcount:3,costPerHead:900000}];
// Independent expectation of one driver line (annual), as the budget method is documented.
export const expectedLine=d=>{const u=d.units*d.retention;return {revenue:Math.round(u*d.price)*12,cogs:Math.round(u*d.unitCost)*12,personnel:Math.round(d.headcount*d.costPerHead)*12};};
export async function createBudgets(env,{suffix=tag(),fiscalYear=2026,confirm=true,ic=1200000,pool=12000000}={}){
 const sales=await env.call(PLANNER,'budgetCreate',{id:'b-sales-'+suffix,scope:SALES,fiscalYear,owner:PLANNER,rules:RULES,assumptions:[{id:'price',text:'価格据え置き'},{id:'retention',text:'継続率97%以上',value:0.97}],drivers:SALES_DRIVERS,intercompany:[{ref:'ic-'+suffix,counterparty:'synthetic-corporate',side:'revenue',amount:ic}]});
 const corp=await env.call(PLANNER,'budgetCreate',{id:'b-corp-'+suffix,scope:FIN,fiscalYear,owner:PLANNER,rules:RULES,assumptions:[{id:'pipeline',text:'案件化率維持'}],drivers:CORP_DRIVERS,intercompany:[{ref:'ic-'+suffix,counterparty:'synthetic-sales',side:'cost',amount:ic}],sharedCosts:[{pool:'shared-it',amount:pool}]});
 if(!confirm)return {sales,corp};
 return {sales:await env.call(APPROVER,'budgetConfirm',{id:sales.id,revision:sales.revision}),corp:await env.call(APPROVER,'budgetConfirm',{id:corp.id,revision:corp.revision})};
}

// --- resources --------------------------------------------------------------------
export async function seedInitiatives(env,ids=[['ini-hire-early','採用前倒し'],['ini-ads','広告配分の変更']]){
 await env.call(PLANNER,'planRecord',{type:'initiative',version:1,scope:FIN,rows:ids.map(([initiative,name])=>({values:{initiative,business:'biz-saas',name,owner:PLANNER},validFrom:'2026-10-01T00:00:00.000Z',recordedAt:new Date().toISOString(),purposes:PURPOSES,lineage:lineage('synthetic://plan/initiatives')}))});
}
export const RESOURCE_PLAN={from:'2026-11',to:'2027-03',
 demands:[{initiative:'ini-hire-early',skill:'engineer',hours:400,from:'2026-12',to:'2027-03'},{initiative:'ini-ads',skill:'data',hours:160,from:'2027-01',to:'2027-03'},{initiative:'ini-ads',skill:'ml-research',hours:40,from:'2027-03',to:'2027-03'}],
 assignments:[{person:'emp-001',initiative:'ini-hire-early',skill:'engineer',hours:120,from:'2026-12',to:'2027-03'},{person:'emp-002',initiative:'ini-hire-early',skill:'engineer',hours:160,from:'2026-12',to:'2027-03'},
  {person:'emp-004',initiative:'ini-hire-early',skill:'engineer',hours:60,from:'2026-12',to:'2027-01'},{person:'emp-004',initiative:'ini-hire-early',skill:'engineer',hours:60,from:'2027-01',to:'2027-02'},
  {person:'emp-001',initiative:'ini-ads',skill:'data',hours:80,from:'2027-01',to:'2027-03'},{person:'emp-010',initiative:'ini-ads',skill:'data',hours:40,from:'2027-01',to:'2027-01'}],
 hiring:[{skill:'engineer',count:1,startMonth:'2026-11',leadTimeMonths:3,costPerMonth:600000}],
 outsourcing:[{skill:'data',initiative:'ini-ads',hours:80,from:'2027-01',to:'2027-03',costPerHour:8000}],
 equipment:[{equipment:'srv-01',capacityHours:700,demands:[{initiative:'ini-hire-early',hours:500,from:'2027-01',to:'2027-03'},{initiative:'ini-ads',hours:300,from:'2027-01',to:'2027-01'}]}],
 spendLimit:1000000};

// --- scenario comparison ------------------------------------------------------------
// Monthly SaaS economics for prod-basic. Each initiative changes the model's assumptions.
export function scenarioSpec(dataset,{lift=null,fixed=6000000,hires=0,extraSpend=0,liftMode=0.05}={}){
 return {parameters:{baseUnits:{fromArtifact:dataset,measure:'units'}},
  variables:{demand:{dist:'normal',mean:{param:'baseUnits'},sd:120},price:{dist:'triangular',min:9300,mode:9800,max:10100},churn:{dist:'beta',alpha:2,beta:60},unitCost:{dist:'uniform',min:2300,max:2700},
   ...(lift?{lift:{dist:'triangular',min:0,mode:liftMode,max:0.12}}:{})},
  correlation:{variables:['demand','price'],matrix:[[1,-0.3],[-0.3,1]]},shocks:[{id:'recession',probability:0.08,effects:[{variable:'demand',multiply:0.75}]}],
  outputs:{units:`demand${lift?'*(1+lift)':''}*(1-churn)`,revenue:'units*price',profit:`units*(price-unitCost)-${fixed+hires*600000+extraSpend}`,cash:`profit-${hires*1500000}`,fte:`${12+hires}`},targets:{profit:4000000}};
}
export const INITIATIVES={'ini-status-quo':{},'ini-hire-early':{hires:2},'ini-ads':{lift:true,extraSpend:1500000}};
export async function scenarioJobs(env,{dataset,initiatives=INITIATIVES,seed=777,trials=20000}={}){
 const jobs={};
 for(const [initiative,options] of Object.entries(initiatives)){const m=await createModel(env,{inputs:[dataset],spec:scenarioSpec(dataset,options),description:initiative});
  const j=await runJob(env,(await createJob(env,{model:m.model,seed,trials})).id);if(j.state!=='SUCCEEDED')throw Error('scenario job failed '+j.state);jobs[initiative]=j;}
 return jobs;
}
export async function scenarioSetup(env){
 await seedInitiatives(env,[['ini-status-quo','現状維持'],['ini-hire-early','採用前倒し'],['ini-ads','広告配分の変更']]);
 const dataset=await env.call(PLANNER,'planDerive',{id:'ds-scn-'+tag(),kind:'dataset',scope:FIN,query:{type:'revenue',asOf:new Date().toISOString(),purpose:'simulation',where:{product:'prod-basic'},periodFrom:'2026-01'}});
 return {dataset,jobs:await scenarioJobs(env,{dataset:dataset.id})};
}
export const compareBody=(jobs,extra={})=>({id:'cmp-'+tag(),scope:FIN,initiatives:Object.entries(jobs).map(([initiative,j])=>({initiative,job:j.id})),outputs:['revenue','profit','cash','fte','units'],target:{output:'profit',value:4000000},...extra});

// --- rolling forecasts --------------------------------------------------------------
// Actuals through September, then an October with half the usual volume (a structural
// break), and a churn KPI that leaves its assumed range in October.
export async function rollingSetup(env,{modelAsOf='2026-08-10T00:00:00.000Z',expiresIn=30*86400000}={}){
 const truth=await seedRevenue(env,{to:'2026-09'});
 const october=PRODUCTS.map(p=>{const units=Math.round(truth.filter(x=>x.product===p.product&&x.month==='2026-09')[0].units*0.5);return {business:p.business,product:p.product,month:'2026-10',units,amount:units*p.price};});
 await env.call(PLANNER,'planRecord',{type:'revenue',version:1,scope:SALES,rows:october.map(x=>({values:{...x,series:'actual'},units:{units:'count',amount:'JPY'},recordedAt:closeOf('2026-10'),purposes:PURPOSES,lineage:lineage('synthetic://erp/sales-ledger','close-2026-10')}))});
 await env.call(PLANNER,'planRecord',{type:'kpi',version:1,scope:SALES,rows:['2026-06','2026-07','2026-08','2026-09','2026-10'].map(m=>({values:{business:'biz-saas',metric:'churn-rate',month:m,value:m==='2026-10'?0.06:0.03},units:{value:'ratio'},recordedAt:closeOf(m),purposes:PURPOSES,lineage:lineage('synthetic://crm/kpi')}))});
 const ds=await env.call(PLANNER,'planDerive',{id:'ts-roll-'+tag(),kind:'training-set',scope:FIN,training:{asOf:modelAsOf,purpose:'forecast',entity:['business','product'],target:{type:'revenue',measure:'units'},features:[{name:'lag12',type:'revenue',measure:'units',lag:12},{name:'lag2',type:'revenue',measure:'units',lag:2}],periodFrom:'2023-01',periodTo:'2026-07',availability:'point-in-time'}});
 const d=await declare(env,{accuracy:{metric:'mape',max:0.06}});const m=await train(env,{declaration:d.id,dataset:ds.id,split:{trainTo:'2025-06',validationTo:'2025-12',evaluationTo:'2026-07'}});
 if(m.state!=='PASSED')throw Error('rolling model did not pass: '+m.state+' '+JSON.stringify(m.evaluation?.failures));
 const approved=await env.call(APPROVER,'fcApprove',{id:m.id,revision:m.revision,expiresAt:new Date(Date.now()+expiresIn).toISOString(),acknowledge:m.evaluation.warnings});
 return {truth:[...truth,...october],model:approved};
}
export const ROLL_ASSUMPTIONS=[{name:'churn',business:'biz-saas',metric:'churn-rate',expected:0.03,tolerance:0.01}];
