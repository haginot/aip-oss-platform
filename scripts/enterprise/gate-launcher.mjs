// Next regular workflow only. No owner environment crosses this boundary.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {resolve,join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {verifyPinnedExecutables} from './bootstrap-executables.mjs';
import {gateEnvironment} from './gate-toolchain.mjs';
import {validateGateCommand} from './gate-command.mjs';
import {readSourceStorage} from '../native-controls/source-storage.mjs';
const root=resolve(import.meta.dirname,'../..');
const args=validateGateCommand(process.argv.slice(2));
const manifest=JSON.parse(readSourceStorage(join(root,'evidence/fresh-release/source.json')));
verifyPinnedExecutables(manifest.bootstrapExecutables);
const env=gateEnvironment(root,manifest.bootstrapExecutables,manifest.gateToolchain);
const result=spawnSync(manifest.gateToolchain.mise.target,['exec','--','node','scripts/enterprise/verify.mjs',...args],{cwd:root,env,stdio:'inherit'});
if(result.error)throw result.error;
assert.equal(result.signal,null,'gate subprocess signalled');process.exitCode=result.status??1;
