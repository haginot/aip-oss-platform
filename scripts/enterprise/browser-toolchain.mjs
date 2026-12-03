import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {hash,confined} from './evidence.mjs';
import {executableIdentity} from './bootstrap-executables.mjs';
import {runtimeTree} from '../native-controls/runtime-tree.mjs';

// A reviewed explicit installation, independent of HOME and mutable cache
// discovery. The complete browser distribution includes its libraries/data.
export function browserToolchain(root){
 const raw=fs.readFileSync(join(root,'config/fresh-browser.json')),config=JSON.parse(raw);
 assert.deepEqual(Object.keys(config).sort(),['schemaVersion','purpose','platform','arch','directory','executable','treeSha256'].sort());
 assert.equal(config.schemaVersion,1);assert.equal(config.purpose,'FRESH_BROWSER_INSTALLATION');
 assert.equal(config.platform,process.platform,'unsupported browser platform');assert.equal(config.arch,process.arch,'unsupported browser architecture');
 assert.equal(fs.realpathSync(config.directory),config.directory,'browser installation alias');
 const executable=executableIdentity(confined(config.directory,config.executable));
 const tree=runtimeTree(config.directory);assert.equal(tree.digest,config.treeSha256,'browser installation changed');
 return {schemaVersion:1,purpose:'BOUND_BROWSER_TOOLCHAIN',configSha256:hash(raw),directory:config.directory,treeSha256:tree.digest,executable};
}
