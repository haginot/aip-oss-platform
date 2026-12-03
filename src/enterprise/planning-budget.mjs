// ENT-2401 driver-based budgets, ENT-2402 budget vs actual and landing forecast,
// ENT-2403 resource planning.
//
// Budgets are computed from drivers (volume, price, retention, unit cost, headcount)
// per business, product and customer segment; every revision is a new version and a
// confirmed budget never changes. Consolidation shares one set of rules (fiscal
// calendar, currency, allocation basis), eliminates intercompany pairs and rejects
// double counting and mismatched rules. Variance analysis keeps budget, actual and
// landing forecast apart and decomposes the difference exactly into timing (phasing),
// price, volume, mix and, for shared costs, spend and allocation, each traced to the
// records and definitions used. It reads actuals only; it can never change them.
import {exact,fail,digest} from '../contracts.mjs';
import {id} from './contracts.mjs';
import {now,time,text,list,finite,month,addMonths,monthsBetween,monthStart,nextMonth,ownScope,hasScope,visibleLabel,mergeConstraints,load,findObject,insert,save,summary,who,same,expectRevision} from './planning-store.mjs';
import {asOfRows,definitions} from './planning-semantic.mjs';
import {ownConstraints} from './simulation-models.mjs';

const round=x=>Math.round(x);
const r6=x=>x===null||x===undefined?null:Number(x.toFixed(6));
const fyMonths=(year,start)=>monthsBetween(`${year}-${String(start).padStart(2,'0')}`,addMonths(`${year}-${String(start).padStart(2,'0')}`,11));

// --- ENT-2401 ------------------------------------------------------------------
function validateRules(x){
 exact(x,['currency','fiscalYearStartMonth','allocation']);if(!/^[A-Z]{3}$/.test(x.currency)||!Number.isSafeInteger(x.fiscalYearStartMonth)||x.fiscalYearStartMonth<1||x.fiscalYearStartMonth>12)fail('INVALID_ARGUMENT');
 exact(x.allocation,['pool','basis']);id(x.allocation.pool);if(!['headcount','revenue'].includes(x.allocation.basis))fail('INVALID_ARGUMENT');return x;
}
async function computeLines(k,r,c,drivers){
 list(drivers,100);if(!drivers.length)fail('INVALID_ARGUMENT');const seen=new Set(),products=new Map((await asOfRows(k,r,c,'product',now(k),'budget')).map(x=>[x.data.values.product,x]));
 return drivers.map(d=>{
  exact(d,['business','product','segment','units','price','retention','unitCost','headcount','costPerHead']);id(d.business);id(d.product);id(d.segment);
  finite(d.units,{min:0,max:1e9});finite(d.price,{min:0,max:1e12});finite(d.retention,{min:0,max:1});finite(d.unitCost,{min:0,max:1e12});finite(d.headcount,{min:0,max:1e5});finite(d.costPerHead,{min:0,max:1e9});
  // Drivers refer to the planning ontology through declared keys.
  const p=products.get(d.product);if(!p||p.data.values.business!==d.business)fail('INVALID_REFERENCE',{product:d.product});
  const key=`${d.business}:${d.product}:${d.segment}`;if(seen.has(key))fail('DOUBLE_COUNT',{line:key});seen.add(key);
  const units=d.units*d.retention,monthly={units,revenue:round(units*d.price),cogs:round(units*d.unitCost),personnel:round(d.headcount*d.costPerHead)};
  return {key,...d,monthly,annual:Object.fromEntries(Object.entries(monthly).map(([n,v])=>[n,n==='units'?v*12:v*12])),contribution:12*(monthly.revenue-monthly.cogs-monthly.personnel)};
 });
}
function totals(lines,ic,shared){
 const sum=f=>lines.reduce((s,l)=>s+f(l),0);
 const t={revenue:sum(l=>l.annual.revenue),cogs:sum(l=>l.annual.cogs),personnel:sum(l=>l.annual.personnel),headcount:sum(l=>l.headcount),
  icRevenue:ic.filter(x=>x.side==='revenue').reduce((s,x)=>s+x.amount,0),icCost:ic.filter(x=>x.side==='cost').reduce((s,x)=>s+x.amount,0),shared:shared.reduce((s,x)=>s+x.amount,0)};
 t.contribution=t.revenue+t.icRevenue-t.cogs-t.personnel-t.icCost;return t;
}
async function budgetVersion(k,r,c,b,version){
 const assumptions=list(b.assumptions,30).map(a=>{exact(a,['id','text','value'],['id','text']);id(a.id);text(a.text,300);if(a.value!==undefined)finite(a.value);return a;});
 const ic=list(b.intercompany??[],50).map(x=>{exact(x,['ref','counterparty','side','amount']);id(x.ref);id(x.counterparty);if(!['revenue','cost'].includes(x.side))fail('INVALID_ARGUMENT');finite(x.amount,{min:0,max:1e13});return x;});
 const shared=list(b.sharedCosts??[],10).map(x=>{exact(x,['pool','amount']);id(x.pool);finite(x.amount,{min:0,max:1e13});return x;});
 const lines=await computeLines(k,r,c,b.drivers);const content={version,drivers:b.drivers,assumptions,intercompany:ic,sharedCosts:shared,lines,totals:totals(lines,ic,shared)};
 return {...content,digest:digest(content),at:now(k),by:who(c),reason:b.reason??null};
}
async function consolidate(k,r,c,b){
 exact(b,['budgets']);list(b.budgets,20);if(b.budgets.length<1)fail('INVALID_ARGUMENT');if(new Set(b.budgets).size!==b.budgets.length)fail('DOUBLE_COUNT',{reason:'a budget is listed twice'});
 const budgets=[];for(const key of b.budgets)budgets.push(await load(k,r,c,key,{kind:'budget'}));
 // Shared rules: one fiscal calendar, currency, year and allocation basis for every department.
 const rules=budgets[0].data.rules,year=budgets[0].data.fiscalYear;
 for(const x of budgets)if(digest(x.data.rules)!==digest(rules)||x.data.fiscalYear!==year)fail('DEFINITION_MISMATCH',{budget:x.id,reason:'fiscal calendar, currency or allocation basis differ'});
 const current=x=>x.data.versions.at(-1),lines=new Map();
 for(const x of budgets)for(const l of current(x).lines){if(lines.has(l.key))fail('DOUBLE_COUNT',{line:l.key,budgets:[lines.get(l.key),x.id]});lines.set(l.key,x.id);}
 // Intercompany: each reference needs one revenue and one cost side of equal amount in two departments.
 const ic=new Map();for(const x of budgets)for(const e of current(x).intercompany)(ic.get(e.ref)??ic.set(e.ref,[]).get(e.ref)).push({...e,budget:x.id,department:x.scope.departmentId});
 const eliminations=[];
 for(const [ref,sides] of ic){const rev=sides.filter(s=>s.side==='revenue'),cost=sides.filter(s=>s.side==='cost');
  if(rev.length!==1||cost.length!==1)fail('IC_UNMATCHED',{ref});if(rev[0].amount!==cost[0].amount)fail('IC_MISMATCH',{ref,revenue:rev[0].amount,cost:cost[0].amount});
  if(rev[0].counterparty!==cost[0].department||cost[0].counterparty!==rev[0].department)fail('IC_UNMATCHED',{ref,reason:'counterparties do not match'});eliminations.push({ref,amount:rev[0].amount,seller:rev[0].budget,buyer:cost[0].budget});}
 // Shared costs are allocated by the shared basis with the largest-remainder rule, so allocations sum exactly.
 const pools=budgets.flatMap(x=>current(x).sharedCosts.map(p=>({...p,owner:x.id}))),basis=x=>rules.allocation.basis==='headcount'?current(x).totals.headcount:current(x).totals.revenue;
 const total=budgets.reduce((s,x)=>s+basis(x),0),allocation=Object.fromEntries(budgets.map(x=>[x.id,0]));
 for(const p of pools){if(!total)fail('INVALID_ARGUMENT',{reason:'empty allocation basis'});const raw=budgets.map(x=>({id:x.id,v:p.amount*basis(x)/total}));const floor=raw.map(x=>({...x,f:Math.floor(x.v)}));let rest=p.amount-floor.reduce((s,x)=>s+x.f,0);
  for(const x of [...floor].sort((a,b)=>(b.v-b.f)-(a.v-a.f)||a.id.localeCompare(b.id))){if(rest<=0)break;x.f++;rest--;}for(const x of floor)allocation[x.id]+=x.f;}
 const departments=budgets.map(x=>{const t=current(x).totals;return {budget:x.id,department:x.scope.departmentId,version:current(x).version,state:x.state,revenue:t.revenue+t.icRevenue,cost:t.cogs+t.personnel+t.icCost,allocated:allocation[x.id],contribution:t.contribution-allocation[x.id]};});
 const eliminated=eliminations.reduce((s,e)=>s+e.amount,0),revenue=departments.reduce((s,d)=>s+d.revenue,0)-eliminated,cost=departments.reduce((s,d)=>s+d.cost,0)-eliminated+pools.reduce((s,p)=>s+p.amount,0);
 return {fiscalYear:year,rules,departments,eliminations,sharedCosts:pools.map(p=>({pool:p.pool,amount:p.amount,owner:p.owner})),allocation,company:{revenue,cost,profit:revenue-cost},
  confirmed:budgets.every(x=>x.state==='CONFIRMED'),constraints:mergeConstraints(...budgets.map(x=>x.data.constraints))};
}

// --- ENT-2402 --------------------------------------------------------------------
async function variance(k,r,c,b,x){
 const budget=await load(k,r,c,b.budget,{kind:'budget'});if(budget.state!=='CONFIRMED')fail('INVALID_STATE',{reason:'variance is measured against a confirmed budget'});
 const v=budget.data.versions.find(y=>y.version===budget.data.confirmed.version),rules=budget.data.rules,period=month(b.period);
 const fy=fyMonths(budget.data.fiscalYear,rules.fiscalYearStartMonth);if(!fy.includes(period))fail('INVALID_ARGUMENT',{reason:'period outside the fiscal year'});
 const close=await findObject(r,c,closeKey(budget.scope,period));const closedAt=close?.state==='CLOSED'?close.data.closedAt:null;
 if(b.basis==='close'&&!closedAt)fail('INVALID_STATE',{reason:'period not closed'});
 const asOf=b.basis==='close'?closedAt:now(k);
 const revenue=await asOfRows(k,r,c,'revenue',asOf,'budget'),defs=await definitions(r,c,'revenue');
 const actualOf=(product,m)=>revenue.filter(y=>y.data.values.product===product&&y.data.values.month===m&&y.data.values.series==='actual');
 const ref=y=>({id:y.id,version:y.version,recordedAt:y.recorded_at.toISOString()});
 const rows=[],quality={missing:[],late:[],adjustments:[],orgChanges:[],noPhasingHistory:[]};const phasing=[];
 for(const l of v.lines){
  const pB=l.price,uB=l.monthly.units,BB=l.monthly.revenue;
  // Timing: re-phase the annual budget by last fiscal year's actual monthly shares.
  const prior=fy.map(m=>addMonths(m,-12)),hist=prior.map(m=>actualOf(l.product,m)).map(a=>a.reduce((s,y)=>s+y.data.values.units,0));
  const histTotal=hist.reduce((s,h)=>s+h,0),idx=fy.indexOf(period);let uStar=uB;
  if(histTotal>0&&prior.every(m=>actualOf(l.product,m).length)){uStar=uB*12*hist[idx]/histTotal;phasing.push(...prior.flatMap(m=>actualOf(l.product,m).map(ref)));}else quality.noPhasingHistory.push(l.product);
  const actual=actualOf(l.product,period);const row={product:l.product,business:l.business,segment:l.segment,budget:{units:r6(uB),price:pB,revenue:BB},rephased:{units:r6(uStar),revenue:r6(uStar*pB)},actual:null};
  if(!actual.length){quality.missing.push({product:l.product,period});rows.push(row);continue;}
  const uA=actual.reduce((s,y)=>s+y.data.values.units,0),A=actual.reduce((s,y)=>s+y.data.values.amount,0),pA=uA?A/uA:pB;
  for(const y of actual){if(y.data.values.business!==l.business)quality.orgChanges.push({product:l.product,budgetBusiness:l.business,actualBusiness:y.data.values.business,record:y.id});
   if(y.version>1)quality.adjustments.push({...ref(y),reason:y.data.correction?.reason??null});if(closedAt&&y.recorded_at.getTime()>Date.parse(closedAt))quality.late.push(ref(y));}
  row.actual={units:uA,price:pA,revenue:A,records:actual.map(ref)};row.raw={uStar};row.effects={timing:uStar*pB-BB,price:uA*(pA-pB),volumeAndMix:uA*pB-uStar*pB,total:A-BB};rows.push(row);
 }
 const covered=rows.filter(y=>y.actual);const UA=covered.reduce((s,y)=>s+y.actual.units,0),US=covered.reduce((s,y)=>s+y.raw.uStar,0),PS=US?covered.reduce((s,y)=>s+y.raw.uStar*y.budget.price,0)/US:0;
 const effects={timing:covered.reduce((s,y)=>s+y.effects.timing,0),price:covered.reduce((s,y)=>s+y.effects.price,0),volume:(UA-US)*PS,mix:covered.reduce((s,y)=>s+y.actual.units*y.budget.price,0)-UA*PS};
 const total=covered.reduce((s,y)=>s+y.actual.revenue-y.budget.revenue,0);effects.total=total;effects.residual=total-(effects.timing+effects.price+effects.volume+effects.mix);
 for(const y of covered){delete y.raw;y.actual.price=r6(y.actual.price);y.effects=Object.fromEntries(Object.entries(y.effects).map(([n,v_])=>[n,r6(v_)]));}
 // Shared cost: spend at the budget share plus the effect of the actual allocation share.
 let allocation=null;
 if(b.allocation){
  exact(b.allocation,['budgetShare','budgetPool']);finite(b.allocation.budgetShare,{min:0,max:1});finite(b.allocation.budgetPool,{min:0});
  const pool=rules.allocation.pool,cost=(await asOfRows(k,r,c,'cost',asOf,'budget')).filter(y=>y.data.values.account===pool&&y.data.values.month===period);
  const people=(await asOfRows(k,r,c,'headcount',asOf,'budget')).filter(y=>y.data.values.month===period);
  if(!cost.length||!people.length){allocation={available:false,reason:!cost.length?'NO_POOL_ACTUAL':'NO_HEADCOUNT_ACCESS'};}
  else{const businesses=new Set(v.lines.map(l=>l.business)),mine=people.filter(y=>businesses.has(y.data.values.business)).reduce((s,y)=>s+y.data.values.fte,0),all=people.reduce((s,y)=>s+y.data.values.fte,0);
   const Apool=cost.reduce((s,y)=>s+y.data.values.amount,0),Bpool=b.allocation.budgetPool/12,bs=b.allocation.budgetShare,as=all?mine/all:0;
   allocation={available:true,pool,actualPool:Apool,budgetPool:r6(Bpool),budgetShare:bs,actualShare:r6(as),spend:r6((Apool-Bpool)*bs),allocation:r6(Apool*(as-bs)),total:r6(Apool*as-Bpool*bs),records:cost.map(ref),headcountRows:people.length};}
 }
 // Landing forecast: closed months at actual, the rest at budget scaled by the year-to-date run rate.
 const closedMonths=fy.filter(m=>Date.parse(`${nextMonth(m)}-05T00:00:00.000Z`)<=Date.parse(asOf)&&v.lines.some(l=>actualOf(l.product,m).length));
 const ytdA=closedMonths.reduce((s,m)=>s+v.lines.reduce((t,l)=>t+actualOf(l.product,m).reduce((q,y)=>q+y.data.values.amount,0),0),0),ytdB=closedMonths.length*v.totals.revenue/12;
 const rate=ytdB?ytdA/ytdB:1,remaining=(12-closedMonths.length)*v.totals.revenue/12;
 const landing={budget:v.totals.revenue,actualToDate:ytdA,closedMonths,forecastRemaining:r6(remaining*rate),landing:r6(ytdA+remaining*rate),method:'run-rate of year-to-date actual against budget',runRate:r6(rate)};
 return {period,basis:b.basis,asOf,closedAt,budget:{id:budget.id,version:v.version,digest:v.digest},definitions:{revenue:defs.at(-1)?.version??null},rows,
  effects:Object.fromEntries(Object.entries(effects).map(([n,y])=>[n,n==='residual'?y:r6(y)])),allocation,quality,sources:{phasing,actual:covered.flatMap(y=>y.actual.records)},landing,
  constraints:mergeConstraints(budget.data.constraints,...revenue.filter(y=>covered.some(z=>z.actual.records.some(q=>q.id===y.id))).map(y=>({classification:y.scope.classification,scopes:[y.scope],purposes:null,columns:[],units:[],personal:false})))};
}
const closeKey=(scope,period)=>`close-${scope.departmentId}-${period}`;

// --- ENT-2403 ------------------------------------------------------------------------
async function resources(k,r,c,b){
 const asOf=time(b.asOf);month(b.from);month(b.to);if(b.from>b.to)fail('INVALID_ARGUMENT');const months=monthsBetween(b.from,b.to),capacity=b.hoursPerFte??160;finite(capacity,{min:1,max:400});
 const people=new Map();for(const y of (await asOfRows(k,r,c,'headcount',asOf,'workforce-planning')).sort((a,b_)=>a.data.values.month.localeCompare(b_.data.values.month)))people.set(y.data.values.person,y);
 const within=(x,m)=>x.from<=m&&m<=x.to,span=x=>{month(x.from);month(x.to);if(x.from>x.to)fail('INVALID_ARGUMENT');return x;};
 const initiatives=new Set((await asOfRows(k,r,c,'initiative',asOf,'workforce-planning')).map(y=>y.data.values.initiative));
 const demands=list(b.demands,50).map(d=>{exact(d,['initiative','skill','hours','from','to']);if(!initiatives.has(d.initiative))fail('INVALID_REFERENCE',{initiative:d.initiative});finite(d.hours,{min:0,max:1e5});return span(d);});
 const assignments=list(b.assignments??[],200).map(a=>{exact(a,['person','initiative','skill','hours','from','to']);if(!c.fields.includes('RESTRICTED'))fail('PERMISSION_DENIED',{reason:'assigning named people needs personal-data access'});
  if(!people.has(a.person))fail('INVALID_REFERENCE',{reason:'unknown person'});if(!initiatives.has(a.initiative))fail('INVALID_REFERENCE',{initiative:a.initiative});finite(a.hours,{min:0,max:1000});return span(a);});
 const hiring=list(b.hiring??[],20).map(h=>{exact(h,['skill','count','startMonth','leadTimeMonths','costPerMonth']);month(h.startMonth);finite(h.count,{min:1,max:100});finite(h.leadTimeMonths,{min:0,max:24});finite(h.costPerMonth,{min:0});return {...h,available:addMonths(h.startMonth,h.leadTimeMonths)};});
 const outsourcing=list(b.outsourcing??[],20).map(o=>{exact(o,['skill','initiative','hours','from','to','costPerHour']);finite(o.hours,{min:0});finite(o.costPerHour,{min:0});return span(o);});
 const equipment=list(b.equipment??[],20).map(e=>{exact(e,['equipment','capacityHours','demands']);finite(e.capacityHours,{min:0});return {...e,demands:list(e.demands,20).map(d=>{exact(d,['initiative','hours','from','to']);finite(d.hours,{min:0});return span(d);})};});
 const findings=[],personal=[];
 // Same person, same initiative, overlapping periods: the hours would be counted twice.
 for(let i=0;i<assignments.length;i++)for(let j=i+1;j<assignments.length;j++){const a=assignments[i],z=assignments[j];if(a.person===z.person&&a.initiative===z.initiative&&a.from<=z.to&&z.from<=a.to)personal.push({kind:'PERIOD_OVERLAP',person:a.person,initiative:a.initiative,from:a.from>z.from?a.from:z.from,to:a.to<z.to?a.to:z.to});}
 const util=[];
 for(const [person,y] of people){const cap=y.data.values.fte*capacity;for(const m of months){const hours=assignments.filter(a=>a.person===person&&within(a,m)).reduce((s,a)=>s+a.hours,0);if(!hours&&!assignments.some(a=>a.person===person))continue;
  util.push({person,business:y.data.values.business,skill:y.data.values.skill,month:m,hours,capacity:cap,utilization:r6(hours/cap)});if(hours>cap)personal.push({kind:'DOUBLE_ALLOCATION',person,month:m,hours,capacity:cap,excess:hours-cap});}}
 for(const a of assignments){const skill=people.get(a.person).data.values.skill;if(skill!==a.skill)personal.push({kind:'UNAVAILABLE_SKILL',person:a.person,initiative:a.initiative,required:a.skill,has:skill});}
 // Supply per initiative, skill and month: qualified assignments, outsourcing and hires that have arrived.
 for(const d of demands)for(const m of months.filter(m=>within(d,m))){
  // Overlapping assignments of one person to one initiative count once (the largest), never twice.
  const byPerson=new Map();for(const a of assignments.filter(a=>a.initiative===d.initiative&&a.skill===d.skill&&within(a,m)&&people.get(a.person).data.values.skill===d.skill))byPerson.set(a.person,Math.max(byPerson.get(a.person)??0,a.hours));
  const internal=[...byPerson.values()].reduce((s,h)=>s+h,0);
  const external=outsourcing.filter(o=>o.initiative===d.initiative&&o.skill===d.skill&&within(o,m)).reduce((s,o)=>s+o.hours,0);
  const hired=hiring.filter(h=>h.skill===d.skill&&h.available<=m).reduce((s,h)=>s+h.count*capacity,0);
  const supply=internal+external+hired;if(supply<d.hours)findings.push({kind:'SHORTAGE',initiative:d.initiative,skill:d.skill,month:m,demand:d.hours,supply,shortage:d.hours-supply});
  if(!supply&&![...people.values()].some(y=>y.data.values.skill===d.skill)&&!hiring.some(h=>h.skill===d.skill&&h.available<=m))findings.push({kind:'UNAVAILABLE_SKILL',initiative:d.initiative,skill:d.skill,month:m});
 }
 for(const h of hiring){const first=demands.filter(d=>d.skill===h.skill).map(d=>d.from).sort()[0];if(first&&h.available>first)findings.push({kind:'HIRING_TOO_LATE',skill:h.skill,requested:h.startMonth,available:h.available,neededFrom:first});}
 for(const e of equipment)for(const m of months){const load_=e.demands.filter(d=>within(d,m)).reduce((s,d)=>s+d.hours,0);if(load_>e.capacityHours)findings.push({kind:'CAPACITY_EXCEEDED',equipment:e.equipment,month:m,demand:load_,capacity:e.capacityHours});}
 const spend=outsourcing.reduce((s,o)=>s+o.hours*o.costPerHour*monthsBetween(o.from,o.to).length,0)+hiring.reduce((s,h)=>s+h.count*h.costPerMonth*Math.max(0,months.filter(m=>m>=h.available).length),0);
 if(b.spendLimit!==undefined){finite(b.spendLimit,{min:0});if(spend>b.spendLimit)findings.push({kind:'SPEND_LIMIT_EXCEEDED',spend,limit:b.spendLimit});}
 // Aggregates of personal data are shown only for groups of at least three people.
 const groups=new Map();for(const u of util){const key=`${u.business}:${u.month}`;const g=groups.get(key)??groups.set(key,{business:u.business,month:u.month,people:new Set(),hours:0,capacity:0}).get(key);g.people.add(u.person);g.hours+=u.hours;g.capacity+=u.capacity;}
 const aggregate=[...groups.values()].map(g=>({business:g.business,month:g.month,people:g.people.size,utilization:r6(g.hours/g.capacity)}));
 const counts=personal.reduce((m,f)=>{const key=`${f.kind}:${people.get(f.person).data.values.business}`;m[key]=(m[key]??0)+1;return m;},{});
 return {months,findings,personal,util,aggregate,personalCounts:Object.entries(counts).map(([key,n])=>{const [kind,business]=key.split(':');return {kind,business,count:n};}),spend,
  hrScopes:[...new Set([...people.values()].map(y=>JSON.stringify(y.scope)))].map(s=>JSON.parse(s))};
}
function resourceView(c,x){
 const d=x.data,individual=c.fields.includes('RESTRICTED'),businessSize=b=>d.private.util.filter(u=>u.business===b).reduce((s,u)=>s.add(u.person),new Set()).size;
 return {months:d.months,findings:d.findings,spend:d.spend,
  utilization:d.aggregate.map(g=>g.people>=3||individual?g:{business:g.business,month:g.month,people:null,utilization:null,suppressed:true}),
  personalFindings:individual?d.private.personal:d.personalCounts.map(f=>businessSize(f.business)>=3?f:{kind:f.kind,business:f.business,count:null,suppressed:true}),
  people:individual?d.private.util:null};
}

export async function run(k,u,r,c,op,b,actionId){
 if(op==='budgetCreate'){
  exact(b,['id','scope','fiscalYear','owner','rules','assumptions','drivers','intercompany','sharedCosts'],['id','scope','fiscalYear','owner','rules','assumptions','drivers']);id(b.id);ownScope(c,b.scope);
  if(!Number.isSafeInteger(b.fiscalYear)||b.fiscalYear<2000||b.fiscalYear>2100)fail('INVALID_ARGUMENT');validateRules(b.rules);if(!await u.principal(id(b.owner)))fail('INVALID_ARGUMENT',{reason:'owner'});
  const version=await budgetVersion(k,r,c,b,1);
  const data={fiscalYear:b.fiscalYear,owner:b.owner,rules:b.rules,versions:[version],confirmed:null,constraints:ownConstraints(b.scope,'budget')};
  return view(k,r,c,await insert(k,r,c,{id:b.id,kind:'budget',scope:b.scope,state:'DRAFT',data},actionId,{event:'BUDGET_VERSION_CREATED',version:1,digest:version.digest}));
 }
 if(op==='budgetRevise'){
  exact(b,['id','revision','drivers','assumptions','intercompany','sharedCosts','reason'],['id','revision','drivers','assumptions','reason']);text(b.reason,300);
  const x=await load(k,r,c,b.id,{kind:'budget',lock:true});expectRevision(x,b.revision);if(x.state!=='DRAFT')fail('INVALID_STATE',{reason:'a confirmed budget changes only through an approved change proposal'});
  const version=await budgetVersion(k,r,c,b,x.data.versions.length+1);x.data.versions.push(version);
  return view(k,r,c,await save(k,r,c,x,actionId,{event:'BUDGET_VERSION_CREATED',version:version.version,digest:version.digest,reason:b.reason}));
 }
 if(op==='budgetConfirm'){
  exact(b,['id','revision']);const x=await load(k,r,c,b.id,{kind:'budget',lock:true});expectRevision(x,b.revision);if(x.state!=='DRAFT')fail('INVALID_STATE');
  if(same(x.data.versions.at(-1).by,c)||x.data.owner===c.subject)fail('PERMISSION_DENIED',{reason:'the author or owner cannot confirm'});
  const v=x.data.versions.at(-1);x.state='CONFIRMED';x.data.confirmed={version:v.version,digest:v.digest,by:who(c),at:now(k)};
  return view(k,r,c,await save(k,r,c,x,actionId,{event:'BUDGET_CONFIRMED',version:v.version,digest:v.digest}));
 }
 if(op==='budgetConsolidate')return consolidate(k,r,c,b);
 if(op==='periodClose'){
  exact(b,['scope','period']);ownScope(c,b.scope);month(b.period);if(Date.parse(monthStart(nextMonth(b.period)))>k.clock())fail('INVALID_STATE',{reason:'the period has not ended'});
  const data={period:b.period,closedAt:now(k),closedBy:who(c),constraints:ownConstraints(b.scope,'budget')};
  return view(k,r,c,await insert(k,r,c,{id:closeKey(b.scope,b.period),kind:'period',scope:b.scope,state:'CLOSED',data},actionId,{event:'PERIOD_CLOSED',period:b.period}));
 }
 if(op==='varianceAnalyze'){
  exact(b,['id','scope','budget','period','basis','allocation','reason'],['id','scope','budget','period','basis']);id(b.id);ownScope(c,b.scope);if(!['close','latest'].includes(b.basis))fail('INVALID_ARGUMENT');
  const existing=await findObject(r,c,b.id,{lock:true});
  const report=await variance(k,r,c,b);
  if(!existing){
   const data={budget:b.budget,period:b.period,reports:[{...report,version:1,at:now(k),by:who(c),reason:b.reason??null}],constraints:mergeConstraints(ownConstraints(b.scope,'budget'),report.constraints)};
   return view(k,r,c,await insert(k,r,c,{id:b.id,kind:'variance',scope:b.scope,state:'CURRENT',data},actionId,{event:'VARIANCE_ANALYZED',basis:b.basis,version:1}));
  }
  // A recalculation adds a version with its reason; earlier reports stay as they were.
  const x=await load(k,r,c,b.id,{kind:'variance',lock:true});if(x.data.budget!==b.budget||x.data.period!==b.period)fail('CONFLICT');if(typeof b.reason!=='string'||!b.reason.trim())fail('INVALID_ARGUMENT',{reason:'a recalculation needs a reason'});
  const closed=report.closedAt!==null;x.data.reports.push({...report,version:x.data.reports.length+1,at:now(k),by:who(c),reason:b.reason,closedPeriodRecalculation:closed&&b.basis==='latest'});
  x.data.constraints=mergeConstraints(x.data.constraints,report.constraints);
  return view(k,r,c,await save(k,r,c,x,actionId,{event:'VARIANCE_RECALCULATED',basis:b.basis,version:x.data.reports.length,reason:b.reason}));
 }
 if(op==='resourcePlan'){
  exact(b,['id','scope','asOf','from','to','hoursPerFte','demands','assignments','hiring','outsourcing','equipment','spendLimit'],['id','scope','asOf','from','to','demands']);id(b.id);ownScope(c,b.scope);
  const result=await resources(k,r,c,b);const {personal,util,hrScopes,...shared}=result;
  // Person-level details are kept apart and shown only to readers with personal-data access.
  const data={...shared,private:{personal,util},request:{from:b.from,to:b.to,asOf:b.asOf},constraints:mergeConstraints(ownConstraints(b.scope,'workforce-planning'),...hrScopes.map(s=>({classification:'CONFIDENTIAL',scopes:[s],purposes:null,columns:[],units:[],personal:false})))};
  return view(k,r,c,await insert(k,r,c,{id:b.id,kind:'resource',scope:b.scope,state:'CURRENT',data},actionId,{event:'RESOURCE_PLAN_CHECKED',findings:result.findings.length,personalFindings:personal.length}));
 }
 fail('UNSUPPORTED_CAPABILITY');
}
export async function view(k,r,c,x){
 const d=x.data;
 if(x.kind==='budget'){const v=d.versions.at(-1);return {...summary(x),fiscalYear:d.fiscalYear,owner:d.owner,rules:d.rules,versions:d.versions,current:v,confirmed:d.confirmed,
  facts:{'年度':`FY${d.fiscalYear}`,'責任者':d.owner,'版':`${v.version}（${d.versions.length}版）`,'確定':d.confirmed?`版${d.confirmed.version} ${d.confirmed.by.actor}`:'未確定','売上':v.totals.revenue.toLocaleString('ja-JP'),'貢献利益':v.totals.contribution.toLocaleString('ja-JP'),
   '前提':v.assumptions.map(a=>a.text).join(' / '),'共通ルール':`${d.rules.currency} 期首${d.rules.fiscalYearStartMonth}月 配賦:${d.rules.allocation.pool}/${d.rules.allocation.basis}`}};}
 if(x.kind==='period')return {...summary(x),period:d.period,closedAt:d.closedAt,facts:{'対象月':d.period,'締め時刻':d.closedAt}};
 if(x.kind==='variance'){const rep=d.reports.at(-1);return {...summary(x),budget:d.budget,period:d.period,reports:d.reports,latest:rep,
  facts:{'予算':`${rep.budget.id} 版${rep.budget.version}`,'対象月':rep.period,'基準':rep.basis==='close'?`締め時点（${rep.closedAt}）`:`最新（${rep.asOf}）`,'差異合計':String(rep.effects.total),'残差':String(rep.effects.residual),
   '欠損':rep.quality.missing.map(m=>m.product).join(', ')||'なし','遅延実績':String(rep.quality.late.length),'修正仕訳':String(rep.quality.adjustments.length),'着地見込':String(rep.landing.landing),'版':String(d.reports.length)}};}
 if(x.kind==='resource'){const v=resourceView(c,x);return {...summary(x),...v,facts:{'期間':`${d.months[0]}〜${d.months.at(-1)}`,'検出':d.findings.map(f=>f.kind).join(', ')||'なし','支出':String(d.spend)}};}
 fail('UNSUPPORTED_CAPABILITY');
}
