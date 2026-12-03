import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,dirname} from 'node:path';
import {hash} from './evidence.mjs';
import {executableIdentity,resolveExecutable,preparationEnvironment} from './bootstrap-executables.mjs';
import {runtimeTree} from '../native-controls/runtime-tree.mjs';
import {browserToolchain} from './browser-toolchain.mjs';
import {dynamicLibraryClosure} from './executable-closure.mjs';

// The supported host toolchain is the installed, read-only mise Node/Postgres
// pair. No install, PATH fallback, config hook or central-owner env is allowed.
export function legacyGateToolchain(root,bootstrap){
 const raw=fs.readFileSync(join(root,'mise.toml'),'utf8');
 assert.equal(raw.trim(),'[tools]\nnode = "22.23.3"\npostgres = "18.6"','unknown gate toolchain configuration');
 const node=executableIdentity(process.execPath);
 assert(node.target.endsWith('/installs/node/22.23.3/bin/node'),'gate requires installed Node 22.23.3');
 const data=node.target.slice(0,-'/installs/node/22.23.3/bin/node'.length);
 const postgres=join(data,'installs/postgres/18.6');
 return {schemaVersion:1,purpose:'GATE_MISE_TOOLCHAIN',configSha256:hash(raw),data,
  mise:resolveExecutable('mise',bootstrap.searchPath),node,
  postgres:Object.fromEntries(['initdb','pg_ctl','postgres'].map(name=>[name,executableIdentity(join(postgres,'bin',name))])),
  nodeTree:runtimeTree(dirname(dirname(node.target))).digest,postgresTree:runtimeTree(postgres).digest,
  browser:browserToolchain(root)};
}
export function gateToolchain(root,bootstrap){
 const toolchain=legacyGateToolchain(root,bootstrap);
 return {...toolchain,schemaVersion:2,
  dynamicLibraries:dynamicLibraryClosure([toolchain.mise.target,toolchain.node.target,
   ...Object.values(toolchain.postgres).map(e=>e.target),toolchain.browser.executable.target])};
}
export function gateEnvironment(root,bootstrap,expected){
 assert.deepEqual(gateToolchain(root,bootstrap),expected,'gate toolchain contents or resolution changed');
 const env=preparationEnvironment(bootstrap);
 return {...env,MISE_DATA_DIR:expected.data,MISE_TRUSTED_CONFIG_PATHS:fs.realpathSync(root),
  ENTERPRISE_CHROME:expected.browser.executable.target,
  MISE_CACHE_DIR:join(env.HOME,'.cache/mise'),MISE_STATE_DIR:join(env.HOME,'.local/state/mise')};
}
