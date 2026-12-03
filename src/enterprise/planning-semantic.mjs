// ENT-2411 semantic data contract for business planning.
//
// Typed entities (business, product, deal, contract, revenue, cost, headcount,
// equipment, initiative, KPI) are declared as immutable definition versions with
// grain, roles, units, currencies, aggregation rules, classification and
// personal-data flags. Records are bitemporal: the business period (valid time)
// and the time the value became available (recorded time, never later than
// ingestion). Queries join only through declared reference fields and aggregate
// only with the declared rule; an "as of T" query sees only versions recorded at
// or before T. Every result carries the constraints of the rows and columns it
// used (see planning-store.mjs).
import {exact,fail,digest} from '../contracts.mjs';
import {id,classifications} from './contracts.mjs';
import {LEVELS,now,text,time,finite,list,month,monthStart,nextMonth,addMonths,monthsBetween,visibleLabel,maxLabel,hasScope,ownScope,
 emptyConstraints,mergeConstraints,unitAllowed,load,insert,save,events,summary,who} from './planning-store.mjs';

export const ENTITY_TYPES=['business','product','deal','contract','revenue','cost','headcount','equipment','initiative','kpi'];
const ROLES=['key','ref','period','measure','attribute'];
const AGGREGATIONS=['sum','mean','min','max','none'];
const UNITS=['currency','count','hours','fte','ratio','months'];
const KINDS=['dataset','aggregate','feature-set','training-set'];
const FAR='2100-01-01T00:00:00.000Z';

// --- definitions -----------------------------------------------------------
function validateDefinition(b,known){
 exact(b,['type','version','description','grain','fields','minGroupSize','fiscalYearStartMonth'],['type','version','description','grain','fields']);
 if(b.fiscalYearStartMonth!==undefined&&(!Number.isSafeInteger(b.fiscalYearStartMonth)||b.fiscalYearStartMonth<1||b.fiscalYearStartMonth>12))fail('INVALID_ARGUMENT');
 if(!ENTITY_TYPES.includes(b.type))fail('INVALID_ARGUMENT',{reason:'type is not part of the planning ontology'});text(b.description,500);
 if(!Number.isSafeInteger(b.version)||b.version<1)fail('INVALID_ARGUMENT');
 const names=Object.keys(b.fields??{});if(!b.fields||typeof b.fields!=='object'||Array.isArray(b.fields)||!names.length||names.length>30)fail('INVALID_ARGUMENT');
 for(const [name,f] of Object.entries(b.fields)){
  id(name);exact(f,['role','ref','unit','currency','aggregation','classification','personal','meaning'],['role','classification']);
  if(!ROLES.includes(f.role)||!classifications.includes(f.classification))fail('INVALID_ARGUMENT');
  if(f.ref!==undefined){if(!['key','ref'].includes(f.role)||!ENTITY_TYPES.includes(f.ref))fail('INVALID_ARGUMENT');if(f.ref!==b.type&&!known.has(f.ref))fail('INVALID_ARGUMENT',{reason:'referenced type has no definition'});}
  if(f.role==='ref'&&!f.ref)fail('INVALID_ARGUMENT');
  if(f.role==='measure'){if(!UNITS.includes(f.unit)||!AGGREGATIONS.includes(f.aggregation))fail('INVALID_ARGUMENT');if(f.unit==='currency'!==(typeof f.currency==='string'&&/^[A-Z]{3}$/.test(f.currency)))fail('INVALID_ARGUMENT');}
  else if(f.unit!==undefined||f.currency!==undefined||f.aggregation!==undefined)fail('INVALID_ARGUMENT');
  if(f.personal!==undefined&&(typeof f.personal!=='boolean'||f.personal&&f.classification!=='RESTRICTED'))fail('INVALID_ARGUMENT',{reason:'personal data must be RESTRICTED'});
  if(f.meaning!==undefined)text(f.meaning,300);
 }
 if(names.filter(n=>b.fields[n].role==='period').length>1)fail('INVALID_ARGUMENT');
 list(b.grain,8);if(!b.grain.length||new Set(b.grain).size!==b.grain.length||b.grain.some(g=>!['key','ref','period'].includes(b.fields[g]?.role)))fail('INVALID_ARGUMENT');
 if(b.minGroupSize!==undefined&&(!Number.isSafeInteger(b.minGroupSize)||b.minGroupSize<2||b.minGroupSize>50))fail('INVALID_ARGUMENT');
}
// The meaning of a measure: two definition versions may only be combined when it is unchanged.
const meaning=f=>digest({unit:f.unit,currency:f.currency??null,aggregation:f.aggregation,meaning:f.meaning??null,personal:!!f.personal});
export async function definitions(r,c,type){
 const rows=await r.query('SELECT * FROM enterprise_planning_definitions WHERE tenant=$1 AND type=$2 ORDER BY version',[c.tenant,type]);
 return rows.map(x=>({...x.data,recordedAt:x.recorded_at.toISOString()}));
}
const periodField=d=>Object.keys(d.fields).find(n=>d.fields[n].role==='period');
const personalKey=d=>d.grain.find(g=>d.fields[g].personal);
// Fiscal year and period of a month under the definition's fiscal calendar (April start by default).
export function fiscal(d,m){const start=d.fiscalYearStartMonth??4,[y,mo]=m.split('-').map(Number);const year=mo>=start?y:y-1;return {year,period:(mo-start+12)%12+1};}

// --- records ---------------------------------------------------------------
function rowId(d,values){const id_=`${d.type}:${d.grain.map(g=>values[g]).join(':')}`;try{id(id_);}catch{fail('INVALID_ARGUMENT',{reason:'record key too long or malformed'});}return id_;}
async function latestVersion(r,c,key){return r.one('SELECT * FROM enterprise_planning_records WHERE tenant=$1 AND id=$2 ORDER BY version DESC LIMIT 1',[c.tenant,key]);}
async function visibleRecord(k,r,c,key,asOf){
 const x=await r.one('SELECT * FROM enterprise_planning_records WHERE tenant=$1 AND id=$2 AND recorded_at<=$3 ORDER BY version DESC LIMIT 1',[c.tenant,key,asOf]);
 if(!x||!hasScope(c,x.scope)||!visibleLabel(c,x.scope.classification))return null;return x;
}
async function importRows(k,u,r,c,b,actionId){
 exact(b,['type','version','scope','rows']);const defs=await definitions(r,c,b.type);const d=defs.find(x=>x.version===b.version);if(!d)fail('NOT_FOUND');
 ownScope(c,b.scope);list(b.rows,1000);if(!b.rows.length)fail('INVALID_ARGUMENT');
 const ingested=now(k),seen=new Set(),prepared=[];const period=periodField(d);
 const measures=Object.keys(d.fields).filter(n=>d.fields[n].role==='measure'),refs=Object.entries(d.fields).filter(([,f])=>f.ref&&f.ref!==d.type);
 // Validate every row before touching the database.
 for(const row of b.rows){
  exact(row,['values','units','recordedAt','validFrom','validTo','purposes','lineage','infoUnit','correction'],['values','recordedAt','purposes','lineage']);
  exact(row.values,Object.keys(d.fields));
  for(const [name,f] of Object.entries(d.fields)){
   const v=row.values[name];
   if(f.role==='measure')finite(v,{min:-1e15,max:1e15});else if(f.role==='period')month(v);else if(['key','ref'].includes(f.role))id(v);else if(!(typeof v==='string'&&v.length<=200||typeof v==='number'&&Number.isFinite(v)||typeof v==='boolean'))fail('INVALID_ARGUMENT');
  }
  // Units are stated by the source for every measure and must match the definition.
  exact(row.units??{},measures);
  for(const m of measures){const f=d.fields[m],stated=row.units[m];if(stated!==(f.unit==='currency'?f.currency:f.unit))fail('UNIT_MISMATCH',{field:m,expected:f.unit==='currency'?f.currency:f.unit,stated});}
  const recordedAt=time(row.recordedAt);if(Date.parse(recordedAt)>k.clock())fail('FUTURE_INFORMATION',{reason:'a value cannot be recorded as available after ingestion'});
  if(period&&(row.validFrom!==undefined||row.validTo!==undefined))fail('INVALID_ARGUMENT');
  const validFrom=period?monthStart(row.values[period]):time(row.validFrom??fail('INVALID_ARGUMENT')),validTo=period?monthStart(nextMonth(row.values[period])):time(row.validTo??FAR);
  list(row.purposes,10);if(!row.purposes.length)fail('INVALID_ARGUMENT');row.purposes.forEach(id);
  exact(row.lineage,['source','sourceVersion','transform'],['source','sourceVersion']);text(row.lineage.source,300);text(row.lineage.sourceVersion,120);if(row.lineage.transform!==undefined)text(row.lineage.transform,200);
  // Actuals are taken from the ledger, never from a plan or budget.
  if(['revenue','cost'].includes(d.type)&&row.values.series==='actual'&&/^(plan|budget|forecast|simulation):/i.test(row.lineage.source))fail('ACTUAL_FROM_PLAN');
  if(row.infoUnit!==undefined){exact(row.infoUnit,['unit','item']);id(row.infoUnit.unit);id(row.infoUnit.item);}
  if(row.correction!==undefined){exact(row.correction,['reason']);text(row.correction.reason,300);}
  const key=rowId(d,row.values);if(seen.has(key))fail('DOUBLE_COUNT',{id:key});seen.add(key);
  prepared.push({row,key,recordedAt,validFrom,validTo});
 }
 for(const {row} of prepared)if(row.infoUnit&&!await unitAllowed(k,r,c,{...row.infoUnit,purpose:row.purposes[0]}))fail('NOT_FOUND');
 // References must resolve through the declared key of the referenced type.
 const refIds=[...new Set(prepared.flatMap(({row})=>refs.map(([name,f])=>`${f.ref}:${row.values[name]}`)))];
 const targets=new Map((await r.query('SELECT DISTINCT ON (id) id,scope FROM enterprise_planning_records WHERE tenant=$1 AND id=ANY($2) AND recorded_at<=$3 ORDER BY id,version DESC',[c.tenant,refIds,ingested])).filter(x=>hasScope(c,x.scope)&&visibleLabel(c,x.scope.classification)).map(x=>[x.id,x]));
 for(const {row} of prepared)for(const [name,f] of refs)if(!targets.has(`${f.ref}:${row.values[name]}`))fail('INVALID_REFERENCE',{field:name});
 const previous=new Map((await r.query('SELECT * FROM enterprise_planning_records WHERE tenant=$1 AND (id,version) IN (SELECT id,max(version) FROM enterprise_planning_records WHERE tenant=$1 AND id=ANY($2) GROUP BY id) FOR UPDATE',[c.tenant,[...seen]])).map(x=>[x.id,x]));
 const out=[];
 for(const x of prepared){
  const prev=previous.get(x.key);x.version=1;
  if(prev){
   // A second import of the same grain is double counting unless it is an explicit correction.
   if(x.row.correction===undefined)fail('DOUBLE_COUNT',{id:x.key});
   if(!hasScope(c,prev.scope))fail('NOT_FOUND');if(Date.parse(x.recordedAt)<prev.recorded_at.getTime())fail('INVALID_ARGUMENT',{reason:'a correction cannot be available before the version it corrects'});
   x.version=prev.version+1;
  }else if(x.row.correction!==undefined)fail('NOT_FOUND');
  out.push({id:x.key,version:x.version});
 }
 const superseded=prepared.filter(x=>x.version>1);
 if(superseded.length)await r.query('UPDATE enterprise_planning_records t SET superseded_at=s.at FROM jsonb_to_recordset($3::jsonb) AS s(id text,at timestamptz) WHERE t.tenant=$1 AND t.id=s.id AND t.superseded_at IS NULL AND t.type=$2',[c.tenant,d.type,JSON.stringify(superseded.map(x=>({id:x.key,at:x.recordedAt})))]);
 const rows=prepared.map(x=>({id:x.key,version:x.version,valid_from:x.validFrom,valid_to:x.validTo,recorded_at:x.recordedAt,
  data:{values:x.row.values,purposes:x.row.purposes,lineage:x.row.lineage,infoUnit:x.row.infoUnit??null,correction:x.row.correction??null,author:who(c)}}));
 await r.query(`INSERT INTO enterprise_planning_records SELECT $1,s.id,s.version,$2,$3,$4::jsonb,s.valid_from,s.valid_to,s.recorded_at,$5,NULL,s.data,$6
  FROM jsonb_to_recordset($7::jsonb) AS s(id text,version integer,valid_from timestamptz,valid_to timestamptz,recorded_at timestamptz,data jsonb)`,[c.tenant,d.type,d.version,JSON.stringify(b.scope),ingested,actionId,JSON.stringify(rows)]);
 k.journal.append({operationKind:'planning-records',tenant:c.tenant,type:d.type,count:out.length,digest:digest(out),actionId});
 return {type:d.type,definitionVersion:d.version,records:out};
}

// --- point-in-time query ---------------------------------------------------
// Latest version of every record of a type known at asOf, then row-level checks.
export async function asOfRows(k,r,c,type,asOf,purpose){
 const rows=await r.query('SELECT DISTINCT ON (id) * FROM enterprise_planning_records WHERE tenant=$1 AND type=$2 AND recorded_at<=$3 ORDER BY id,version DESC',[c.tenant,type,asOf]);
 const out=[];
 for(const x of rows){
  if(!hasScope(c,x.scope)||!visibleLabel(c,x.scope.classification)||!x.data.purposes.includes(purpose))continue;
  if(x.data.infoUnit&&!await unitAllowed(k,r,c,{...x.data.infoUnit,purpose}))continue;
  out.push(x);
 }
 return out;
}
function rowConstraints(d,x,columns,purpose){
 return {classification:maxLabel([x.scope.classification,...columns.map(n=>d.fields[n].classification)]),scopes:[x.scope],purposes:x.data.purposes,
  columns:columns.map(n=>`${d.type}.${n}`),units:x.data.infoUnit?[{...x.data.infoUnit,purpose}]:[],personal:columns.some(n=>d.fields[n].personal)};
}
export async function query(k,r,c,b){
 exact(b,['type','asOf','purpose','fields','where','join','aggregate','periodFrom','periodTo','definitionVersion'],['type','asOf','purpose']);
 if(!ENTITY_TYPES.includes(b.type))fail('INVALID_ARGUMENT');id(b.purpose);const asOf=time(b.asOf);if(Date.parse(asOf)>k.clock())fail('FUTURE_INFORMATION');
 const defs=await definitions(r,c,b.type);if(!defs.length)fail('NOT_FOUND');
 const d=b.definitionVersion===undefined?defs.at(-1):defs.find(x=>x.version===b.definitionVersion)??fail('NOT_FOUND');
 const period=periodField(d);
 const columns=b.fields===undefined?Object.keys(d.fields).filter(n=>visibleLabel(c,d.fields[n].classification)):list(b.fields,30);
 for(const n of columns)if(!d.fields[n])fail('INVALID_ARGUMENT');
 // Column constraint: a field the caller may not see cannot be selected, filtered or aggregated.
 const used=new Set(columns);
 if(b.where!==undefined){exact(b.where,Object.keys(d.fields),[]);for(const n of Object.keys(b.where))used.add(n);}
 if(b.aggregate!==undefined){exact(b.aggregate,['measure','by']);if(d.fields[b.aggregate.measure]?.role!=='measure')fail('INVALID_AGGREGATION');list(b.aggregate.by,6).forEach(n=>{if(!d.fields[n]||d.fields[n].role==='measure')fail('INVALID_AGGREGATION');});}
 const aggregatePersonal=b.aggregate&&(d.fields[b.aggregate.measure].personal||b.aggregate.by.some(n=>d.fields[n].personal));
 for(const n of used)if(!visibleLabel(c,d.fields[n].classification))fail('PERMISSION_DENIED',{reason:'COLUMN',field:n});
 if(b.aggregate&&b.aggregate.by.some(n=>d.fields[n].personal)&&!c.fields.includes('RESTRICTED'))fail('PERMISSION_DENIED',{reason:'COLUMN'});
 if(b.aggregate&&!aggregatePersonal&&!visibleLabel(c,d.fields[b.aggregate.measure].classification))fail('PERMISSION_DENIED',{reason:'COLUMN'});
 if(b.periodFrom!==undefined)month(b.periodFrom);if(b.periodTo!==undefined)month(b.periodTo);if((b.periodFrom||b.periodTo)&&!period)fail('INVALID_ARGUMENT');
 let rows=await asOfRows(k,r,c,b.type,asOf,b.purpose);
 if(b.definitionVersion!==undefined)rows=rows.filter(x=>x.definition_version===b.definitionVersion);
 rows=rows.filter(x=>(!b.periodFrom||x.data.values[period]>=b.periodFrom)&&(!b.periodTo||x.data.values[period]<=b.periodTo)&&Object.entries(b.where??{}).every(([n,v])=>x.data.values[n]===v));
 // Rows recorded under another definition version may be combined only when every used measure means the same.
 const versions=[...new Set(rows.map(x=>x.definition_version))];
 for(const v of versions){const other=defs.find(x=>x.version===v);for(const n of [...used,...(b.aggregate?[b.aggregate.measure,...b.aggregate.by]:[])]){const a=d.fields[n],o=other.fields[n];if(!o||o.role!==a.role||a.role==='measure'&&meaning(a)!==meaning(o)||a.ref!==o.ref)fail('DEFINITION_MISMATCH',{field:n,versions:[d.version,v]});}}
 const lineage=rows.map(x=>({id:x.id,version:x.version,recordedAt:x.recorded_at.toISOString(),definitionVersion:x.definition_version}));
 let constraints=mergeConstraints(...rows.map(x=>rowConstraints(d,x,[...used],b.purpose)));
 // Joins follow declared reference fields only; text or vector similarity is not a join.
 const joined={};
 for(const j of list(b.join??[],4)){
  if(!j||typeof j!=='object'||Object.keys(j).some(n=>!['field','attributes'].includes(n)))fail('INVALID_JOIN',{reason:'joins name a declared reference field; matching by text or similarity is not supported'});
  exact(j,['field','attributes']);const f=d.fields[j.field];if(!f?.ref||f.ref===d.type)fail('INVALID_JOIN',{reason:'only declared reference fields can be joined'});
  const target=(await definitions(r,c,f.ref)).at(-1);if(!target)fail('INVALID_JOIN');list(j.attributes,10);
  for(const a of j.attributes){if(!target.fields[a])fail('INVALID_JOIN');if(!visibleLabel(c,target.fields[a].classification))fail('PERMISSION_DENIED',{reason:'COLUMN',field:`${f.ref}.${a}`});}
  const targets=new Map((await asOfRows(k,r,c,f.ref,asOf,b.purpose)).map(x=>[x.id,x]));joined[j.field]={type:f.ref,attributes:j.attributes,targets};
  for(const x of rows){const t=targets.get(`${f.ref}:${x.data.values[j.field]}`);if(t)constraints=mergeConstraints(constraints,rowConstraints(target,t,j.attributes,b.purpose));}
 }
 const shape=x=>{
  const out={id:x.id,version:x.version,definitionVersion:x.definition_version,recordedAt:x.recorded_at.toISOString(),validFrom:x.valid_from.toISOString(),validTo:x.valid_to.toISOString(),
   ...(period?{fiscal:fiscal(d,x.data.values[period])}:{}),values:Object.fromEntries(columns.map(n=>[n,x.data.values[n]])),lineage:x.data.lineage};
  for(const [field,j] of Object.entries(joined)){const t=j.targets.get(`${j.type}:${x.data.values[field]}`);out.joined??={};out.joined[field]=t?Object.fromEntries(j.attributes.map(a=>[a,t.data.values[a]])):null;if(!t)out.unresolved=true;}
  return out;
 };
 const result={type:d.type,definitionVersion:d.version,definitionVersions:versions,asOf,purpose:b.purpose,count:rows.length,lineage,constraints};
 if(!b.aggregate)return {...result,rows:rows.map(shape),unresolved:rows.map(shape).filter(x=>x.unresolved).length};
 return {...result,...aggregate(c,d,rows,b.aggregate,constraints)};
}
// Aggregates use the declared rule. Groups built from personal data need at least
// minGroupSize distinct people for callers who may not see the individual values;
// a second group is suppressed when only one would be, so totals cannot reveal it.
function aggregate(c,d,rows,{measure,by},constraints){
 const f=d.fields[measure];if(f.aggregation==='none')fail('INVALID_AGGREGATION',{reason:'non-additive measure'});
 const groups=new Map();
 for(const x of rows){const key=JSON.stringify(by.map(n=>x.data.values[n]));if(!groups.has(key))groups.set(key,{key:Object.fromEntries(by.map(n=>[n,x.data.values[n]])),values:[],people:new Set(),records:[]});const g=groups.get(key);g.values.push(x.data.values[measure]);g.records.push(x.id);const p=personalKey(d);if(p)g.people.add(x.data.values[p]);}
 const reduce=v=>f.aggregation==='sum'?v.reduce((a,b)=>a+b,0):f.aggregation==='mean'?v.reduce((a,b)=>a+b,0)/v.length:f.aggregation==='min'?Math.min(...v):Math.max(...v);
 const personal=!!personalKey(d)||!!f.personal,k=d.minGroupSize??3,individual=c.fields.includes('RESTRICTED');
 const out=[...groups.values()].map(g=>({...g.key,value:reduce(g.values),n:g.values.length,people:personal?g.people.size:null,records:g.records,suppressed:false}));
 if(personal&&!individual){
  for(const g of out)if(g.people<k)g.suppressed=true;
  if(out.filter(g=>g.suppressed).length===1&&out.length>1){const next=out.filter(g=>!g.suppressed).sort((a,b)=>a.people-b.people)[0];next.suppressed=true;}
  for(const g of out)if(g.suppressed){g.value=null;g.people=null;g.n=null;g.records=[];}
 }
 // k-anonymous aggregates of personal data are no longer individual values; small
 // groups shown to an individual-level reader still are.
 const aggregated=personal&&!individual?{...constraints,personal:false,classification:maxLabel(['CONFIDENTIAL',...constraints.scopes.map(s=>s.classification)])}
  :{...constraints,personal:constraints.personal||personal&&out.some(g=>g.people<k)};
 return {aggregate:{measure,rule:f.aggregation,unit:f.unit,currency:f.currency??null,by,minGroupSize:personal?k:null},groups:out,constraints:aggregated};
}

// --- point-in-time training sets (used by ENT-2413) --------------------------
// One row per entity and period. The prediction is made at the start of the period,
// so with availability 'point-in-time' a feature value is used only if it was
// recorded by then. 'latest' (as of the build time) is the naive join kept only so
// that the leakage checks of ENT-2413 can be shown to detect it.
async function trainingSet(k,r,c,b){
 exact(b,['asOf','purpose','entity','target','features','periodFrom','periodTo','availability']);
 id(b.purpose);const asOf=time(b.asOf);month(b.periodFrom);month(b.periodTo);if(!['point-in-time','latest'].includes(b.availability))fail('INVALID_ARGUMENT');
 exact(b.target,['type','measure']);list(b.entity,3);list(b.features,20);if(!b.features.length)fail('INVALID_ARGUMENT');
 const load_=async type=>{const defs=await definitions(r,c,type);if(!defs.length)fail('NOT_FOUND');return defs.at(-1);};
 const td=await load_(b.target.type),tp=periodField(td);if(!tp||td.fields[b.target.measure]?.role!=='measure')fail('INVALID_ARGUMENT');
 // Rows are joined on the declared grain only: entity keys plus the period.
 const grainMatches=d=>digest([...b.entity,periodField(d)].sort())===digest([...d.grain].sort());
 if(!grainMatches(td))fail('INVALID_JOIN',{reason:'entity and period must be the grain of the target type'});
 for(const n of [...b.entity,b.target.measure])if(!td.fields[n]||!visibleLabel(c,td.fields[n].classification))fail('PERMISSION_DENIED',{reason:'COLUMN'});
 // All versions known at asOf, so each cell can pick the version available at its own prediction time.
 const versions=async type=>(await r.query('SELECT * FROM enterprise_planning_records WHERE tenant=$1 AND type=$2 AND recorded_at<=$3 ORDER BY id,version',[c.tenant,type,asOf]));
 const allowed=async x=>hasScope(c,x.scope)&&visibleLabel(c,x.scope.classification)&&x.data.purposes.includes(b.purpose)&&(!x.data.infoUnit||await unitAllowed(k,r,c,{...x.data.infoUnit,purpose:b.purpose}));
 const index=async(type,d)=>{const m=new Map();for(const x of await versions(type)){if(!await allowed(x))continue;const key=JSON.stringify([...b.entity.map(n=>x.data.values[n]),x.data.values[periodField(d)]]);(m.get(key)??m.set(key,[]).get(key)).push(x);}return m;};
 const targets=await index(b.target.type,td);let constraints=emptyConstraints();const cols=new Map();
 for(const f of b.features){exact(f,['name','type','measure','lag']);id(f.name);if(!Number.isSafeInteger(f.lag)||f.lag<0||f.lag>36)fail('INVALID_ARGUMENT');
  const fd=await load_(f.type);if(fd.fields[f.measure]?.role!=='measure'||!periodField(fd))fail('INVALID_ARGUMENT');if(!visibleLabel(c,fd.fields[f.measure].classification))fail('PERMISSION_DENIED',{reason:'COLUMN'});
  if(fd.fields[f.measure].personal&&!c.fields.includes('RESTRICTED'))fail('PERMISSION_DENIED',{reason:'COLUMN'});
  if(!grainMatches(fd))fail('INVALID_JOIN',{reason:'feature type has a different grain'});
  cols.set(f.name,{...f,d:fd,index:f.type===b.target.type?targets:await index(f.type,fd)});}
 const rows=[];const entities=new Set();for(const key of targets.keys())entities.add(JSON.stringify(JSON.parse(key).slice(0,-1)));
 for(const e of [...entities].sort())for(const p of monthsBetween(b.periodFrom,b.periodTo)){
  const ent=JSON.parse(e),tv=targets.get(JSON.stringify([...ent,p]));if(!tv)continue;
  const predictionTime=monthStart(p),label=tv.at(-1);
  const row={entity:Object.fromEntries(b.entity.map((n,i)=>[n,ent[i]])),period:p,predictionTime,target:label.data.values[b.target.measure],targetRecord:{id:label.id,version:label.version},features:{},featureRecordedAt:{},featureRecords:{}};
  constraints=mergeConstraints(constraints,rowConstraints(td,label,[...b.entity,b.target.measure],b.purpose));
  for(const [name,f] of cols){
   const vs=f.index.get(JSON.stringify([...ent,addMonths(p,-f.lag)]))??[];
   const pick=b.availability==='point-in-time'?vs.filter(x=>x.recorded_at.getTime()<=Date.parse(predictionTime)).at(-1):vs.at(-1);
   row.features[name]=pick?pick.data.values[f.measure]:null;row.featureRecordedAt[name]=pick?pick.recorded_at.toISOString():null;row.featureRecords[name]=pick?{id:pick.id,version:pick.version}:null;
   if(pick)constraints=mergeConstraints(constraints,rowConstraints(f.d,pick,[f.measure],b.purpose));
  }
  rows.push(row);
 }
 const lineage=[...new Map(rows.flatMap(x=>[x.targetRecord,...Object.values(x.featureRecords).filter(Boolean)]).map(x=>[x.id+'@'+x.version,x])).values()];
 return {asOf,purpose:b.purpose,availability:b.availability,entity:b.entity,target:b.target,features:b.features,rows,lineage,constraints,
  definitions:Object.fromEntries([[td.type,td.version],...[...cols.values()].map(f=>[f.d.type,f.d.version])])};
}

// Record IDs embed their grain, so the ID of a personal record names the person.
// Readers who may not see that key get opaque per-response references instead.
export async function redactor(r,c){
 const rows=await r.query('SELECT DISTINCT ON (type) type,data FROM enterprise_planning_definitions WHERE tenant=$1 ORDER BY type,version DESC',[c.tenant]);
 const hidden=rows.filter(x=>{const pk=personalKey(x.data);return pk&&!visibleLabel(c,x.data.fields[pk].classification);}).map(x=>x.type+':');
 if(!hidden.length)return v=>v;
 const names=new Map();
 const walk=v=>typeof v==='string'?(hidden.some(p=>v.startsWith(p))?(names.get(v)??names.set(v,`${v.split(':')[0]}:#${names.size+1}`).get(v)):v)
  :Array.isArray(v)?v.map(walk):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).map(([n,x])=>[n,walk(x)])):v;
 return walk;
}

// --- derived artifacts -----------------------------------------------------
export async function artifactCurrent(r,c,x){
 // An artifact is stale when a record it used received a version recorded after the
 // artifact's as-of time. Older versions chosen on purpose by a point-in-time join
 // (the value known at each prediction time) do not make it stale.
 const ids=[...new Set(x.data.lineage.map(l=>l.id))];if(!ids.length)return {stale:false,changed:[]};
 const changed=(await r.query('SELECT DISTINCT id FROM enterprise_planning_records WHERE tenant=$1 AND id=ANY($2) AND recorded_at>$3 ORDER BY id',[c.tenant,ids,x.data.asOf])).map(l=>l.id);
 return {stale:changed.length>0,changed};
}
function artifactView(x,current){
 return {...summary(x),artifactKind:x.data.artifactKind,asOf:x.data.asOf,purpose:x.data.purpose,contentDigest:x.data.contentDigest,definitions:x.data.definitions,lineage:x.data.lineage,
  content:x.data.content,stale:current.stale,changedRecords:current.changed,createdAt:x.data.createdAt,author:x.data.author.actor};
}
export async function readArtifact(k,r,c,key,{purpose}={}){
 const x=await load(k,r,c,key,{kind:'artifact'});
 if(purpose!==undefined&&!x.data.constraints.purposes.includes(purpose))fail('PERMISSION_DENIED',{reason:'PURPOSE'});
 return {x,current:await artifactCurrent(r,c,x)};
}

export async function run(k,u,r,c,op,b,actionId){
 if(op==='planDefine'){
  const known=new Set((await r.query('SELECT DISTINCT type FROM enterprise_planning_definitions WHERE tenant=$1',[c.tenant])).map(x=>x.type));
  validateDefinition(b,known);const prev=(await definitions(r,c,b.type)).at(-1);
  if((prev?.version??0)+1!==b.version)fail('CONFLICT',{reason:'definition versions are sequential and immutable'});
  if(prev&&digest(prev.grain)!==digest(b.grain))fail('DEFINITION_MISMATCH',{reason:'the grain of a type cannot change'});
  const data={...b,minGroupSize:b.minGroupSize??3,author:who(c)};
  await r.query('INSERT INTO enterprise_planning_definitions VALUES($1,$2,$3,$4,$5,$6)',[c.tenant,b.type,b.version,JSON.stringify(data),now(k),actionId]);
  k.journal.append({operationKind:'planning-definition',tenant:c.tenant,type:b.type,version:b.version,digest:digest(data),actionId});
  return {type:b.type,version:b.version,digest:digest(data)};
 }
 if(op==='planDefinitions'){
  exact(b,['type'],[]);const rows=await r.query('SELECT * FROM enterprise_planning_definitions WHERE tenant=$1 ORDER BY type,version',[c.tenant]);
  return {definitions:rows.filter(x=>!b.type||x.type===b.type).map(x=>({...x.data,author:x.data.author.actor,recordedAt:x.recorded_at.toISOString(),
   relations:Object.entries(x.data.fields).filter(([,f])=>f.ref&&f.ref!==x.type).map(([n,f])=>({field:n,to:f.ref})).sort((a,b)=>a.field.localeCompare(b.field))}))};
 }
 if(op==='planRecord')return importRows(k,u,r,c,b,actionId);
 if(op==='planQuery')return (await redactor(r,c))(await query(k,r,c,b));
 if(op==='planDerive'){
  exact(b,['id','kind','scope','query','training'],['id','kind','scope']);id(b.id);if(!KINDS.includes(b.kind))fail('INVALID_ARGUMENT');ownScope(c,b.scope);
  if(b.kind==='training-set'===(b.training===undefined)||b.kind==='training-set'===(b.query!==undefined))fail('INVALID_ARGUMENT');
  const result=b.kind==='training-set'?await trainingSet(k,r,c,b.training):await query(k,r,c,b.query);
  if(b.kind==='aggregate'&&!result.aggregate)fail('INVALID_ARGUMENT');
  const content=b.kind==='training-set'?{rows:result.rows,entity:result.entity,target:result.target,features:result.features,availability:result.availability}
   :result.aggregate?{aggregate:result.aggregate,groups:result.groups}:{rows:result.rows};
  const data={artifactKind:b.kind,asOf:result.asOf,purpose:result.purpose,definitions:result.definitions??{[result.type]:result.definitionVersion},
   lineage:result.lineage.map(l=>({id:l.id,version:l.version})),content,contentDigest:digest(content),
   // Purpose limitation: an artifact may be used only for the purpose it was derived for.
   constraints:{...result.constraints,purposes:result.constraints.purposes.filter(p=>p===result.purpose)},request:b.query??b.training};
  const x=await insert(k,r,c,{id:b.id,kind:'artifact',scope:b.scope,state:'CURRENT',data},actionId,{event:'DERIVED',artifactKind:b.kind,records:data.lineage.length});
  return (await redactor(r,c))(artifactView(x,{stale:false,changed:[]}));
 }
 if(op==='planRead'){
  exact(b,['id','purpose'],['id']);const x=await load(k,r,c,b.id);
  if(b.purpose!==undefined&&!x.data.constraints.purposes.includes(b.purpose))fail('PERMISSION_DENIED',{reason:'PURPOSE'});
  const redact=await redactor(r,c);
  if(x.kind==='artifact')return redact(artifactView(x,await artifactCurrent(r,c,x)));
  const view=await import(viewModule(x.kind));return redact(await view.view(k,r,c,x));
 }
 if(op==='planHistory'){exact(b,['id']);const x=await load(k,r,c,b.id);return {id:x.id,kind:x.kind,events:await events(r,c,x.id)};}
 if(op==='planList'){
  exact(b,['kind'],[]);const rows=await r.query('SELECT * FROM enterprise_planning_objects WHERE tenant=$1 ORDER BY id',[c.tenant]);const items=[];
  for(const x of rows){if(b.kind&&x.kind!==b.kind)continue;try{await load(k,r,c,x.id);}catch(error){if(error.code==='NOT_FOUND')continue;throw error;}items.push({id:x.id,kind:x.kind,state:x.state,revision:x.revision});}
  return {items,count:items.length};
 }
 fail('UNSUPPORTED_CAPABILITY');
}
function viewModule(kind){return {model:'./simulation-models.mjs',job:'./simulation-jobs.mjs',forecast:'./forecasting.mjs',declaration:'./forecasting.mjs',budget:'./planning-budget.mjs',variance:'./planning-budget.mjs',period:'./planning-budget.mjs',resource:'./planning-budget.mjs',comparison:'./planning-decisions.mjs',decision:'./planning-decisions.mjs',proposal:'./planning-decisions.mjs',rolling:'./planning-decisions.mjs'}[kind]??fail('UNSUPPORTED_CAPABILITY');}
