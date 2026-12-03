// Explicit offline public-evidence readback. Never consults the old journal or
// original absolute paths, and never grants launch, continuation or retirement.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {readRetainedFile} from './retained-file.mjs';
import {readQuotaArchive,quotaArchiveLimits} from './quota-archive.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex'),encode=v=>Buffer.from(JSON.stringify(v)+'\n');
const exact=(v,keys)=>assert.deepEqual(Object.keys(v).sort(),keys.sort(),'terminal readback fields');
const digest=s=>assert.match(s,/^[a-f0-9]{64}$/,'terminal readback digest');
export function readQuotaTerminal(directory,referenceRaw,expectedReferenceSha256){
 digest(expectedReferenceSha256);assert(referenceRaw.length<=65536,'terminal reference bound');
 assert.equal(hash(referenceRaw),expectedReferenceSha256,'terminal reference changed');
 const ref=JSON.parse(referenceRaw);exact(ref,['schemaVersion','purpose','binding','terminal']);
 assert.equal(ref.schemaVersion,1);assert.equal(ref.purpose,'QUOTA_TERMINAL_READBACK_REFERENCE_NOT_RELEASE');
 const binding=ref.binding;assert(binding&&typeof binding==='object');
 const root=fs.lstatSync(directory);
 assert(root.isDirectory()&&!root.isSymbolicLink()&&fs.realpathSync(directory)===directory,'terminal archive directory alias');
 const checkRoot=()=>{const now=fs.lstatSync(directory);assert.equal(now.dev,root.dev);assert.equal(now.ino,root.ino);assert.equal(fs.realpathSync(directory),directory);};
 const files=new Map();let storedBytes=0;
 const read=(name,expected,limit=quotaArchiveLimits.objectBytes)=>{
  assert(typeof name==='string'&&/^(?:quota-terminal-[a-f0-9]{64}-(?:intent|result)\.json|quota-copy-[a-f0-9]{64}(?:-result)?\.json|quota-archive-[a-f0-9]{64}\.blob)$/.test(name),'terminal archive path');
  digest(expected.sha256);assert(Number.isSafeInteger(expected.bytes)&&expected.bytes>=0&&expected.bytes<=limit,'terminal archive extent');
  const entry={path:name,bytes:expected.bytes,sha256:expected.sha256};
  if(files.has(name))assert.deepEqual(files.get(name),entry,'conflicting terminal archive reference');
  else{storedBytes+=entry.bytes;assert(storedBytes<=128*1024**2,'terminal readback total extent');assert(files.size<4360,'terminal readback object count');files.set(name,entry);}
  checkRoot();const raw=readRetainedFile(join(directory,name),{maxBytes:entry.bytes,label:'terminal archive object'});checkRoot();
  assert.equal(hash(raw),entry.sha256,'terminal archive object changed');return raw;
 };
 const readCanonical=(name,value)=>read(name,{bytes:encode(value).length,sha256:hash(encode(value))},65536);
 exact(ref.terminal,['path','bytes','sha256']);
 const prefix='quota-terminal-'+hash(encode(binding));assert.equal(ref.terminal.path,prefix+'-result.json');
 const terminal=JSON.parse(read(ref.terminal.path,ref.terminal,65536));
 exact(terminal,['purpose','binding','record','recordSha256','copy']);
 assert.equal(terminal.purpose,'QUOTA_TERMINAL_PRESERVED_NOT_RELEASE');assert.deepEqual(terminal.binding,binding);
 readCanonical(prefix+'-intent.json',{purpose:'QUOTA_TERMINAL_INTENT',binding});
 const record=terminal.record;exact(record,['schemaVersion','purpose','binding','status','generation','runSlug','centralRecordSha256','failureSha256']);
 assert.equal(record.schemaVersion,1);assert.equal(record.purpose,'COMMITTED_CENTRAL_OUTCOME_NOT_RELEASE');assert.deepEqual(record.binding,binding);
 assert(['completed','failed'].includes(record.status));assert(Number.isSafeInteger(binding.generation)&&binding.generation>=0);
 assert.equal(record.generation,binding.generation+1);assert.equal(record.runSlug,binding.runSlug);digest(record.centralRecordSha256);
 if(record.failureSha256!==null)digest(record.failureSha256);
 assert.equal(hash(encode(record)),terminal.recordSha256,'terminal record changed');
 const copy=terminal.copy;exact(copy,['purpose','binding','selection','anchorSha256','manifest']);
 assert.equal(copy.purpose,'QUOTA_COPY_COMPLETE_NOT_RETIREMENT');assert.deepEqual(copy.binding,binding);digest(copy.selection);digest(copy.anchorSha256);
 readCanonical('quota-copy-'+copy.selection+'-result.json',copy);
 exact(copy.manifest,['path','bytes','sha256']);assert.equal(copy.manifest.path,'quota-archive-'+copy.manifest.sha256+'.blob');
 const raw=read(copy.manifest.path,copy.manifest,quotaArchiveLimits.manifestBytes);
 const archive=readQuotaArchive(raw,copy.manifest.sha256,binding,read);
 const anchor={purpose:'QUOTA_COPY_SOURCE_ANCHOR',binding,selection:copy.selection,sequence:archive.manifest.source.sequence,head:archive.manifest.source.head};
 assert.equal(hash(encode(anchor)),copy.anchorSha256,'terminal source anchor changed');
 readCanonical('quota-copy-'+copy.selection+'.json',anchor);
 const terminalEntry=archive.manifest.entries.find(e=>e.original===join(archive.manifest.source.directory,'quota-'+binding.executionId+'-terminal.json'));
 assert(terminalEntry,'terminal record absent from archive');
 assert.deepEqual(archive.read(terminalEntry.original,terminalEntry),encode(record),'archived terminal record differs');
 for(const entry of archive.manifest.entries)archive.read(entry.original,entry);
 // Re-read the whole selected closure: replacement during another read refuses.
 for(const entry of files.values())read(entry.path,entry);
 checkRoot();
 return {purpose:'PUBLIC_TERMINAL_READBACK_NOT_RETIREMENT',record,referenceSha256:expectedReferenceSha256,
  files:[...files.values()].sort((a,b)=>a.path.localeCompare(b.path)),storedBytes,
  read:(original,expected)=>archive.read(original,expected),readTerminal:()=>record};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [directory,referencePath,expected,...extra]=process.argv.slice(2);
 assert(directory&&referencePath&&expected&&!extra.length,'quota-terminal-reader.mjs ARCHIVE_DIRECTORY REFERENCE_FILE EXPECTED_REFERENCE_SHA256');
 const raw=readRetainedFile(referencePath,{maxBytes:65536,exact:false,label:'terminal reference'});
 console.log(JSON.stringify(readQuotaTerminal(directory,raw,expected),null,2));
}
