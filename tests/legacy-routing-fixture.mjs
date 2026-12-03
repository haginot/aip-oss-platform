// Explicit historical test inputs. Never imported by preparation or a runner.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
const source=resolve(import.meta.dirname,'..');
const hash=b=>createHash('sha256').update(b).digest('hex');
export function historicalRoutingBytes(name){
 const base=join(source,'tests/fixtures/legacy-routing');
 const manifest=JSON.parse(fs.readFileSync(join(base,'manifest.json')));
 assert.equal(manifest.purpose,'HISTORICAL_ROUTING_TEST_INPUTS_NOT_AUTHORITY');
 const entry=manifest.files.find(e=>e.path===name);assert(entry,'unknown historical routing file');
 const raw=fs.readFileSync(join(base,name));assert.equal(raw.length,entry.bytes);assert.equal(hash(raw),entry.sha256);
 return raw;
}
export function legacyRoutingFixture(){
 const root=fs.mkdtempSync(join(tmpdir(),'legacy-routing-'));
 fs.mkdirSync(join(root,'.takt/workflows'),{recursive:true});
 for(const name of ['runtime.yaml','tasks.yaml'])fs.writeFileSync(join(root,'.takt',name),historicalRoutingBytes(name));
 fs.copyFileSync(join(source,'.takt/workflows/platform-lifecycle.yaml'),join(root,'.takt/workflows/platform-lifecycle.yaml'));
 return root;
}
