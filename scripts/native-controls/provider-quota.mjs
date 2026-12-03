// Count SDK attempts before construction, including failures that never spawn.
// The first subprocess consumes that same grant; additional subprocesses each
// need a new grant. Native CLI network retries are a separate qualification.
import assert from 'node:assert/strict';
export function createProviderQuota({context,read,reserve}){
 let active;
 const grant=source=>{
  const {iteration,phase}=context();assert([1,2,3].includes(phase),'provider request has no actual engine phase');
  const attempt=read().claims.filter(c=>c.kind==='provider-call'&&c.iteration===iteration&&c.phase===phase).length+1;
  const claim={id:`provider:${iteration}:${phase}:${attempt}`,kind:'provider-call',iteration,phase,objects:1,source};
  reserve(claim);return claim;
 };
 return {
  begin(){assert(!active,'concurrent or interrupted SDK attempt');active={claim:grant('sdk'),spawned:false};},
  spawn(){
   if(!active)return grant('spawn');
   assert.deepEqual(context(),{iteration:active.claim.iteration,phase:active.claim.phase},'provider phase changed during attempt');
   if(active.spawned)return grant('additional-spawn');
   active.spawned=true;return active.claim;
  },
  end(){active=undefined;},
 };
}
