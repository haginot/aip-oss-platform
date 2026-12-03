import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planningEnvironment,createModel,createJob,runJob,rejects,tag,LIMITS,PLANNER,APPROVER,ANALYST,WORKER} from './planning-harness.mjs';

// ENT-2412 numerical oracle. Every bound below is declared (and frozen) before any
// simulation runs, and derived from first principles for the trial counts used:
// 4 standard errors of the estimator, so a correct engine fails with probability
// below 1e-4 per check, while the seeds keep each run exactly reproducible.
const N=40000,K=400,Z4=4;
const BOUNDS=Object.freeze({
 mean:(sigma)=>Z4*sigma/Math.sqrt(N),
 variance:(sigma,kurtosis)=>Z4*Math.sqrt((kurtosis-1)*sigma**4/N),
 quantile:(p,density)=>Z4*Math.sqrt(p*(1-p)/N)/density,
 probability:p=>Z4*Math.sqrt(p*(1-p)/N),
 fisher:(n=N)=>Z4/Math.sqrt(n-3),
 spearmanFisher:(n=N)=>Z4*Math.sqrt(1.06/(n-3)),
 // Variance decomposition for Y=θ+ε, θ|M~N(μ_M,5²), μ∈{100,120}, ε~N(0,10²), K=400 outer × n=100 inner:
 observation:Z4*100*Math.sqrt(2/99/K),parameter:Z4*26*Math.sqrt(2/199)/Math.SQRT2,model:Z4*2*10*Math.sqrt((26/200+26/200)/4),
 // SE(4N)/SE(N)=1/2; each SE estimate from K outer means has relative error 1/sqrt(2(K-1)).
 convergenceRatio:[0.5*(1-Z4*Math.sqrt(1/(2*99)+1/(2*399))),0.5*(1+Z4*Math.sqrt(1/(2*99)+1/(2*399)))],
 reproduction:{sameSeed:'identical result digest',otherSeed:4}});
// Reference constants from standard normal tables (not from the engine).
const Z05=-1.6448536269514722,PHI_4_3=0.9087887802741321,PHI=x=>Math.exp(-x*x/2)/Math.sqrt(2*Math.PI);
const MARGINALS={
 n1:{spec:{dist:'normal',mean:100,sd:15},mean:100,sd:15,kurtosis:3},
 ln:{spec:{dist:'lognormal',mu:1,sigma:0.5},mean:Math.exp(1.125),sd:Math.sqrt((Math.exp(0.25)-1)*Math.exp(2.25)),kurtosis:Math.exp(1)+2*Math.exp(0.75)+3*Math.exp(0.5)-3},
 tri:{spec:{dist:'triangular',min:2,mode:5,max:11},mean:6,sd:Math.sqrt(3.5),kurtosis:2.4},
 uni:{spec:{dist:'uniform',min:0,max:10},mean:5,sd:Math.sqrt(100/12),kurtosis:1.8},
 be:{spec:{dist:'beta',alpha:2,beta:5},mean:2/7,sd:Math.sqrt(10/(49*8)),kurtosis:3-0.12},
 po:{spec:{dist:'poisson',lambda:4},mean:4,sd:2,kurtosis:3.25}};
const KNOWN={variables:{...Object.fromEntries(Object.entries(MARGINALS).map(([k,v])=>[k,v.spec])),
  cx:{dist:'normal',mean:50,sd:10},cy:{dist:'normal',mean:20,sd:5},ca:{dist:'lognormal',mu:0,sigma:1},cb:{dist:'triangular',min:0,mode:1,max:4}},
 correlation:{variables:['cx','cy','ca','cb'],matrix:[[1,0.6,0,0],[0.6,1,0,0],[0,0,1,0.7],[0,0,0.7,1]]},
 shocks:[{id:'recession',probability:0.1,effects:[{variable:'uni',multiply:1}]}],
 outputs:{level:'n1',logLevel:'ln',total:'cx+cy'},targets:{level:120}};
const DECOMPOSITION={variables:{eps:{dist:'normal',mean:0,sd:10}},parameters:{theta:{estimate:100,standardError:5}},
 assumptions:[{id:'steady',weight:0.5,set:{theta:100}},{id:'growth',weight:0.5,set:{theta:120}}],outputs:{y:'theta+eps'}};

test('ENT-2412 numerical oracle',async t=>{
 const env=await planningEnvironment();
 try{
  const run=async(spec,{seed=20261203,trials=N,limits=LIMITS}={})=>{const m=await createModel(env,{spec});const j=await createJob(env,{model:m.model,seed,trials,limits});return {m,j:await runJob(env,j.id)};};
  await t.test('analytic-known-distribution-and-correlation ENT-2412 six marginals, a Gaussian copula, a target probability, a shock and the variance decomposition match their analytic values',async()=>{
   const {j}=await run(KNOWN);assert.equal(j.state,'SUCCEEDED');const r=j.result;assert.equal(r.trials,N);
   for(const [v,x] of Object.entries(MARGINALS)){
    const got=r.variables[v];assert.ok(Math.abs(got.mean-x.mean)<=BOUNDS.mean(x.sd),`${v} mean ${got.mean} vs ${x.mean}`);
    assert.ok(Math.abs(got.sd**2-x.sd**2)<=BOUNDS.variance(x.sd,x.kurtosis),`${v} variance ${got.sd**2} vs ${x.sd**2}`);
   }
   const level=r.outputs.level.quantiles;
   assert.ok(Math.abs(level.p05-(100+15*Z05))<=BOUNDS.quantile(0.05,PHI(Z05)/15));assert.ok(Math.abs(level.p50-100)<=BOUNDS.quantile(0.5,PHI(0)/15));assert.ok(Math.abs(level.p95-(100-15*Z05))<=BOUNDS.quantile(0.95,PHI(Z05)/15));
   assert.ok(Math.abs(r.outputs.logLevel.quantiles.p50-Math.E)<=BOUNDS.quantile(0.5,1/(Math.E*0.5*Math.sqrt(2*Math.PI))));
   const p=1-PHI_4_3;assert.ok(Math.abs(r.outputs.level.target.probability-p)<=BOUNDS.probability(p),`P(level>=120) ${r.outputs.level.target.probability} vs ${p}`);
   // Correlated normals: Pearson correlation and the variance of their sum.
   assert.ok(Math.abs(Math.atanh(r.correlation.realizedPearson[0][1])-Math.atanh(0.6))<=BOUNDS.fisher());
   const sumSd=Math.sqrt(100+25+2*0.6*10*5);assert.ok(Math.abs(r.outputs.total.sd**2-sumSd**2)<=BOUNDS.variance(sumSd,3));assert.ok(Math.abs(r.outputs.total.mean-70)<=BOUNDS.mean(sumSd));
   // Gaussian copula with non-normal marginals: Spearman's rho is (6/π)·asin(ρ/2) whatever the marginals.
   const rs=6/Math.PI*Math.asin(0.35);assert.ok(Math.abs(Math.atanh(r.correlation.realizedSpearman[2][3])-Math.atanh(rs))<=BOUNDS.spearmanFisher(),`spearman ${r.correlation.realizedSpearman[2][3]} vs ${rs}`);
   assert.ok(Math.abs(r.correlation.realizedPearson[0][2])<=BOUNDS.fisher(),'independent blocks stay uncorrelated');
   assert.ok(Math.abs(r.shocks.recession.realized-0.1)<=BOUNDS.probability(0.1));
   // Observation noise, parameter estimation and model assumptions are reported separately.
   const d=(await run(DECOMPOSITION)).j.result.outputs.y.uncertainty;
   assert.ok(Math.abs(d.observation-100)<=BOUNDS.observation,`observation ${d.observation}`);assert.ok(Math.abs(d.parameter-25)<=BOUNDS.parameter,`parameter ${d.parameter}`);assert.ok(Math.abs(d.model-100)<=BOUNDS.model,`model ${d.model}`);
  });
  await t.test('predeclared-error-and-convergence-bounds ENT-2412 the standard error halves when trials quadruple, errors stay within declared bounds and the tolerance is fixed before the run',async()=>{
   const spec={variables:{x:{dist:'lognormal',mu:2,sigma:0.4}},outputs:{y:'x'}};const mean=Math.exp(2.08),sd=Math.sqrt((Math.exp(0.16)-1)*Math.exp(4.16));
   const small=(await run(spec,{trials:N/4,seed:11})).j,large=(await run(spec,{trials:N,seed:12})).j;
   const ratio=large.result.outputs.y.standardError/small.result.outputs.y.standardError;
   assert.ok(ratio>=BOUNDS.convergenceRatio[0]&&ratio<=BOUNDS.convergenceRatio[1],`SE ratio ${ratio}`);
   for(const j of [small,large])assert.ok(Math.abs(j.result.outputs.y.mean-mean)<=Z4*j.result.outputs.y.standardError,'error within 4 reported standard errors');
   assert.ok(Math.abs(large.result.outputs.y.mean-mean)<=BOUNDS.mean(sd));
   const trace=large.result.outputs.y.convergence;assert.deepEqual(trace.map(x=>x.trials),[N/4,N/2,N]);const inner=trace[2].standardError/trace[0].standardError;
   assert.ok(inner>=BOUNDS.convergenceRatio[0]&&inner<=BOUNDS.convergenceRatio[1],`internal trace ratio ${inner}`);
   // The reproduction tolerance is part of the job before the first chunk runs.
   const m=await createModel(env,{spec});const queued=await createJob(env,{model:m.model,trials:N/4,tolerance:{standardErrors:BOUNDS.reproduction.otherSeed}});
   assert.equal(queued.state,'QUEUED');assert.deepEqual(queued.tolerance,{standardErrors:4});assert.equal(queued.snapshot.seed,20261203);assert.equal(queued.snapshot.trials,N/4);
   const done=await runJob(env,queued.id);
   const same=await env.call(ANALYST,'simJobVerify',{id:done.id});assert.equal(same.verification.outcome,'REPRODUCED');assert.equal(same.verification.resultDigest,done.resultDigest);
   const other=await env.call(ANALYST,'simJobVerify',{id:done.id,seed:99});assert.equal(other.verification.outcome,'WITHIN_TOLERANCE');assert.ok(other.verification.deviationStandardErrors<=4);
  });
  await t.test('invalid-distribution-and-truncated-job-not-success ENT-2412 invalid distributions and matrices are rejected; failed, truncated and cancelled jobs carry no result',async()=>{
   const one=v=>createModel(env,{spec:{variables:{x:v},outputs:{y:'x'}}});
   for(const v of [{dist:'normal',mean:0,sd:0},{dist:'normal',mean:0,sd:-1},{dist:'lognormal',mu:0,sigma:0},{dist:'beta',alpha:-1,beta:2},{dist:'triangular',min:0,mode:5,max:4},{dist:'uniform',min:3,max:3},{dist:'poisson',lambda:0},{dist:'gamma',shape:2}])
    await rejects(one(v),'INVALID_DISTRIBUTION');
   const three={a:{dist:'normal',mean:0,sd:1},b:{dist:'normal',mean:0,sd:1},c:{dist:'normal',mean:0,sd:1}};
   for(const matrix of [[[1,0.9,0.9],[0.9,1,-0.9],[0.9,-0.9,1]],[[1,1.2,0],[1.2,1,0],[0,0,1]],[[1,0.5,0],[0.4,1,0],[0,0,1]]])
    await rejects(createModel(env,{spec:{variables:three,correlation:{variables:['a','b','c'],matrix},outputs:{y:'a+b+c'}}}),'NOT_POSITIVE_DEFINITE');
   // A parameter whose estimation error can make the spread negative fails at run time, never succeeds.
   const fragile=await createModel(env,{spec:{variables:{x:{dist:'normal',mean:10,sd:{param:'spread'}}},parameters:{spread:{estimate:1,standardError:2}},outputs:{y:'x'}}});
   const failed=await runJob(env,(await createJob(env,{model:fragile.model,trials:N/4})).id);
   assert.equal(failed.state,'FAILED');assert.equal(failed.failure.reason,'INVALID_DISTRIBUTION');assert.equal(failed.result,null);assert.equal(failed.succeeded,false);
   await rejects(env.call(APPROVER,'simJobApprove',{id:failed.id,revision:failed.revision}),'INVALID_STATE');await rejects(env.call(ANALYST,'simJobVerify',{id:failed.id}),'INVALID_STATE');
   // Truncation by the cost and the compute-time budget is recorded, with the trials actually completed.
   const m=await createModel(env,{spec:{variables:{x:{dist:'normal',mean:0,sd:1}},outputs:{y:'x'}}});
   const byCost=await runJob(env,(await createJob(env,{model:m.model,trials:N,limits:{...LIMITS,maxCostUnits:2*5000*2+1}})).id);
   assert.equal(byCost.state,'TRUNCATED');assert.deepEqual([byCost.truncation.reason,byCost.truncation.trialsCompleted,byCost.truncation.trialsRequested],['COST',10000,N]);assert.equal(byCost.result,null);
   const byTime=await runJob(env,(await createJob(env,{model:m.model,trials:N,limits:{...LIMITS,maxMillis:1}})).id);
   assert.equal(byTime.state,'TRUNCATED');assert.equal(byTime.truncation.reason,'TIME');assert.ok(byTime.truncation.trialsCompleted<N);assert.equal(byTime.result,null);
   await rejects(env.call(WORKER,'simJobStep',{id:byCost.id}),'INVALID_STATE');await rejects(env.call(APPROVER,'simJobApprove',{id:byCost.id,revision:byCost.revision}),'INVALID_STATE');
   const queued=await createJob(env,{model:m.model,trials:N});await env.call(WORKER,'simJobStep',{id:queued.id});
   const cancelled=await env.call(ANALYST,'simJobCancel',{id:queued.id,reason:'前提変更のため中止'});assert.equal(cancelled.state,'CANCELLED');assert.equal(cancelled.result,null);assert.equal(cancelled.cancellation.trialsCompleted,5000);
   await rejects(createJob(env,{model:m.model,trials:N,limits:{...LIMITS,maxTrials:N/2}}),'LIMIT_EXCEEDED');
  });
 }finally{await env.close();}
});
