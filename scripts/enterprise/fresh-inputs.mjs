import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {snapshot,hash} from './evidence.mjs';
// Exact mutable namespaces only. A nested authored directory named runs/logs
// is still input. Caches are exempt only with an independently bound runtime.
export function freshInputs(root,runtimeBinding){
 assert(runtimeBinding?.verified===true&&/^[a-f0-9]{64}$/.test(runtimeBinding.digest),'independent runtime binding required');
 const exempt=new Set(['.git','node_modules','.native-controls-runtime',
  'work/enterprise/progress.json','.takt/runs','.takt/worktrees','.takt/quality-gates/logs','.takt/persona_sessions.json',
  '.takt/project-execution-lock']);
 const paths=[],historical=new Map();
 const registry=join(root,'config/fresh-historical-outputs.json');
 if(fs.existsSync(registry)){
  const value=JSON.parse(fs.readFileSync(registry));
  assert.equal(value.schemaVersion,1);assert.equal(value.purpose,'HISTORICAL_OUTPUTS_NOT_AUTHORITY');
  for(const e of value.files){
   assert(/^work\/enterprise\/fresh-entry-(implementation|design)\//.test(e.path),'historical output scope');
   assert(/\.(json|tap|log|gz)$/.test(e.path),'authored code cannot be an output');
   assert(!historical.has(e.path),'duplicate historical output');historical.set(e.path,e);
  }
 }
 // These are product-owned output protocols, not a blanket evidence exclusion.
 // Unknown files at evidence/ (including code) always enter the input digest.
 const generated=new Set(['evidence/enterprise','evidence/fresh-release/source.json',
  'evidence/fresh-release/review.json','evidence/fresh-release/prepared.json',
  'evidence/fresh-launch-intent.json','evidence/fresh-launch-registration.json','evidence/fresh-launch-result.json']);
 const outputPolicy=join(root,'config/fresh-output-paths.json');
 if(fs.existsSync(outputPolicy)){
  const value=JSON.parse(fs.readFileSync(outputPolicy));assert.equal(value.schemaVersion,1);assert.equal(value.purpose,'DECLARED_PRODUCT_OUTPUT_PATHS');
  assert.equal(new Set(value.paths).size,value.paths.length,'duplicate output path');
  for(const p of value.paths){
   assert(p==='evidence/run-manifest.json'||/^evidence\/generated\/[a-zA-Z0-9_./-]+$/.test(p),'output path outside product namespace');
   assert(!p.split('/').includes('..')&&!/\.(mjs|cjs|js|py|sh)$/.test(p),'authored executable cannot be a mutable output');
   assert(!p.endsWith('/adapter-trace.json')&&!p.endsWith('/model-smoke.json'),'protected original cannot be mutable');generated.add(p);
  }
 }
 function walk(rel=''){
  for(const n of fs.readdirSync(join(root,rel)).sort()){
   const p=rel?`${rel}/${n}`:n;if(exempt.has(p)||generated.has(p)||/^evidence\/runs\/[^/]+\.log$/.test(p))continue;
   const st=fs.lstatSync(join(root,p));assert(!st.isSymbolicLink(),`authored symlink ${p}`);
   if(historical.has(p)){
    const e=historical.get(p);assert(st.isFile(),'historical output type');
    const raw=fs.readFileSync(join(root,p));assert.equal(raw.length,e.bytes,'historical output length');
    assert.equal(hash(raw),e.sha256,'historical output changed '+p);historical.delete(p);continue;
   }
   if(st.isDirectory())walk(p);else{assert(st.isFile());paths.push(p);}
  }
 }
 // Outputs are deliberately absent from prepared source. Their consumers must
 // demand exact bytes through the evidence read port; absence grants no proof.
 walk();
 const result=snapshot(root,paths);
 return {...result,runtimeDigest:runtimeBinding.digest,digest:hash(JSON.stringify({entries:result.entries,runtimeDigest:runtimeBinding.digest}))};
}
