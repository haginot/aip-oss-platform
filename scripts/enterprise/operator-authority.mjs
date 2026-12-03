// Operator-owned readback anchor. This fixed namespace is outside both owned
// model write domains. No caller context/session/root override is accepted.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {hash,confined} from './evidence.mjs';
import {readEngineeringExport} from './engineering-export.mjs';
import {captureEngineeringArtifacts} from './engineering-artifacts.mjs';
import {verifyReleaseSource} from './release-source.mjs';
import {encode,publishExclusive} from './product-transaction.mjs';

export const operatorAuthorityRoot='/Users/haginota/.local/state/aip-takt-recovery/fresh-enterprise-authority-v1';
function ownedRoot(){
 assert.equal(process.platform,'darwin','operator authority platform');
 const st=fs.lstatSync(operatorAuthorityRoot);
 assert(st.isDirectory()&&!st.isSymbolicLink(),'operator authority directory');
 assert.equal(fs.realpathSync(operatorAuthorityRoot),operatorAuthorityRoot,'operator authority alias');
 assert.equal(st.uid,process.getuid(),'operator authority owner');assert.equal(st.mode&0o077,0,'operator authority must be owner-only');
 return operatorAuthorityRoot;
}
export function readOperatorAuthority(sourceManifestSha256){
 assert.equal(arguments.length,1,'operator authority overrides forbidden');assert.match(sourceManifestSha256,/^[a-f0-9]{64}$/);
 const root=ownedRoot(),path=confined(root,sourceManifestSha256+'.json'),st=fs.lstatSync(path);
 assert(st.isFile()&&st.nlink===1&&st.uid===process.getuid()&&(st.mode&0o777)===0o400,'immutable owner-only readback anchor required');
 const raw=fs.readFileSync(path),anchor=JSON.parse(raw);
 assert.deepEqual(Object.keys(anchor).sort(),['schemaVersion','purpose','sourceManifestSha256','exportRoot','exportManifestSha256','origin','reportSha256','verifiedFiles'].sort());
 assert.equal(anchor.schemaVersion,1);assert.equal(anchor.purpose,'INDEPENDENT_LIVE_CENTRAL_READBACK');assert.equal(anchor.sourceManifestSha256,sourceManifestSha256);
 const result=readEngineeringExport(anchor.exportRoot,anchor.exportManifestSha256);
 assert.equal(result.manifest.sourceManifestSha256,sourceManifestSha256);assert.deepEqual(result.manifest.origin,anchor.origin);
 assert.equal(result.manifest.reportSha256,anchor.reportSha256);assert.equal(result.manifest.entries.length,anchor.verifiedFiles);
 assert.deepEqual(fs.readFileSync(path),raw,'operator anchor changed during readback');
 return {...result,exportRoot:fs.realpathSync(anchor.exportRoot),anchorSha256:hash(raw)};
}

// Run ONLY by the operator while the original engineering domain is still
// mounted, after terminal review. It compares raw central bytes independently
// of the archive producer, then publishes a no-clobber fixed-path anchor.
export async function verifyLiveOperatorReadback(exportRoot,expectedSourceManifestSha256){
 assert.equal(arguments.length,2,'readback overrides forbidden');assert.match(expectedSourceManifestSha256,/^[a-f0-9]{64}$/);
 const root=ownedRoot();exportRoot=fs.realpathSync(exportRoot);
 assert(!exportRoot.startsWith(operatorAuthorityRoot+'/'),'archive and anchors must be distinct');
 const manifestRaw=fs.readFileSync(join(exportRoot,'export.json')),result=readEngineeringExport(exportRoot,hash(manifestRaw));
 assert.equal(result.manifest.sourceManifestSha256,expectedSourceManifestSha256,'unexpected reviewed source');
 const origin=result.manifest.origin,manifest=result.source.manifest;
 assert(!exportRoot.startsWith(origin.project+'/'),'export must survive source removal');
 assert.notEqual(fs.statSync(exportRoot).dev,fs.statSync(origin.project).dev,'export must be outside the detachable engineering filesystem');
 verifyReleaseSource(origin.project,manifest.executingRuntime.packageRoot,manifest);
 const actual=await captureEngineeringArtifacts(origin.project,origin.runSlug);
 const archived=JSON.parse(fs.readFileSync(join(exportRoot,'authority.json')));assert.deepEqual(actual.manifest,archived,'archive differs from actual terminal central state');
 for(const [path,raw] of actual.files)assert.deepEqual(fs.readFileSync(confined(exportRoot,path)),raw,'central raw readback differs');
 // No mutable caller value can supply a phase or claim successful completion.
 const anchor={schemaVersion:1,purpose:'INDEPENDENT_LIVE_CENTRAL_READBACK',sourceManifestSha256:expectedSourceManifestSha256,
  exportRoot,exportManifestSha256:hash(manifestRaw),origin,reportSha256:result.manifest.reportSha256,verifiedFiles:result.manifest.entries.length};
 verifyReleaseSource(origin.project,manifest.executingRuntime.packageRoot,manifest);
 assert.deepEqual((await captureEngineeringArtifacts(origin.project,origin.runSlug)).manifest,actual.manifest,'live state changed during independent readback');
 const file=expectedSourceManifestSha256+'.json',bytes=encode(anchor),path=confined(root,file);
 if(fs.existsSync(path)){
  const st=fs.lstatSync(path);assert(st.isFile()&&st.nlink===1&&st.uid===process.getuid(),'readback anchor ownership');
  assert.deepEqual(fs.readFileSync(path),bytes,'existing independent readback differs');
 }else publishExclusive(root,file,bytes);
 fs.chmodSync(join(root,file),0o400);const fd=fs.openSync(join(root,file),'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 const dir=fs.openSync(root,'r');try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
 return readOperatorAuthority(expectedSourceManifestSha256);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{const [mode,a,b,...extra]=process.argv.slice(2);assert(!extra.length);let result;
  if(mode==='read'){assert(a&&!b);result=readOperatorAuthority(a);}
  else if(mode==='verify-live'){assert(a&&b);result=await verifyLiveOperatorReadback(a,b);}
  else throw Error('usage: operator-authority.mjs verify-live EXPORT_ROOT SOURCE_MANIFEST_SHA256 | read SOURCE_MANIFEST_SHA256');
  console.log(JSON.stringify({sourceManifestSha256:result.manifest.sourceManifestSha256,anchorSha256:result.anchorSha256,scope:result.review.att.scope}));
 }catch(error){console.error('operator authority: '+error.message);process.exitCode=1;}
}
