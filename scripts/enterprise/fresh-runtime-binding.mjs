import fs from 'node:fs';
import {join} from 'node:path';
import {hash} from './evidence.mjs';
import {describeRuntime} from '../native-controls/describe-runtime.mjs';
import {verifyFreshRuntime} from '../native-controls/fresh-runtime.mjs';
export function currentRuntimeBinding(root){
 const runtimeRoot=fs.realpathSync(join(root,'node_modules/takt'));
 verifyFreshRuntime(runtimeRoot);
 return {verified:true,digest:hash(JSON.stringify(describeRuntime(runtimeRoot)))};
}
