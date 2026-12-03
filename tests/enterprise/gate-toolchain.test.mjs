import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {parse} from 'yaml';
import {validateGateCommand} from '../../scripts/enterprise/gate-command.mjs';
import {gateToolchain,gateEnvironment} from '../../scripts/enterprise/gate-toolchain.mjs';
import {bootstrapExecutables} from '../../scripts/enterprise/bootstrap-executables.mjs';
const root=resolve(import.meta.dirname,'../..');
test('every actual next-workflow command is allowed and unknown or injected commands refuse',()=>{
 const workflow=parse(fs.readFileSync(join(root,'work/enterprise/fresh/enterprise-lifecycle.yaml'),'utf8'));
 let count=0;
 for(const step of workflow.steps)for(const gate of step.quality_gates??[]){
  const [prefix,command]=gate.command.split('scripts/enterprise/gate-launcher.mjs ');
  assert.equal(prefix,process.execPath+' ');validateGateCommand(command.split(' '));count++;
 }
 assert.equal(count,3);
 for(const command of [[],['batch','--override'],['final'],['all','--skip'],['batch;true'],['--context','foreign']])
  assert.throws(()=>validateGateCommand(command),/unknown/);
});
test('actual pinned mise executes pinned Node with owned HOME and no injected owner namespace',t=>{
 const home=fs.mkdtempSync(join(tmpdir(),'gate-home-'));fs.mkdirSync(join(home,'.takt'));
 const isolated=join(home,'project');fs.mkdirSync(join(isolated,'config'),{recursive:true});
 for(const path of ['mise.toml','config/fresh-browser.json'])fs.copyFileSync(join(root,path),join(isolated,path));
 const before={...process.env};t.after(()=>{for(const k of Object.keys(process.env))if(!(k in before))delete process.env[k];Object.assign(process.env,before);fs.rmSync(home,{recursive:true,force:true});});
 process.env.HOME=home;process.env.TAKT_CONFIG_DIR='/must-not-be-used';process.env.TAKT_CENTRAL_OWNER_TOKEN='fixture-not-a-credential';
 process.env.ENTERPRISE_CHROME='/must-not-be-selected';
 const executables=bootstrapExecutables(),toolchain=gateToolchain(isolated,executables),env=gateEnvironment(isolated,executables,toolchain);
 assert.equal(toolchain.schemaVersion,2);
 assert(toolchain.dynamicLibraries.files.some(e=>e.target===toolchain.postgres.postgres.target));
 assert.equal(env.ENTERPRISE_CHROME,toolchain.browser.executable.target);
 const code='console.log(JSON.stringify({node:process.execPath,home:process.env.HOME,keys:Object.keys(process.env).filter(k=>k.startsWith("TAKT_"))}))';
 const child=spawnSync(toolchain.mise.target,['exec','--','node','-e',code],{cwd:isolated,env,encoding:'utf8',timeout:10000});
 assert.equal(child.status,0,child.stderr);assert.deepEqual(JSON.parse(child.stdout),{node:toolchain.node.target,home,keys:[]});
 const changed=structuredClone(toolchain);changed.nodeTree='0'.repeat(64);
 assert.throws(()=>gateEnvironment(isolated,executables,changed),/toolchain contents/);
 const changedLibrary=structuredClone(toolchain);changedLibrary.dynamicLibraries.files.at(-1).sha256='0'.repeat(64);
 assert.throws(()=>gateEnvironment(isolated,executables,changedLibrary),/toolchain contents/);
});
