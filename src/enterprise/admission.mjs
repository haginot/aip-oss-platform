// HTTP admission for the enterprise gateway (ENT-703). In-flight API requests are
// bounded per session and overall. An excess request is refused at once with
// RATE_LIMITED (HTTP 429, Retry-After) instead of queueing, so waiting time stays
// bounded; behind this, the kernel serialises commands with a deadline of its own.
export const DEFAULT_LIMITS=Object.freeze({maxInFlight:32,maxInFlightPerSession:4});

export function admissionLimiter(limits=DEFAULT_LIMITS){
 const {maxInFlight,maxInFlightPerSession}=limits;
 if(![maxInFlight,maxInFlightPerSession].every(n=>Number.isSafeInteger(n)&&n>0))throw new TypeError('admission limits must be positive integers');
 let active=0,refused=0;const sessions=new Map();
 return {
  // Returns a release function, or null when the request must be refused.
  enter(session){
   const own=sessions.get(session)??0;
   if(active>=maxInFlight||own>=maxInFlightPerSession){refused++;return null;}
   active++;sessions.set(session,own+1);let released=false;
   return ()=>{if(released)return;released=true;active--;const left=sessions.get(session)-1;if(left>0)sessions.set(session,left);else sessions.delete(session);};
  },
  stats(){return {active,sessions:sessions.size,refused,limits:{maxInFlight,maxInFlightPerSession}};}
 };
}
