// ENT-2414 reproducible simulation jobs.
//
// A job fixes a snapshot: model spec digest, input dataset digests and their as-of
// times and definition versions, engine code digest, runtime, seed, trial count and
// chunking. A worker runs one chunk per step. Before every chunk it re-checks the
// requester's CURRENT authority and access, the runtime and the inputs, and the
// predeclared limits (trials, cost units, compute time, deadline). Chunks are stored
// per (job, attempt, chunk); a step names the attempt and chunk it expects, so
// retries and parallel runners cannot mix partial results. Only a job whose every
// chunk of one attempt completed is SUCCEEDED; truncated, cancelled, failed, revoked
// or stale jobs never carry a result. An approved result is immutable (also enforced
// by a database trigger).
import {createHash} from 'node:crypto';
import {exact,fail,digest} from '../contracts.mjs';
import {id} from './contracts.mjs';
import {authority} from './security.mjs';
import * as engine from './simulation-engine.mjs';
import {now,time,hasScope,constraintsVisible,mergeConstraints,load,findObject,insert,save,summary,who,same,expectRevision,ownScope} from './planning-store.mjs';
import {readArtifact,artifactCurrent} from './planning-semantic.mjs';
import {modelKey,ownConstraints} from './simulation-models.mjs';

const TERMINAL=new Set(['SUCCEEDED','FAILED','CANCELLED','TRUNCATED','REVOKED','ENVIRONMENT_CHANGED','STALE','APPROVED']);
const MAX_TRIALS=400000,CHUNK_TRIALS=5000;
const requesterOf=c=>({actor:c.actor,subject:c.subject,tenant:c.tenant,delegationId:c.delegationId,revision:c.revision});
// The kernel may carry an override so tests can simulate a deployment between chunks.
const codeOf=k=>k.planningCodeDigest??engine.codeDigest,runtimeOf=k=>k.planningRuntime??engine.runtime();
const positive=(x,max=Number.MAX_SAFE_INTEGER)=>{if(!Number.isSafeInteger(x)||x<1||x>max)fail('INVALID_ARGUMENT');return x;};
const sha=buf=>createHash('sha256').update(buf).digest('hex');

async function inputsCurrent(r,c,snapshot){
 for(const i of snapshot.inputs){const a=await findObject(r,c,i.artifact);if(!a||a.data.contentDigest!==i.contentDigest||(await artifactCurrent(r,c,a)).stale)return {current:false,artifact:i.artifact};}
 return {current:true};
}
function result(s,snapshot,values,meta){return {...engine.summarize(s,{values,meta,outer:snapshot.outer}),seed:snapshot.seed,snapshotDigest:digest(snapshot)};}
async function finalize(r,c,x){
 const rows=await r.query('SELECT chunk,digest,meta,payload FROM enterprise_planning_chunks WHERE tenant=$1 AND job=$2 AND attempt=$3 ORDER BY chunk',[c.tenant,x.id,x.data.attempt]);
 const snap=x.data.snapshot,width=engine.columnsOf(x.data.spec).length;
 if(rows.length!==snap.chunks||rows.some((row,i)=>row.chunk!==i))fail('INCONSISTENT_STATE',{reason:'incomplete attempt'});
 const values=new Float64Array(snap.trials*width),meta=[];let offset=0;
 for(const row of rows){
  const first=row.chunk*snap.chunkOuter,expected=Array.from({length:Math.min(snap.outer,first+snap.chunkOuter)-first},(_,i)=>first+i);
  if(digest({payload:sha(row.payload),meta:row.meta})!==row.digest||digest(row.meta.map(m=>m.draw))!==digest(expected)||row.payload.byteLength!==expected.length*snap.inner*width*8)return {integrity:false,chunk:row.chunk};
  const part=new Float64Array(row.payload.buffer.slice(row.payload.byteOffset,row.payload.byteOffset+row.payload.byteLength));values.set(part,offset);offset+=part.length;meta.push(...row.meta);
 }
 if(offset!==values.length)fail('INCONSISTENT_STATE');
 return result(x.data.spec,snap,values,meta);
}
const progress=x=>({chunksDone:x.data.nextChunk,chunks:x.data.snapshot.chunks,trialsDone:x.data.trialsDone,trials:x.data.snapshot.trials,costUnits:x.data.costUnits,computeMillis:Math.round(x.data.computeMillis)});

export async function run(k,u,r,c,op,b,actionId){
 if(op==='simJobCreate'){
  exact(b,['id','scope','model','version','purpose','seed','trials','limits','tolerance'],['id','scope','model','version','purpose','seed','trials','limits']);
  id(b.id);ownScope(c,b.scope);id(b.purpose);if(!Number.isSafeInteger(b.seed)||b.seed<0||b.seed>4294967295)fail('INVALID_ARGUMENT',{reason:'seed'});
  const m=await load(k,r,c,modelKey(b.model,b.version),{kind:'model'});if(!m.data.constraints.purposes.includes(b.purpose))fail('PERMISSION_DENIED',{reason:'PURPOSE'});
  exact(b.limits,['maxTrials','maxCostUnits','maxMillis','deadline'],['maxTrials','maxCostUnits','maxMillis']);positive(b.limits.maxTrials,MAX_TRIALS);positive(b.limits.maxCostUnits);positive(b.limits.maxMillis,600000);
  const limits={maxTrials:b.limits.maxTrials,maxCostUnits:b.limits.maxCostUnits,maxMillis:b.limits.maxMillis,deadline:b.limits.deadline===undefined?null:time(b.limits.deadline)};
  const s=m.data.spec,inner=s.inner;positive(b.trials,MAX_TRIALS);
  if(b.trials%inner||b.trials/inner<20)fail('INVALID_ARGUMENT',{reason:`trials must be a multiple of ${inner} with at least 20 outer draws`});
  if(b.trials>limits.maxTrials)fail('LIMIT_EXCEEDED',{limit:'maxTrials'});
  exact(b.tolerance??{standardErrors:4},['standardErrors']);const tolerance={standardErrors:b.tolerance?.standardErrors??4};if(!(tolerance.standardErrors>0&&tolerance.standardErrors<=10))fail('INVALID_ARGUMENT');
  for(const i of m.data.inputs){const {x,current}=await readArtifact(k,r,c,i.artifact,{purpose:b.purpose});if(current.stale||x.data.contentDigest!==i.contentDigest)fail('STALE_INPUT',{artifact:i.artifact});}
  const outer=b.trials/inner,chunkOuter=Math.max(1,Math.floor(CHUNK_TRIALS/inner));
  const snapshot={model:{id:m.data.model,version:m.data.version,specDigest:m.data.specDigest},inputs:m.data.inputs,
   definitions:Object.assign({},...m.data.inputs.map(i=>i.definitions)),asOf:[...new Set(m.data.inputs.map(i=>i.asOf))].sort(),
   codeDigest:codeOf(k),runtime:runtimeOf(k),seed:b.seed,trials:b.trials,outer,inner,chunkOuter,chunks:Math.ceil(outer/chunkOuter),purpose:b.purpose};
  const data={snapshot,snapshotDigest:digest(snapshot),spec:s,limits,tolerance,requester:requesterOf(c),attempt:1,nextChunk:0,trialsDone:0,costUnits:0,computeMillis:0,
   attempts:[{attempt:1,state:'QUEUED',startedAt:null,endedAt:null}],result:null,resultDigest:null,truncation:null,failure:null,cancellation:null,verifications:[],approval:null,
   constraints:mergeConstraints(ownConstraints(b.scope,b.purpose),m.data.constraints)};
  const x=await insert(k,r,c,{id:b.id,kind:'job',scope:b.scope,state:'QUEUED',data},actionId,{event:'JOB_CREATED',snapshotDigest:data.snapshotDigest});
  return view(k,r,c,x);
 }
 if(op==='simJobStep'){
  exact(b,['id','attempt','chunk'],['id']);
  // The worker sees jobs by scope; content decisions use the requester's current access.
  const x=await findObject(r,c,b.id,{lock:true});if(!x||x.kind!=='job'||!hasScope(c,x.scope))fail('NOT_FOUND');
  if(TERMINAL.has(x.state))fail('INVALID_STATE');
  if(b.attempt!==undefined&&b.attempt!==x.data.attempt)fail('CONFLICT',{reason:'another attempt owns this job'});
  if(b.chunk!==undefined&&b.chunk!==x.data.nextChunk)fail('CONFLICT',{reason:'chunk already computed'});
  const snap=x.data.snapshot,limits=x.data.limits;
  const stop=async(state,info)=>{x.state=state;Object.assign(x.data,info);const a=x.data.attempts.at(-1);a.state=state;a.endedAt=now(k);await save(k,r,c,x,actionId,{event:'JOB_'+state,attempt:x.data.attempt,...progress(x)});return view(k,r,c,x);};
  let requester;try{requester=await authority(u,r,null,'action',x.data.requester);}catch(error){if(['STALE_APPROVAL','PERMISSION_DENIED'].includes(error.code))return stop('REVOKED',{failure:{reason:'REQUESTER_AUTHORITY_CHANGED',at:now(k)}});throw error;}
  if(!hasScope(requester,x.scope)||!await constraintsVisible(k,r,requester,x.data.constraints,{purpose:snap.purpose}))return stop('REVOKED',{failure:{reason:'REQUESTER_LOST_ACCESS',at:now(k)}});
  if(codeOf(k)!==snap.codeDigest||digest(runtimeOf(k))!==digest(snap.runtime))return stop('ENVIRONMENT_CHANGED',{failure:{reason:'CODE_OR_RUNTIME_CHANGED',at:now(k)}});
  const inputs=await inputsCurrent(r,c,snap);if(!inputs.current)return stop('STALE',{failure:{reason:'INPUT_CHANGED',artifact:inputs.artifact,at:now(k)}});
  const s=x.data.spec,chunk=x.data.nextChunk,from=chunk*snap.chunkOuter,to=Math.min(snap.outer,from+snap.chunkOuter),trials=(to-from)*snap.inner,cost=trials*engine.costPerTrial(s);
  const truncate=reason=>stop('TRUNCATED',{truncation:{reason,at:now(k),trialsCompleted:x.data.trialsDone,trialsRequested:snap.trials}});
  if(limits.deadline&&k.clock()>Date.parse(limits.deadline))return truncate('DEADLINE');
  if(x.data.costUnits+cost>limits.maxCostUnits)return truncate('COST');
  if(x.data.computeMillis>=limits.maxMillis)return truncate('TIME');
  if(x.state==='QUEUED'){x.state='RUNNING';x.data.attempts.at(-1).state='RUNNING';x.data.attempts.at(-1).startedAt=now(k);}
  let out;const started=performance.now();
  try{out=engine.simulate(s,{seed:snap.seed,outerFrom:from,outerTo:to,outer:snap.outer});}
  catch(error){if(['INVALID_DISTRIBUTION','NON_FINITE_OUTPUT'].includes(error.code))return stop('FAILED',{failure:{reason:error.code,details:error.details??null,at:now(k)}});throw error;}
  const elapsed=performance.now()-started;await k.fault('planning-after-chunk');
  const payload=Buffer.from(out.values.buffer,out.values.byteOffset,out.values.byteLength);
  // A row that already exists was written by another runner: never merge it, fail the attempt.
  const written=await r.query('INSERT INTO enterprise_planning_chunks VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING chunk',[c.tenant,x.id,x.data.attempt,chunk,digest({payload:sha(payload),meta:out.meta}),JSON.stringify(out.meta),payload,actionId]);
  if(!written.length)return stop('FAILED',{failure:{reason:'CONCURRENT_WRITER',chunk,at:now(k)}});
  x.data.nextChunk++;x.data.trialsDone+=trials;x.data.costUnits+=cost;x.data.computeMillis+=elapsed;
  if(x.data.nextChunk===snap.chunks){
   const res=await finalize(r,c,x);if(res.integrity===false)return stop('FAILED',{failure:{reason:'CHUNK_INTEGRITY',chunk:res.chunk,at:now(k)}});x.state='SUCCEEDED';x.data.result=res;x.data.resultDigest=digest(res);const a=x.data.attempts.at(-1);a.state='SUCCEEDED';a.endedAt=now(k);
   await save(k,r,c,x,actionId,{event:'JOB_SUCCEEDED',attempt:x.data.attempt,resultDigest:x.data.resultDigest,...progress(x)});return view(k,r,c,x);
  }
  if(x.data.computeMillis>limits.maxMillis)return truncate('TIME');
  await save(k,r,c,x,actionId,{event:'CHUNK_COMPLETED',attempt:x.data.attempt,chunk,...progress(x)});return view(k,r,c,x);
 }
 const x=await load(k,r,c,b?.id,{kind:'job',lock:true});
 if(op==='simJobCancel'){
  exact(b,['id','reason']);if(typeof b.reason!=='string'||!b.reason.trim()||b.reason.length>300)fail('INVALID_ARGUMENT');
  if(!same(x.data.requester,c))fail('PERMISSION_DENIED');if(!['QUEUED','RUNNING'].includes(x.state))fail('INVALID_STATE');
  x.state='CANCELLED';x.data.cancellation={by:who(c),at:now(k),reason:b.reason,trialsCompleted:x.data.trialsDone};const a=x.data.attempts.at(-1);a.state='CANCELLED';a.endedAt=now(k);
  await save(k,r,c,x,actionId,{event:'JOB_CANCELLED',reason:b.reason,...progress(x)});return view(k,r,c,x);
 }
 if(op==='simJobRetry'){
  // Only a failed attempt is retried; the snapshot stays fixed and a new attempt starts from chunk 0.
  exact(b,['id']);if(!same(x.data.requester,c))fail('PERMISSION_DENIED');if(x.state!=='FAILED')fail('INVALID_STATE');
  x.data.attempt++;Object.assign(x.data,{nextChunk:0,trialsDone:0,costUnits:0,computeMillis:0,failure:null});x.data.attempts.push({attempt:x.data.attempt,state:'QUEUED',startedAt:null,endedAt:null});x.state='QUEUED';
  await save(k,r,c,x,actionId,{event:'JOB_RETRIED',attempt:x.data.attempt});return view(k,r,c,x);
 }
 if(op==='simJobVerify'){
  // Recompute from the fixed snapshot. Same seed: the result digest must be identical.
  // Another seed: every output mean must agree within the predeclared tolerance.
  exact(b,['id','seed'],['id']);if(!['SUCCEEDED','APPROVED'].includes(x.state))fail('INVALID_STATE');
  const snap=x.data.snapshot,seed=b.seed??snap.seed;if(!Number.isSafeInteger(seed)||seed<0||seed>4294967295)fail('INVALID_ARGUMENT');
  const environment=codeOf(k)===snap.codeDigest&&digest(runtimeOf(k))===digest(snap.runtime);
  const rerun=engine.simulate(x.data.spec,{seed,outerFrom:0,outerTo:snap.outer,outer:snap.outer});const res=result(x.data.spec,{...snap,seed},rerun.values,rerun.meta);
  let outcome,deviation=0;
  if(seed===snap.seed)outcome=digest(res)===x.data.resultDigest?'REPRODUCED':environment?'MISMATCH':'ENVIRONMENT_DIFFERS';
  else{for(const [o,v] of Object.entries(res.outputs)){const w=x.data.result.outputs[o];deviation=Math.max(deviation,Math.abs(v.mean-w.mean)/Math.sqrt(v.standardError**2+w.standardError**2));}outcome=deviation<=x.data.tolerance.standardErrors?'WITHIN_TOLERANCE':'OUTSIDE_TOLERANCE';}
  const record={at:now(k),by:c.actor,seed,kind:seed===snap.seed?'EXACT':'STATISTICAL',outcome,deviationStandardErrors:seed===snap.seed?null:Number(deviation.toPrecision(6)),tolerance:x.data.tolerance.standardErrors,resultDigest:digest(res),environment:environment?'SAME':'DIFFERENT'};
  x.data.verifications.push(record);await save(k,r,c,x,actionId,{event:'JOB_VERIFIED',outcome,seed});return {...await view(k,r,c,x),verification:record};
 }
 if(op==='simJobApprove'){
  exact(b,['id','revision']);expectRevision(x,b.revision);if(same(x.data.requester,c))fail('PERMISSION_DENIED',{reason:'self-approval'});
  if(x.state!=='SUCCEEDED')fail('INVALID_STATE');if(!(await inputsCurrent(r,c,x.data.snapshot)).current)fail('STALE_INPUT');
  if(!x.data.verifications.some(v=>v.outcome==='REPRODUCED'&&v.resultDigest===x.data.resultDigest))fail('INVALID_STATE',{reason:'reproduction not verified'});
  x.state='APPROVED';x.data.approval={by:who(c),at:now(k),resultDigest:x.data.resultDigest};
  await save(k,r,c,x,actionId,{event:'JOB_APPROVED',resultDigest:x.data.resultDigest});return view(k,r,c,x);
 }
 fail('UNSUPPORTED_CAPABILITY');
}
// The stored draws of a finished job, column by column (used by scenario comparison).
export async function jobSamples(r,c,x){
 const rows=await r.query('SELECT chunk,payload FROM enterprise_planning_chunks WHERE tenant=$1 AND job=$2 AND attempt=$3 ORDER BY chunk',[c.tenant,x.id,x.data.attempt]);
 const cols=engine.columnsOf(x.data.spec),width=cols.length,values=new Float64Array(x.data.snapshot.trials*width);let offset=0;
 for(const row of rows){const part=new Float64Array(row.payload.buffer.slice(row.payload.byteOffset,row.payload.byteOffset+row.payload.byteLength));values.set(part,offset);offset+=part.length;}
 if(offset!==values.length)fail('INCONSISTENT_STATE');
 return Object.fromEntries(cols.map((col,i)=>{const out=new Float64Array(x.data.snapshot.trials);for(let t=0;t<out.length;t++)out[t]=values[t*width+i];return [col,out];}));
}
export async function jobUsable(r,c,x){return ['SUCCEEDED','APPROVED'].includes(x.state)&&(await inputsCurrent(r,c,x.data.snapshot)).current;}
export async function view(k,r,c,x){
 const d=x.data,done=['SUCCEEDED','APPROVED'].includes(x.state),inputs=done?await inputsCurrent(r,c,d.snapshot):{current:true};
 return {...summary(x),snapshot:d.snapshot,snapshotDigest:d.snapshotDigest,limits:d.limits,tolerance:d.tolerance,attempt:d.attempt,attempts:d.attempts,progress:progress(x),
  succeeded:done,stale:!inputs.current,usable:done&&inputs.current,result:done?d.result:null,resultDigest:done?d.resultDigest:null,
  truncation:d.truncation,failure:d.failure,cancellation:d.cancellation,verifications:d.verifications,approval:d.approval,requester:d.requester.actor,
  facts:{'モデル':`${d.snapshot.model.id} 版${d.snapshot.model.version}`,'乱数seed':String(d.snapshot.seed),'試行回数':`${d.trialsDone} / ${d.snapshot.trials}`,'試行（外側×内側）':`${d.snapshot.outer}×${d.snapshot.inner}`,
   'スナップショット':d.snapshotDigest.slice(0,16),'コード':d.snapshot.codeDigest.slice(0,16),'実行環境':`${d.snapshot.runtime.node} ${d.snapshot.runtime.platform}/${d.snapshot.runtime.arch}`,'試行':`第${d.attempt}回`,
   '打切り':d.truncation?`${d.truncation.reason}（${d.truncation.trialsCompleted}/${d.truncation.trialsRequested}試行で停止）`:'なし','失敗':d.failure?d.failure.reason:'なし',
   '再現確認':d.verifications.map(v=>`${v.kind}:${v.outcome}`).join(', ')||'未実施','承認':d.approval?`${d.approval.by.actor} ${d.approval.at}`:'未承認','入力の最新性':inputs.current?'最新':'入力が更新されました（古い結果）'}};
}
