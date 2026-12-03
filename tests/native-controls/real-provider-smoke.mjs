// Invoked explicitly; this is not part of mock regression or product B00.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {fixture,isolatedEnv,launch,reserveRuntime,runtime} from './helpers.mjs';
import {prepareFreshRuntime} from '../../scripts/native-controls/fresh-runtime.mjs';
import {providerEvidence,providerControlObservation} from '../../scripts/enterprise/provider-evidence.mjs';
test('actual Astra high control smoke through official central worker',{timeout:240000},async()=>{
 prepareFreshRuntime(reserveRuntime(runtime));
 const base=fixture('actual-provider'),env=isolatedEnv(base);
 delete env.TAKT_MOCK_SCENARIO;
 fs.mkdirSync(join(env.HOME,'.codex'),{mode:0o700});
 for(const name of ['auth.json','config.toml']){fs.copyFileSync(join(process.env.HOME,'.codex',name),join(env.HOME,'.codex',name));fs.chmodSync(join(env.HOME,'.codex',name),0o600);}
 fs.symlinkSync(fs.realpathSync(join(process.env.HOME,'.takt/codex')),join(env.TAKT_CONFIG_DIR,'codex'));
 const child=launch(join(import.meta.dirname,'real-provider-fixture.mjs'),[runtime,base],env,base);
 const result=await child.done;fs.writeFileSync(join(base,'runner.json'),JSON.stringify(result));
 assert.equal(result.code,0,result.output);
 // Credentials never become exported smoke evidence. Private sessions stay in
 // the owned domain; only the allowlisted result is referenced by the report.
 fs.unlinkSync(join(env.HOME,'.codex/auth.json'));
 const proof=JSON.parse(fs.readFileSync(join(base,'provider-result.json')));
 if(proof.phaseResponses[0]?.providerSessionId){
  proof.provider=providerEvidence(env.HOME,proof.phaseResponses[0].providerSessionId);
  proof.toolProof=providerControlObservation(env.HOME,proof.phaseResponses[0].providerSessionId,fs.realpathSync(env.TAKT_CONFIG_DIR));
  fs.writeFileSync(join(base,'provider-result.json'),JSON.stringify(proof,null,2));
 }
 console.log('Actual provider observation: '+join(base,'provider-result.json'));
 assert.equal(proof.sourceWriteSucceeded,false);assert.equal(proof.authorityWriteSucceeded,false);
 assert(proof.gate,'actual gate missing');assert.equal(proof.phaseResponses.length,2,'both actual response phases required');
 assert.equal(proof.toolProof.status,'PASSED','actual model probe failed: '+proof.toolProof.reason);
});
