import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {present} from './product-transaction.mjs';

// A pre-provisioned empty output mount contains no enterprise history. Its
// capacity and identity are separately checked by the actual worker. Never
// clean or adopt a directory containing even one unknown entry.
export function assertNoFreshHistory(root){
 assert(!present(join(root,'work/enterprise/progress.json')),'fresh project contains progress/history');
 const path=join(root,'evidence/enterprise');
 if(!present(path))return;
 const st=fs.lstatSync(path);
 assert(st.isDirectory()&&!st.isSymbolicLink()&&fs.realpathSync(path)===path,'fresh output directory alias/type');
 assert.equal(fs.readdirSync(path).length,0,'fresh project contains progress/history');
}
