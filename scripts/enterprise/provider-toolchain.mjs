// Read the actual managed SDK's selected executable without starting a model.
// This is an executable binding, not a provider response or an approval.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {parse as parseYaml,stringify as stringifyYaml} from 'yaml';
import {GlobalConfigSchema} from '../../node_modules/takt/dist/core/models/index.js';
import {getGlobalConfigPath} from '../../node_modules/takt/dist/infra/config/paths.js';
import {getGlobalTracedSchema} from '../../node_modules/takt/dist/infra/config/traced/tracedConfigSchema.js';
import {setNestedConfigValue,envVarNameFromPath} from '../../node_modules/takt/dist/infra/config/env/config-env-overrides.js';
import {sanitizeConfigValue} from '../../node_modules/takt/dist/infra/config/global/globalConfigLegacyMigration.js';
import {validateCliPath} from '../../node_modules/takt/dist/infra/config/global/cliPathValidator.js';
import {GlobalConfigManager} from '../../node_modules/takt/dist/infra/config/global/globalConfigCore.js';
import {expandOptionalHomePath} from '../../node_modules/takt/dist/infra/config/pathExpansion.js';
import {omitDeprecatedAssistantGherkin,warnDeprecatedAssistantGherkin} from '../../node_modules/takt/dist/infra/config/deprecatedAssistantConfig.js';
import {PROVIDER_OPTIONS_FILE_PREFERRED_ENV_PATHS,assertNoRemovedProviderOptionConfigurationValues,assertNoRemovedProviderOptionEnvironmentVariables} from '../../node_modules/takt/dist/infra/config/providerOptionsContract.js';
import {normalizeConfigProviderReference} from '../../node_modules/takt/dist/infra/config/providerReference.js';
import * as normalizers from '../../node_modules/takt/dist/infra/config/configNormalizers.js';
import {validateProviderModelRequirements} from '../../node_modules/takt/dist/infra/config/providerModelRequirements.js';
import {executableIdentity} from './bootstrap-executables.mjs';
import {dynamicLibraryClosure} from './executable-closure.mjs';
import {runtimeTree} from '../native-controls/runtime-tree.mjs';
import {hash} from './evidence.mjs';

// Use the selected runtime's real traced-config value machinery in memory.
// Its runtime bridge serializes sanitized YAML through a temporary file even
// for a missing config. That transport is incompatible with readonly startup.
// Do not import a second resolver from an ambient installation or warm a cache.
const configRuntime=fs.realpathSync(new URL('../../node_modules/takt',import.meta.url));
const snapshotModule=join(configRuntime,'dist/infra/config/configSnapshot.js');
// 0.76's scoped snapshot is already normalized. Older engineering engines
// have no snapshot API. A cold resolution never fills the runtime load cache.
const getConfigSnapshot=fs.existsSync(snapshotModule)?(await import(pathToFileURL(snapshotModule))).getConfigSnapshot:()=>undefined;
const configRequire=createRequire(join(configRuntime,'package.json'));
const tracedManifest=configRequire.resolve.paths('traced-config').map(p=>join(p,'traced-config/package.json')).find(p=>fs.existsSync(p));
assert(tracedManifest,'selected runtime traced-config dependency missing');
const tracedRoot=dirname(fs.realpathSync(tracedManifest));
const {flattenFileEntries}=await import(pathToFileURL(join(tracedRoot,'dist/utils.js')));
const {resolveSchemaValue}=await import(pathToFileURL(join(tracedRoot,'dist/traced-config-resolution.js')));
const {resolveSchemaEntry,createDefaultSchemaSources}=await import(pathToFileURL(join(tracedRoot,'dist/traced-config-schema.js')));
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const nested=(v,path)=>path.split('.').reduce((v,k)=>record(v)?v[k]:undefined,v);
function readonlyGlobalConfig(){
 const configPath=getGlobalConfigPath();assertNoRemovedProviderOptionEnvironmentVariables();
 let parsedConfig={};
 if(fs.existsSync(configPath)){
  const content=fs.readFileSync(configPath,'utf8');let parsed;
  try{parsed=parseYaml(content);}catch(e){throw Error(e instanceof Error?e.message:String(e));}
  parsedConfig=sanitizeConfigValue(parsed,'config');
 }
 if(parsedConfig!=null&&!record(parsedConfig))throw Error('Configuration error: ~/.takt/config.yaml must be a YAML object.');
 parsedConfig??={};assertNoRemovedProviderOptionConfigurationValues(parsedConfig);
 const schema=getGlobalTracedSchema(),groups=[];
 for(const [key,entry]of Object.entries(schema)){
  let group=groups.find(g=>!Object.keys(g).some(k=>k===key||k.startsWith(key+'.')||key.startsWith(k+'.')));
  if(!group){group={};groups.push(group);}group[key]=entry;
 }
 // Match the bridge's YAML and JSON round trips, including non-finite values.
 const file=Object.keys(parsedConfig).length?parseYaml(stringifyYaml(parsedConfig)):{};
 const entries=[];
 for(const group of groups){
  const values=new Map(flattenFileEntries(file,new Set(Object.keys(group))).map(([k,value])=>[k,{value,source:configPath}]));
  for(const [key,entry]of Object.entries(group)){
   const resolved=resolveSchemaEntry(key,entry,'SCREAMING_SNAKE','kebab',createDefaultSchemaSources({env:false,cli:false}));
   const traced=resolveSchemaValue(resolved,values,new Map(),new Map(),key);
   entries.push([key,traced]);
  }
 }
 const traces=new Map(JSON.parse(JSON.stringify(entries)));
 for(const [key,t]of traces)if(schema[key].format==='json'&&(t.origin==='env'||t.origin==='cli')&&typeof t.value==='string'){
  try{t.value=JSON.parse(t.value);}catch{throw Error(`Invalid JSON override for ${key}`);}
 }
 if(traces.get('provider_options')?.origin==='env')assertNoRemovedProviderOptionConfigurationValues({provider_options:traces.get('provider_options').value});
 const precedence={default:0,global:1,local:2,env:3,cli:4};
 const blocking=path=>{const parts=path.split('.'),descendant=traces.get(path);for(let i=1;i<parts.length;i++){
  const ancestor=traces.get(parts.slice(0,i).join('.'));
  if(ancestor&&['env','cli'].includes(ancestor.origin)&&(!descendant||precedence[ancestor.origin]>precedence[descendant.origin]))return ancestor;
 }};
 const raw={};
 for(const key of Object.keys(schema).sort((a,b)=>a.split('.').length-b.split('.').length)){
  const traced=traces.get(key);if(traced&&traced.origin!=='default'&&!blocking(key))setNestedConfigValue(raw,key,traced.value);
 }
 for(const key of PROVIDER_OPTIONS_FILE_PREFERRED_ENV_PATHS)if(key in schema&&nested(parsedConfig,key)!==undefined)setNestedConfigValue(raw,key,nested(parsedConfig,key));
 const getOrigin=path=>{
  if(PROVIDER_OPTIONS_FILE_PREFERRED_ENV_PATHS.includes(path)&&nested(parsedConfig,path)!==undefined)return 'global';
  const ancestor=blocking(path);if(ancestor)return ancestor.origin;
  for(let p=path;p;p=p.includes('.')?p.slice(0,p.lastIndexOf('.')):''){const t=traces.get(p);if(t&&t.origin!=='default')return t.origin;}
  return 'default';
 };
 const fileWithoutLegacy=omitDeprecatedAssistantGherkin(parsedConfig),rawWithoutLegacy=omitDeprecatedAssistantGherkin(raw);
 if(fileWithoutLegacy.ignored||rawWithoutLegacy.ignored)warnDeprecatedAssistantGherkin();
 for(const [value,isFile]of [[fileWithoutLegacy.config,true],[rawWithoutLegacy.config,false]]){
  const result=GlobalConfigSchema.safeParse(value),issue=result.success?undefined:result.error.issues.find(i=>i.code==='unrecognized_keys');
  if(issue)throw Error(isFile?`Configuration error: invalid ${issue.path.join('.')} in ${configPath}: ${issue.message??'Invalid configuration value'}`:issue.message);
 }
 const parsed=GlobalConfigSchema.parse(rawWithoutLegacy.config);
 const provider=normalizeConfigProviderReference(parsed.provider,parsed.model,parsed.provider_options,{getOrigin});
 // Preserve validation performed by the runtime's normalization, including
 // errors unrelated to codex_cli_path. Parsing just that field is insufficient.
 normalizers.normalizeAutoRoutingConfig(parsed.auto_routing);
 for(const key of ['worktree_dir','codex_cli_path','claude_cli_path','cursor_cli_path','copilot_cli_path','kiro_cli_path','devin_cli_path','bookmarks_file','workflow_categories_file'])expandOptionalHomePath(parsed[key]);
 normalizers.normalizeRateLimitFallback(parsed.rate_limit_fallback);
 normalizers.normalizeProviderProfiles(parsed.provider_profiles);
 normalizers.normalizeRuntime(parsed.runtime);
 normalizers.normalizeWorkflowOverrides(parsed.workflow_overrides);
 normalizers.normalizePipelineConfig(parsed.pipeline);
 normalizers.normalizeAssistantConfig(parsed.assistant);
 normalizers.normalizeTaktProviders(parsed.takt_providers);
 normalizers.normalizePersonaProviders(parsed.persona_providers);
 normalizers.normalizeProviderRouting(parsed.provider_routing);
 validateProviderModelRequirements(provider.provider,provider.model);
 return expandOptionalHomePath(parsed.codex_cli_path);
}
export function resolveReadonlyCodexCliPath(){
 const envPath=process.env[envVarNameFromPath('codex_cli_path')];
 if(envPath!==undefined)return validateCliPath(envPath,'TAKT_CODEX_CLI_PATH');
 const snapshot=getConfigSnapshot();
 // Preserve an already selected runtime config without calling load(). Cold
 // startup still uses the pure path; it does not need a warmed runtime cache.
 const cached=GlobalConfigManager.getInstance().cachedConfig;
 const selected=snapshot!==undefined?snapshot.global.codexCliPath:cached!==null?cached.codexCliPath:readonlyGlobalConfig();
 return selected===undefined?undefined:validateCliPath(selected,'codex_cli_path');
}

const inside=(root,path)=>path.startsWith(root+'/');
function sdkEntry(directory){
 const path=join(directory,'node_modules/@openai/codex-sdk/package.json');
 const manifest=JSON.parse(fs.readFileSync(path));
 assert.equal(manifest.name,'@openai/codex-sdk');
 // Explicitly supported installed export shape. Unknown conditional resolution
 // must receive review rather than silently choosing a different SDK entry.
 assert.deepEqual(Object.keys(manifest.exports).sort(),['.']);
 assert.deepEqual(Object.keys(manifest.exports['.']).sort(),['import','types']);
 const entry=fs.realpathSync(resolve(dirname(path),manifest.exports['.'].import));
 assert(inside(directory,entry),'provider SDK entry escapes managed generation');
 return {path:entry,version:manifest.version,sha256:hash(fs.readFileSync(entry))};
}
export function providerToolchain(runtime){
 assert.equal(process.platform,'darwin','reviewed provider executable closure requires Darwin');
 const managed=runtime.managedCodex;assert(managed,'managed provider runtime required');
 const directory=fs.realpathSync(managed.directory);
 assert.deepEqual(runtimeTree(directory),managed.manifest,'provider SDK changed before resolution');
 const entry=sdkEntry(directory),require=createRequire(entry.path);
 const {Codex}=require(entry.path);
 const override=resolveReadonlyCodexCliPath();
 // The installed SDK constructor resolves its native package but does not
 // launch a subprocess, create a thread or read private provider sessions.
 const selected=new Codex(override?{codexPathOverride:override}:{}).exec;
 assert(selected&&typeof selected.executablePath==='string'&&Array.isArray(selected.pathDirs),'unsupported provider SDK resolver layout');
 const executable=executableIdentity(selected.executablePath);
 const pathDirectories=selected.pathDirs.map(path=>{
  const target=fs.realpathSync(path);assert(inside(directory,target),'provider PATH escapes managed generation');
  return {path,target,mode:fs.statSync(target).mode&0o7777,manifest:runtimeTree(target)};
 });
 assert.equal(new Set(pathDirectories.map(p=>p.target)).size,pathDirectories.length,'duplicate provider PATH');
 const executables=[executable.target];
 for(const p of pathDirectories)for(const e of p.manifest.entries){
  const path=join(p.target,e.path),st=fs.statSync(path);
  if(st.isFile()&&(st.mode&0o111))executables.push(fs.realpathSync(path));
 }
 const dynamicLibraries=dynamicLibraryClosure([...new Set(executables)]);
 assert.deepEqual(runtimeTree(directory),managed.manifest,'provider SDK changed during resolution');
 assert.equal(resolveReadonlyCodexCliPath(),override,'provider CLI selection changed during resolution');
 assert.deepEqual(executableIdentity(selected.executablePath),executable,'provider executable changed during resolution');
 return {schemaVersion:1,purpose:'FRESH_SELECTED_PROVIDER_EXECUTABLES',managedDirectory:directory,
  sdk:entry,selection:override?'configured-override':'managed-default',executable,pathDirectories,dynamicLibraries};
}
export function verifyProviderToolchain(expected,runtime){
 assert.equal(expected?.schemaVersion,1,'selected provider executable binding missing');
 assert.equal(expected.purpose,'FRESH_SELECTED_PROVIDER_EXECUTABLES');
 const actual=providerToolchain(runtime),old=expected.managedDirectory,next=actual.managedDirectory;
 // Only paths within the independently verified identical SDK may relocate.
 // An external configured executable and its library paths remain exact.
 const normalize=value=>typeof value==='string'?(value===next?old:value.startsWith(next+'/')?old+value.slice(next.length):value):
  Array.isArray(value)?value.map(normalize):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([k,v])=>[k,normalize(v)])):value;
 assert.deepEqual(normalize(actual),expected,'selected provider executable, PATH or libraries changed');
 return actual;
}
