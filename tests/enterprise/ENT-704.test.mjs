import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync,copyFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {readProject,components,licenseFindings,sbom} from '../../scripts/enterprise/sbom.mjs';
import {scanSecrets,collectAudits} from '../../scripts/release/supply-chain.mjs';
import {readRegisters,deploymentReadiness} from '../../scripts/enterprise/deployment-check.mjs';
import {lifecycleDefinitions,reloadLifecycleDefinitions} from '../../src/enterprise/lifecycle.mjs';
import {definitionFor,lifecycleEnvironment,create,read,walk,rejects,CREATOR} from './lifecycle-harness.mjs';

// ENT-704: supply chain, clean bootstrap, definition upgrade/rollback, company-specific
// legal settings that are never presented as guarantees, and deployment prerequisites.
const root=new URL('../../',import.meta.url),rootPath=root.pathname;
const definitionsDir=join(rootPath,'config/enterprise/lifecycles');
const ids=()=>[...lifecycleDefinitions.keys()];
const scratch=name=>mkdtempSync(join(tmpdir(),`ent704-${name}-`));
// A copy of the definition directory with optional replacements and archived versions.
function definitionTree(changes={},archive={}){
 const dir=scratch('definitions');
 for(const name of readdirSync(definitionsDir).filter(n=>n.endsWith('.json')))copyFileSync(join(definitionsDir,name),join(dir,name));
 for(const [name,body] of Object.entries(changes))writeFileSync(join(dir,name),typeof body==='string'?body:JSON.stringify(body));
 if(Object.keys(archive).length){mkdirSync(join(dir,'archive'));for(const [name,body] of Object.entries(archive))writeFileSync(join(dir,'archive',name),JSON.stringify(body));}
 return pathToFileURL(dir+'/');
}
const confirmedRegisters=()=>{const r=readRegisters(root);
 return {prerequisites:{...r.prerequisites,prerequisites:r.prerequisites.prerequisites.map(p=>({...p,status:'VERIFIED',verifiedBy:'synthetic-deployment-owner',verifiedAt:'2026-12-01T00:00:00Z',evidence:'synthetic://deployment/'+p.id}))},
  policy:{...r.policy,policies:r.policy.policies.map(e=>({...e,status:'CONFIRMED',confirmedBy:'synthetic-confirmer',confirmedAt:'2026-12-01T00:00:00Z',basis:'synthetic://policy/'+e.issueId}))}};};

test('ENT-704 supply chain, upgrades and deployment prerequisites',async t=>{
 const original=JSON.parse(readFileSync(join(definitionsDir,'ENT-801.json'),'utf8'));
 try{
  await t.test('ENT-704 AC-01 clean bootstrap, SBOM, licenses, vulnerabilities, secret scan and upgrade/rollback',async t=>{
   await t.test('clean bootstrap applies every migration to an empty cluster and completes a case',async()=>{
    // Core migrations are applied by the bootstrap; optional modules by their own seeder.
    const source=f=>readFileSync(new URL(f,root),'utf8'),core=source('scripts/foundation/runtime.mjs')+source('scripts/enterprise/fixture-bootstrap.mjs');
    const modules={'008-enterprise-invoice.sql':'scripts/enterprise/invoice-seed.mjs','002-search-projection.sql':'tests/release/operations.test.mjs'};
    for(const m of readdirSync(new URL('migrations/',root)).filter(n=>n.endsWith('.sql')&&!n.includes('-down')))assert.ok(modules[m]?source(modules[m]).includes(m):core.includes(m),`migration ${m} is applied by neither the bootstrap nor its module seeder`);
    const env=await lifecycleEnvironment(definitionFor('ENT-801'));
    try{const id=await create(env);assert.equal((await walk(env,id)).status,'COMPLETED');assert.equal((await env.f.owner.query('SELECT count(*)::int AS n FROM enterprise_lifecycle')).rows[0].n,1);}finally{await env.close();}
   });
   await t.test('the committed SBOM equals the one generated from the current lockfile',async()=>{
    const project=readProject(root),generated=sbom(project,{});
    assert.deepEqual(JSON.parse(readFileSync(new URL('evidence/supply-chain/sbom.cdx.json',root),'utf8')),generated);
    assert.equal(generated.components.length,Object.keys(project.lock.packages).length-1);
    const runtime=generated.components.filter(c=>c.scope==='required');assert.ok(runtime.some(c=>c.name==='pg'));
    for(const c of runtime){assert.match(c.purl,/^pkg:npm\//);assert.equal(c.hashes?.[0]?.alg,'SHA-512',c.name);}
    const refs=new Set(['root',...generated.components.map(c=>c['bom-ref'])]);for(const d of generated.dependencies)for(const x of d.dependsOn)assert.ok(refs.has(x),x);
    t.diagnostic(`sbom components=${generated.components.length} runtime=${runtime.length}`);
   });
   await t.test('runtime licenses are allowed and every component declares a license',()=>{assert.deepEqual(licenseFindings(components(readProject(root).lock)),[]);});
   await t.test('the registry audit reports no known vulnerability for all and runtime dependencies',()=>{
    const out=scratch('audit');collectAudits(out,readProject(root).lock);
    for(const scope of ['all','runtime']){const r=JSON.parse(readFileSync(join(out,`audit-${scope}.json`),'utf8'));assert.equal(r.failure,null,scope);assert.equal(r.metadata.vulnerabilities.total,0,scope);}
   });
   await t.test('the repository contains no credential-shaped content and the scanner detects planted ones',()=>{
    assert.deepEqual(scanSecrets(rootPath).filter(f=>!f.path.includes('/evidence/')&&!f.path.includes('/.takt/')),[]);
    const dir=scratch('secret');writeFileSync(join(dir,'leak.txt'),'AKIA'+'ABCDEFGHIJKLMNOP');writeFileSync(join(dir,'.env'),'TOKEN=x');
    assert.deepEqual(scanSecrets(dir).map(f=>f.rule).sort(),['aws-key','environment-file']);
   });
   await t.test('an upgraded definition applies to new cases while existing cases keep their version',async()=>{
    const env=await lifecycleEnvironment(definitionFor('ENT-801'));
    try{
     const before=await create(env);await walk(env,before,{until:'approval'});
     reloadLifecycleDefinitions(definitionTree({'ENT-801.json':{...original,version:'1.1.0',title:original.title+'（改訂版）'}},{[`ENT-801@${original.version}.json`]:original}));
     const after=await create(env);assert.equal((await read(env,after)).version,'1.1.0');assert.equal((await read(env,before)).version,original.version);
     assert.equal((await walk(env,before)).status,'COMPLETED');assert.equal((await walk(env,after)).status,'COMPLETED');
    }finally{reloadLifecycleDefinitions();await env.close();}
   });
  });
  await t.test('ENT-704 AC-02 legal, labour and disclosure rules are company-specific templates with named confirmers',async()=>{
   const {policy}=readRegisters(root),byId=new Map(policy.policies.map(e=>[e.issueId,e]));
   assert.equal(policy.legalGuarantee,false);assert.match(policy.statement,/法的保証ではない/);
   for(const id of ids())assert.ok(policy.policies.some(e=>e.definition===id),`no company policy for ${id}`);
   for(const e of policy.policies){assert.equal(e.status,'UNCONFIRMED_TEMPLATE',e.issueId);assert.ok(e.rules.some(r=>r.kind==='retention'&&r.confirmer),e.issueId);}
   for(const [issue,kind] of [['ENT-405','labour'],['ENT-404','labour'],['ENT-304','disclosure'],['ENT-801','disclosure'],['ENT-1205','tax'],['ENT-1803','privacy']])assert.ok(byId.get(issue).rules.some(r=>r.kind===kind),`${issue} ${kind}`);
   const env=await lifecycleEnvironment(definitionFor('ENT-801'));
   try{const {definitions}=await env.f.call(CREATOR,'lifecycleDefinitions',{});assert.equal(definitions.length,ids().length);
    for(const d of definitions){assert.equal(d.companyPolicy.status,'UNCONFIRMED_TEMPLATE',d.issueId);assert.equal(d.companyPolicy.legalGuarantee,false);assert.ok(d.companyPolicy.rules.length>=1);}
   }finally{await env.close();}
  });
  await t.test('ENT-704 AC-03 SSO, connections, keys, real data and production RPO/RTO are recorded as unverified prerequisites',()=>{
   const registers=readRegisters(root),doc=readFileSync(new URL('docs/DEPLOYMENT_PREREQUISITES.md',root),'utf8');
   const expected=['sso','connections','keys','real-data','rpo-rto','company-policy'];
   assert.deepEqual(registers.prerequisites.prerequisites.map(p=>p.id),expected);
   for(const p of registers.prerequisites.prerequisites){assert.equal(p.status,'NOT_VERIFIED',p.id);assert.ok(p.owner&&p.requirement&&p.verifiedHere,p.id);assert.ok(doc.includes('`'+p.id+'`'),p.id);}
   const result=deploymentReadiness(registers,ids());assert.equal(result.ready,false);assert.deepEqual(result.problems,[]);
   assert.deepEqual(result.blockers.filter(b=>b.prerequisite).map(b=>b.prerequisite),expected);assert.equal(result.blockers.filter(b=>b.policy).length,ids().length);
   const cli=spawnSync(process.execPath,['scripts/enterprise/deployment-check.mjs'],{cwd:rootPath,encoding:'utf8'});assert.equal(cli.status,1);assert.equal(JSON.parse(cli.stdout).ready,false);
  });
  await t.test('positive ENT-704 readiness passes only when every prerequisite and policy carries evidence',()=>{
   const result=deploymentReadiness(confirmedRegisters(),ids());assert.deepEqual(result,{ready:true,blockers:[],problems:[]});
  });
  await t.test('negative-authorization ENT-704 self-declared verification, unconfirmed guarantees and prohibited licenses are refused',()=>{
   const r=confirmedRegisters();
   const noEvidence={...r,prerequisites:{...r.prerequisites,prerequisites:r.prerequisites.prerequisites.map((p,i)=>i===0?{...p,evidence:''}:p)}};
   assert.deepEqual(deploymentReadiness(noEvidence,ids()).problems,[{prerequisite:'sso',problem:'verified-without-evidence'}]);
   const noBasis={...r,policy:{...r.policy,policies:r.policy.policies.map((e,i)=>i===0?{...e,confirmedBy:''}:e)}};
   assert.equal(deploymentReadiness(noBasis,ids()).problems[0].problem,'confirmed-without-basis');
   assert.ok(deploymentReadiness({...r,policy:{...r.policy,legalGuarantee:true}},ids()).problems.some(p=>p.problem==='presented-as-legal-guarantee'));
   assert.ok(deploymentReadiness({...r,policy:{...r.policy,policies:r.policy.policies.slice(1)}},ids()).problems.some(p=>p.problem==='definition-without-company-policy'));
   const lock=readProject(root).lock,gpl=structuredClone(lock);gpl.packages['node_modules/pg'].license='GPL-3.0';
   assert.deepEqual(licenseFindings(components(gpl)).map(f=>f.problem),['runtime-license-not-allowed']);
   const dev=structuredClone(lock);delete dev.packages['node_modules/pg'].integrity;assert.deepEqual(licenseFindings(components(dev)).map(f=>f.problem),['runtime-integrity-missing']);
  });
  await t.test('persistence ENT-704 cases keep their definition version across upgrade, restart and rollback',async()=>{
   const env=await lifecycleEnvironment(definitionFor('ENT-801'));const upgraded={...original,version:'1.1.0',title:original.title+'（改訂版）'};
   try{
    const v1=await create(env);await walk(env,v1,{until:'approval'});
    reloadLifecycleDefinitions(definitionTree({'ENT-801.json':upgraded},{[`ENT-801@${original.version}.json`]:original}));env.restart();
    const v2=await create(env);await walk(env,v2,{until:'approval'});
    // Rollback: the previous version is current again, the upgraded one is archived.
    reloadLifecycleDefinitions(definitionTree({},{[`ENT-801@1.1.0.json`]:upgraded}));env.restart();
    const back=await create(env);
    assert.deepEqual(await Promise.all([v1,v2,back].map(async id=>(await read(env,id)).version)),[original.version,'1.1.0',original.version]);
    for(const id of [v1,v2,back])assert.equal((await walk(env,id)).status,'COMPLETED');
    const {items}=await env.f.call('manager','lifecycleList',{definition:original.id,purpose:original.governance.purpose});
    assert.deepEqual(new Set(items.filter(i=>[v1,v2,back].includes(i.id)).map(i=>i.version)),new Set([original.version,'1.1.0']));
   }finally{reloadLifecycleDefinitions();await env.close();}
  });
  await t.test('failure-recovery ENT-704 a broken upgrade is rejected whole and an in-place edit is detected until reverted',async()=>{
   const env=await lifecycleEnvironment(definitionFor('ENT-801'));
   try{
    const id=await create(env),before=ids().length;
    assert.throws(()=>reloadLifecycleDefinitions(definitionTree({'ENT-801.json':'{"broken":'})),/invalid lifecycle definition ENT-801.json/);
    assert.throws(()=>reloadLifecycleDefinitions(definitionTree({},{[`ENT-801@${original.version}.json`]:{...original,title:'改変'}})),/differs from the current file/);
    assert.equal(ids().length,before);assert.equal((await read(env,id)).version,original.version);
    reloadLifecycleDefinitions(definitionTree({'ENT-801.json':{...original,title:original.title+'（版番号なしの改変）'}}));
    await rejects(read(env,id),'INCONSISTENT_STATE');
    reloadLifecycleDefinitions();assert.equal((await walk(env,id)).status,'COMPLETED');
   }finally{reloadLifecycleDefinitions();await env.close();}
  });
 }finally{reloadLifecycleDefinitions();}
});
