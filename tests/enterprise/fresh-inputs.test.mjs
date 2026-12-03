import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {freshInputs} from '../../scripts/enterprise/fresh-inputs.mjs';
import {hash} from '../../scripts/enterprise/evidence.mjs';
test('historical output is hash-checked but not recursively embedded; unknown proof or code remains input',t=>{
 const root=fs.mkdtempSync(join(tmpdir(),'input-boundary-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const put=(p,v)=>{fs.mkdirSync(join(root,p,'..'),{recursive:true});fs.writeFileSync(join(root,p),v);};
 const name='work/enterprise/fresh-entry-implementation/old.tap',raw='not approval\n';put(name,raw);
 put('config/fresh-historical-outputs.json',JSON.stringify({schemaVersion:1,purpose:'HISTORICAL_OUTPUTS_NOT_AUTHORITY',files:[{path:name,bytes:raw.length,sha256:hash(raw)}]}));
 const runtime={verified:true,digest:hash('fixture')},before=freshInputs(root,runtime);
 assert(!before.entries.some(e=>e.path===name));assert(before.entries.some(e=>e.path==='config/fresh-historical-outputs.json'));
 put('evidence/new-proof.json','{}');assert.notEqual(freshInputs(root,runtime).digest,before.digest);
 put(name,'changed');assert.throws(()=>freshInputs(root,runtime),/historical output/);
});
