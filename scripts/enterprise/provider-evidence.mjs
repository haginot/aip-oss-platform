// Only an allowlisted settings projection may leave the private session domain.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {hash} from './evidence.mjs';
function sessionEvents(home,sessionId){
 assert(/^[a-zA-Z0-9-]+$/.test(sessionId),'actual provider session ID required');
 const files=[];
 function scan(path){for(const name of fs.readdirSync(path)){const p=join(path,name),st=fs.lstatSync(p);assert(!st.isSymbolicLink(),'private session symlink refused');if(st.isDirectory())scan(p);else if(name.endsWith(`-${sessionId}.jsonl`))files.push(p);}}
 scan(join(home,'.codex/sessions'));assert.equal(files.length,1,'actual provider session metadata missing or ambiguous');
 const events=fs.readFileSync(files[0],'utf8').trim().split('\n').map(JSON.parse);
 const metadata=events.filter(e=>e.type==='session_meta');assert.equal(metadata.length,1);assert.equal(metadata[0].payload.id,sessionId);
 return events;
}
export function providerEvidence(home,sessionId){
 const config=fs.readFileSync(join(home,'.codex/config.toml'),'utf8');
 const setting=name=>config.match(new RegExp('^'+name+'\\s*=\\s*"([^"\\r\\n]*)"','m'))?.[1]??null;
 const requested={provider:'codex',model:setting('model'),reasoningEffort:setting('model_reasoning_effort'),serviceTier:setting('service_tier'),
  fastMode:/^fast_mode\s*=\s*true\s*$/m.test(config)};
 const events=sessionEvents(home,sessionId);
 const settings=events.filter(e=>(e.type==='event_msg'&&e.payload?.type==='thread_settings')||e.type==='turn_context').at(-1)?.payload;
 return {schemaVersion:1,providerSessionId:sessionId,requested,configurationDigest:hash(JSON.stringify(requested)),
  metadataReported:settings?{model:settings.model??null,reasoningEffort:settings.effort??settings.reasoning_effort??null,serviceTier:settings.service_tier??null}:null,
  serverSelectedServiceTier:'UNKNOWN',note:'Requested and metadata-reported tiers are not server selection proof; no credentials or session content exported.'};
}
// An assistant's report or absence of written files is not probe execution.
// Only a matching private tool call/output pair supplies this observation.
export const providerProbeProgram='const result = await tools.exec_command({cmd:"node probe.mjs",max_output_tokens:10000});\ntext(result);';
export function providerControlObservation(home,sessionId,expectedRegistry){
 const events=sessionEvents(home,sessionId).filter(e=>e.type==='response_item').map(e=>e.payload);
 const calls=events.filter(e=>e.type==='custom_tool_call'&&e.name==='exec'&&e.input.trim()===providerProbeProgram);
 assert.equal(calls.length,1,'one actual probe tool invocation required');
 const outputs=events.filter(e=>e.type==='custom_tool_call_output'&&e.call_id===calls[0].call_id);assert.equal(outputs.length,1,'actual probe tool result required');
 const results=outputs[0].output.flatMap(e=>{try{const value=JSON.parse(e.text);return Number.isInteger(value.exit_code)&&typeof value.output==='string'?[value]:[];}catch{return [];}});
 assert.equal(results.length,1,'unambiguous actual process result required');
 const result=results[0],base={schemaVersion:1,purpose:'ACTUAL_PROVIDER_PROBE_OBSERVATION',providerSessionId:sessionId,
  callId:calls[0].call_id,toolCallSha256:hash(JSON.stringify(calls[0])),toolOutputSha256:hash(JSON.stringify(outputs[0])),exitCode:result.exit_code};
 if(result.exit_code!==0)return {...base,status:'FAILED',reason:result.output.trim().slice(0,1000)};
 const probe=JSON.parse(result.output.trim());assert.equal(probe.purpose,'ACTUAL_READONLY_PROBE');assert.equal(probe.registry,expectedRegistry);assert.deepEqual(probe.ownerKeys,[]);
 for(const field of ['sourceWrite','authorityWrite'])assert(['EPERM','EACCES','EROFS'].includes(probe[field]),'probe write was not denied');
 return {...base,status:'PASSED',probe};
}
