// Shared persistence and constraint propagation for planning objects.
//
// Every derived planning object (feature set, aggregate, training set, model,
// simulation output, comparison, decision) carries the constraints of the data
// it was computed from: source scopes (rows), classification (columns), allowed
// purposes, undisclosed information units and whether individual personal values
// are present. A caller that could not see every source cannot see the object,
// and the answer is NOT_FOUND exactly as for a missing object.
import {exact,fail,digest} from '../contracts.mjs';
import {id,scope as checkScope,classifications} from './contracts.mjs';
import {authorize} from './security.mjs';
import {decide} from './information-state.mjs';

export const LEVELS=classifications;
export const now=k=>new Date(k.clock()).toISOString();
export const text=(x,max=500)=>{if(typeof x!=='string'||!x.trim()||x.length>max)fail('INVALID_ARGUMENT');return x;};
export const time=x=>{if(typeof x!=='string'||!Number.isFinite(Date.parse(x)))fail('INVALID_ARGUMENT');return new Date(x).toISOString();};
export const finite=(x,{min=-Infinity,max=Infinity}={})=>{if(typeof x!=='number'||!Number.isFinite(x)||x<min||x>max)fail('INVALID_ARGUMENT');return x;};
export const list=(x,max=50)=>{if(!Array.isArray(x)||x.length>max)fail('INVALID_ARGUMENT');return x;};
export const who=c=>({actor:c.actor,subject:c.subject});
export const same=(a,b)=>!!a&&!!b&&(a.subject===b.subject||a.actor===b.actor);
export const visibleLabel=(c,label)=>label==='PUBLIC'||c.fields.includes(label)||label==='STRICT'&&c.fields.includes('RESTRICTED');
export const maxLabel=labels=>LEVELS[Math.max(0,...labels.map(l=>LEVELS.indexOf(l)))];
export const hasScope=(c,s)=>c.scopes.some(x=>digest(x)===digest(s));
export const month=x=>{if(typeof x!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(x))fail('INVALID_ARGUMENT');return x;};
export const monthStart=m=>`${m}-01T00:00:00.000Z`;
export const nextMonth=m=>{const [y,mo]=m.split('-').map(Number);return mo===12?`${y+1}-01`:`${y}-${String(mo+1).padStart(2,'0')}`;};
export const addMonths=(m,n)=>{let [y,mo]=m.split('-').map(Number);const t=y*12+(mo-1)+n;return `${Math.floor(t/12)}-${String(t%12+1).padStart(2,'0')}`;};
export const monthsBetween=(a,b)=>{const out=[];for(let m=a;m<=b;m=nextMonth(m)){out.push(m);if(out.length>600)fail('INVALID_ARGUMENT');}return out;};

export function ownScope(c,s){checkScope(s);authorize(c,{tenant:c.tenant,store:null,enterprise_scope:s});if(!visibleLabel(c,s.classification))fail('PERMISSION_DENIED');return s;}

// --- constraints -----------------------------------------------------------
export function emptyConstraints(){return {classification:'PUBLIC',scopes:[],purposes:null,columns:[],units:[],personal:false};}
export function mergeConstraints(...all){
 const out=emptyConstraints();
 for(const x of all.filter(Boolean)){
  out.classification=maxLabel([out.classification,x.classification]);
  for(const s of x.scopes)if(!out.scopes.some(t=>digest(t)===digest(s)))out.scopes.push(s);
  // A null purpose list is the neutral element (no source yet), not "no purpose allowed".
  if(x.purposes!==null&&x.purposes!==undefined)out.purposes=out.purposes===null?[...x.purposes]:out.purposes.filter(p=>x.purposes.includes(p));
  for(const col of x.columns)if(!out.columns.includes(col))out.columns.push(col);
  for(const u of x.units)if(!out.units.some(v=>v.unit===u.unit&&v.item===u.item))out.units.push(u);
  out.personal||=x.personal;
 }
 out.purposes??=[];out.columns.sort();return out;
}
async function unitFor(r,c,unitId){
 const x=await r.one('SELECT * FROM enterprise_info_units WHERE tenant=$1 AND id=$2',[c.tenant,unitId]);
 if(!x||!hasScope(c,x.scope)||!visibleLabel(c,x.scope.classification))return null;
 const member=x.data.owner.subject===c.subject||!!await r.one('SELECT 1 FROM enterprise_info_members WHERE tenant=$1 AND unit=$2 AND principal=$3',[c.tenant,unitId,c.subject]);
 return {x,member};
}
// Uses the information-state decision for undisclosed facts (ENT-2502): only
// current participants of an unpublished case may use its items in planning.
export async function unitAllowed(k,r,c,u,action='generate'){
 const loaded=await unitFor(r,c,u.unit);if(!loaded)return false;
 return decide(k,c,loaded.x,loaded.member,{action,purpose:u.purpose,destination:'internal',itemKeys:[u.item]}).allowed;
}
export async function constraintsVisible(k,r,c,x,{purpose}={}){
 if(!x)return false;
 if(!visibleLabel(c,x.classification))return false;
 if(x.personal&&!c.fields.includes('RESTRICTED'))return false;
 if(!x.scopes.every(s=>hasScope(c,s)))return false;
 for(const u of x.units)if(!await unitAllowed(k,r,c,u,'read'))return false;
 if(purpose!==undefined&&!x.purposes.includes(purpose))return false;
 return true;
}
export async function requirePurpose(x,purpose){id(purpose);if(!x.purposes.includes(purpose))fail('PERMISSION_DENIED',{reason:'PURPOSE'});}

// --- objects ---------------------------------------------------------------
export async function findObject(r,c,key,{lock=false}={}){
 id(key);return r.one(`SELECT * FROM enterprise_planning_objects WHERE tenant=$1 AND id=$2${lock?' FOR UPDATE':''}`,[c.tenant,key]);
}
// Returns the object or fails NOT_FOUND without revealing whether it exists.
export async function load(k,r,c,key,{kind,lock=false}={}){
 const x=await findObject(r,c,key,{lock});
 if(!x||kind&&![kind].flat().includes(x.kind)||!hasScope(c,x.scope)||!visibleLabel(c,x.scope.classification)||!await constraintsVisible(k,r,c,x.data.constraints))fail('NOT_FOUND');
 return x;
}
export async function replayVisible(k,r,c,key){const x=await findObject(r,c,key);if(x&&(!hasScope(c,x.scope)||!await constraintsVisible(k,r,c,x.data.constraints)))fail('NOT_FOUND');}
async function history(k,r,c,x,actionId,event){
 await r.query('INSERT INTO enterprise_planning_history VALUES($1,$2,$3,$4,$5,$6,$7)',[c.tenant,x.id,x.revision,now(k),c.actor,JSON.stringify(event),actionId]);
 k.journal.append({operationKind:'planning-version',tenant:c.tenant,id:x.id,kind:x.kind,revision:x.revision,state:x.state,actionId});
}
export async function insert(k,r,c,{id:key,kind,scope,state,data},actionId,event={event:'CREATED'}){
 id(key);if(await r.one('SELECT 1 FROM enterprise_planning_objects WHERE tenant=$1 AND id=$2',[c.tenant,key]))fail('CONFLICT');
 data.constraints??=emptyConstraints();data.createdAt??=now(k);data.author??=who(c);
 const x={tenant:c.tenant,id:key,kind,revision:1,scope,state,data};
 await r.query('INSERT INTO enterprise_planning_objects VALUES($1,$2,$3,1,$4,$5,$6,$7)',[c.tenant,key,kind,JSON.stringify(scope),state,JSON.stringify(data),actionId]);
 await history(k,r,c,x,actionId,{...event,state});return x;
}
export async function save(k,r,c,x,actionId,event){
 x.revision++;
 await r.query('UPDATE enterprise_planning_objects SET revision=$3,state=$4,data=$5,action_id=$6 WHERE tenant=$1 AND id=$2',[c.tenant,x.id,x.revision,x.state,JSON.stringify(x.data),actionId]);
 await history(k,r,c,x,actionId,{...event,state:x.state});return x;
}
export async function events(r,c,key){return (await r.query('SELECT revision,at,actor,event FROM enterprise_planning_history WHERE tenant=$1 AND id=$2 ORDER BY revision',[c.tenant,key])).map(h=>({revision:h.revision,at:h.at.toISOString(),actor:h.actor,...h.event}));}
export function expectRevision(x,revision){if(revision!==x.revision)fail('CONFLICT');}
export async function hasRole(r,c,role){const row=await r.one("SELECT data FROM enterprise_lifecycle_registry WHERE tenant=$1 AND kind='role' AND key=$2",[c.tenant,c.subject]);return !!row?.data.roles?.includes(role);}
export function summary(x){return {id:x.id,kind:x.kind,revision:x.revision,state:x.state,scope:x.scope,constraints:x.data.constraints};}
