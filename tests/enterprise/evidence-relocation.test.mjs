import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {hash,snapshot,parseTap,validateRunEvidence} from '../../scripts/enterprise/evidence.mjs';
import {storeBlob,EvidenceReadPort} from '../../scripts/enterprise/retention.mjs';
import {readExpectedEvidence} from '../../scripts/enterprise/evidence-read-port.mjs';
const fixture=t=>{const root=fs.mkdtempSync(join(tmpdir(),'relocation-bound-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;};
const writeMap=(root,entries)=>{const raw=JSON.stringify({schemaVersion:1,purpose:'EXACT_EVIDENCE_RELOCATION',entries});fs.writeFileSync(join(root,'map.json'),raw);return hash(raw);};
test('relocation rejects ambiguous paths and invalid extents before opening any payload',async t=>{
 for(const [label,change] of [
  ['dot original',e=>e.original='old/./result'],['empty component',e=>e.original='old//result'],
  ['backslash',e=>e.original='old\\result'],['payload alias',e=>e.path='objects/./payload'],
  ['unsafe raw extent',e=>e.bytes=Number.MAX_SAFE_INTEGER],['fractional extent',e=>e.bytes=1.5],
  ['missing compressed extent',e=>{e.compressedSha256='b'.repeat(64);}],
  ['missing compressed digest',e=>{e.compressedBytes=10;}],
  ['oversized compressed extent',e=>{e.compressedSha256='b'.repeat(64);e.compressedBytes=128*1024**2+1;}],
  ['invalid raw digest',e=>e.sha256='not-a-digest'],
 ])await t.test(label,t=>{
  const root=fixture(t),entry={original:'old/result',path:'objects/payload',bytes:4,sha256:hash('data')};change(entry);
  const digest=writeMap(root,[entry]);assert.throws(()=>new EvidenceReadPort(root,'map.json',digest));
  assert.deepEqual(fs.readdirSync(root),['map.json']);
 });
});
test('relocation rejects conflicting descriptions of one stored object but allows exact deduplication',t=>{
 const root=fixture(t),raw=Buffer.from('shared'),ref=storeBlob(root,raw,4096);
 let digest=writeMap(root,[{original:'old/a',...ref},{original:'old/b',...ref}]);
 const port=new EvidenceReadPort(root,'map.json',digest);assert.deepEqual(port.read('old/b',hash(raw)),raw);
 digest=writeMap(root,[{original:'old/a',...ref},{original:'old/b',...ref,bytes:ref.bytes+1}]);
 assert.throws(()=>new EvidenceReadPort(root,'map.json',digest),/conflicting/);
});
test('relocation manifests must be independent bounded regular files',async t=>{
 for(const kind of ['hardlink','oversize'])await t.test(kind,t=>{
  const root=fixture(t),digest=writeMap(root,[]),p=join(root,'map.json');
  if(kind==='hardlink')fs.linkSync(p,join(root,'alias'));else fs.truncateSync(p,16*1024**2+1);
  // Do not read/hash the oversized sparse file to derive the expected digest.
  assert.throws(()=>new EvidenceReadPort(root,'map.json',digest),kind==='hardlink'?/independent regular/:/reservation/);
 });
});
test('the connected relocation descriptor is bounded before JSON parsing',t=>{
 const root=fixture(t),dir=join(root,'work/enterprise/fresh');fs.mkdirSync(dir,{recursive:true});
 const path=join(dir,'retention.json');fs.writeFileSync(path,'{}');fs.truncateSync(path,64*1024+1);
 assert.throws(()=>readExpectedEvidence(root,'evidence/missing',hash('data')),/reservation/);
});
test('connected cold lookup rejects an independent-file violation without changing evidence',t=>{
 const root=fixture(t),cold=join(root,'cold'),dir=join(root,'work/enterprise/fresh');fs.mkdirSync(cold);fs.mkdirSync(dir,{recursive:true});
 const raw=Buffer.from('retained history'),ref=storeBlob(cold,raw,4096);
 const digest=writeMap(cold,[{original:'evidence/missing',...ref}]);
 const descriptor=JSON.stringify({schemaVersion:1,purpose:'REVIEWED_EXACT_EVIDENCE_READ_PORT',root:cold,manifest:'map.json',manifestSha256:digest});
 const path=join(dir,'retention.json');fs.writeFileSync(path,descriptor);
 assert.deepEqual(readExpectedEvidence(root,'evidence/missing',hash(raw)),raw);
 const before=snapshot(root,['cold','work']);fs.linkSync(path,join(root,'descriptor-alias'));
 assert.throws(()=>readExpectedEvidence(root,'evidence/missing',hash(raw)),/independent regular/);
 assert.deepEqual(snapshot(root,['cold','work']),before);
});
test('gzip readback refuses expansion beyond its declared raw extent',t=>{
 const root=fixture(t),raw=Buffer.alloc(16384,65),ref=storeBlob(root,raw,4096);
 const digest=writeMap(root,[{original:'old/result',...ref,bytes:1}]);
 const before=snapshot(root,['objects','map.json']);
 assert.throws(()=>new EvidenceReadPort(root,'map.json',digest).read('old/result',hash(raw)),/larger than/);
 assert.deepEqual(snapshot(root,['objects','map.json']),before);
});
test('authenticated receipt resolves exact compressed outputs and rejects tampering and added artifacts',t=>{
 const base=fs.mkdtempSync(join(tmpdir(),'evidence-read-port-'));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const root=join(base,'project'),cold=join(base,'cold');fs.mkdirSync(root);fs.mkdirSync(cold);
 const put=(path,raw)=>{fs.mkdirSync(join(root,path,'..'),{recursive:true});fs.writeFileSync(join(root,path),raw);};
 const stdout='TAP version 13\nok 1 - actual assertion\n1..1\n# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n';
 put('evidence/run/stdout',stdout);put('evidence/run/stderr','');put('evidence/run/output/result.json','{"actual":42}');
 const suite={id:'relocation-test',command:['node','actual-test'],requiredAssertions:['actual assertion']};
 const receipt={id:suite.id,definitionHash:hash(JSON.stringify(suite)),exitCode:0,signal:null,argv:suite.command,finishedAt:'end',startedAt:'start',cwd:root,runtime:'fixture',inputsAfter:'inputs',stdout:'evidence/run/stdout',stderr:'evidence/run/stderr',stdoutHash:hash(stdout),stderrHash:hash(''),tap:parseTap(stdout,suite.requiredAssertions),outputDirectory:'evidence/run/output',outputs:snapshot(root,['evidence/run/output'])};
 const run={status:'passed',inputs:{digest:'inputs'},suites:[receipt]};validateRunEvidence(root,run,[suite]);
 const entries=['evidence/run/stdout','evidence/run/stderr','evidence/run/output/result.json'].map(original=>({original,...storeBlob(cold,fs.readFileSync(join(root,original)),4096)}));
 const manifest=JSON.stringify({schemaVersion:1,purpose:'EXACT_EVIDENCE_RELOCATION',entries});fs.writeFileSync(join(cold,'manifest.json'),manifest);
 put('work/enterprise/fresh/retention.json',JSON.stringify({schemaVersion:1,purpose:'REVIEWED_EXACT_EVIDENCE_READ_PORT',root:cold,manifest:'manifest.json',manifestSha256:hash(manifest)}));
 fs.rmSync(join(root,'evidence/run'),{recursive:true});validateRunEvidence(root,run,[suite]);
 put('evidence/run/output/extra','unexpected');assert.throws(()=>validateRunEvidence(root,run,[suite]),/complete set/);fs.rmSync(join(root,'evidence/run'),{recursive:true});
 const blob=join(cold,entries[0].path),raw=fs.readFileSync(blob);fs.chmodSync(blob,0o600);fs.writeFileSync(blob,'changed');assert.throws(()=>validateRunEvidence(root,run,[suite]),/archive bytes/);fs.writeFileSync(blob,raw);
 fs.writeFileSync(join(cold,'manifest.json'),manifest+' ');assert.throws(()=>validateRunEvidence(root,run,[suite]),/manifest changed/);
});
