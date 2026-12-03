// Relocation never authenticates evidence. The expected raw digest comes from
// the already authenticated receipt; the source-bound descriptor selects one
// exact independently reviewed relocation map, with no latest-file fallback.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {EvidenceReadPort,relocationReadLimits} from './retention.mjs';
import {readRetainedFile} from './retained-file.mjs';
import {hash,confined,snapshot} from './evidence.mjs';
function port(root){
 const path=join(root,'work/enterprise/fresh/retention.json');
 if(!fs.existsSync(path))return null;
 const descriptor=JSON.parse(readRetainedFile(confined(root,'work/enterprise/fresh/retention.json'),
  {maxBytes:relocationReadLimits.descriptorBytes,exact:false,label:'relocation descriptor'}));
 assert.equal(descriptor.schemaVersion,1);assert.equal(descriptor.purpose,'REVIEWED_EXACT_EVIDENCE_READ_PORT');
 return new EvidenceReadPort(descriptor.root,descriptor.manifest,descriptor.manifestSha256);
}
export function readExpectedEvidence(root,path,expectedSha256){
 const absolute=confined(root,path);
 if(fs.existsSync(absolute)){
  const raw=fs.readFileSync(absolute);assert.equal(hash(raw),expectedSha256,'changed evidence bytes');return raw;
 }
 const cold=port(root);assert(cold,'missing evidence and no reviewed relocation');
 return cold.read(path,expectedSha256);
}
export function verifyEvidenceTree(root,paths,expected){
 const cold=port(root),local=paths.filter(p=>fs.existsSync(confined(root,p)));
 const names=new Set(snapshot(root,local).entries.map(e=>e.path));
 if(cold)for(const name of cold.entries.keys())if(paths.some(p=>name===p||name.startsWith(p+'/')))names.add(name);
 assert.deepEqual([...names].sort(),expected.entries.map(e=>e.path).sort(),'evidence complete set changed');
 for(const e of expected.entries)assert.equal(readExpectedEvidence(root,e.path,e.sha256).length,e.bytes,'evidence length changed');
 assert.equal(hash(JSON.stringify(expected.entries)),expected.digest,'evidence inventory digest changed');
 return expected;
}
