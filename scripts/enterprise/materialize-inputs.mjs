import assert from 'node:assert/strict';
import {mkdirSync,cpSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {inputs} from './evidence.mjs';
export function materialize(root,target,manifest){
 for(const p of ['work','.takt'])mkdirSync(resolve(target,p),{recursive:true});
 for(const e of manifest.entries){const to=resolve(target,e.path);mkdirSync(dirname(to),{recursive:true});cpSync(resolve(root,e.path),to);}
 assert.deepEqual(inputs(target),manifest,'materialized input mismatch');
}
