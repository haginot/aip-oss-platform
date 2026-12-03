import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {preparationStore} from '../../scripts/enterprise/preparation-store.mjs';
import {hash} from '../../scripts/enterprise/evidence.mjs';
const helper=fs.readFileSync(new URL('../../scripts/enterprise/preparation-store.py',import.meta.url),'utf8');
function fixture(t){
 const root=fs.mkdtempSync(join(os.tmpdir(),'preparation-store-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const target=join(root,'dependencies');fs.mkdirSync(target);
 return {root,destination:join(root,'project'),binding:{source:'exact-source',review:'exact-review',runtime:'exact-runtime'},
  files:new Map([['src/a.txt',Buffer.from('authored input\n')],['work/b.txt',Buffer.from('second input\n')]]),
  links:[{name:'takt',target}]};
}
const run=(f,callback)=>preparationStore(f.destination,f.binding,f.files,f.links,callback);
const finalFiles=new Map([['evidence/fresh-release/prepared.json',Buffer.from('{"fixture":true}\n')],
 ['work/enterprise/fresh/launch.json',Buffer.from('{"registered":false}\n')]]);
async function validated(lease){await lease.validate();await lease.recordValidation({status:0,signal:null,error:null,stdout:'fixture validation\n',stderr:'',supervision:{cleanupConfirmed:true},capture:{complete:true}});}
function inventory(root){
 if(!fs.existsSync(root))return [];
 const out=[];
 function walk(p){for(const e of fs.readdirSync(join(root,p)).sort()){
  const path=join(p,e),st=fs.lstatSync(join(root,path));
  out.push({path,ino:st.ino,mode:st.mode,...(st.isFile()?{sha256:hash(fs.readFileSync(join(root,path)))}:st.isSymbolicLink()?{target:fs.readlinkSync(join(root,path))}:{})});
  if(st.isDirectory())walk(path);
 }}walk('');return out;
}
test('preparation writer serializes attempts, publishes no-clobber and preserves dependency target',async t=>{
 const f=fixture(t),before=inventory(join(f.root,'dependencies'));
 await run(f,async lease=>{
  assert.equal(lease.recovered,false);await lease.check();
  await assert.rejects(run(f,()=>assert.fail('parallel writer admitted')),/preparation writer/);
  await validated(lease);await lease.commit(finalFiles);
 });
 assert.equal(fs.existsSync(f.destination+'.preparing'),false);
 assert.equal(fs.readFileSync(join(f.destination,'src/a.txt'),'utf8'),'authored input\n');
 assert.deepEqual(inventory(join(f.root,'dependencies')),before);
 const published=inventory(f.root);
 await run(f,async lease=>{assert(lease.published);await lease.commit(finalFiles);});
 assert.deepEqual(inventory(f.root),published);
});
test('exact unvalidated preparation resumes but changed authority and unknown files are no-write refusals',async t=>{
 const f=fixture(t);await run(f,async lease=>{await lease.check();});
 const stage=f.destination+'.preparing',before=inventory(stage);
 await assert.rejects(run({...f,binding:{...f.binding,review:'stale'}},()=>{}),/changed preparation intent/);
 assert.deepEqual(inventory(stage),before);
 fs.writeFileSync(join(stage,'foreign.txt'),'unknown');const foreign=inventory(stage);
 await assert.rejects(run(f,()=>{}),/unknown preparation entry/);assert.deepEqual(inventory(stage),foreign);
 // Only this test's own deliberately inserted sentinel is removed.
 fs.unlinkSync(join(stage,'foreign.txt'));
 await run(f,async lease=>{assert(lease.recovered);await validated(lease);await lease.commit(finalFiles);});
});
test('changed files, hardlinks, symlinks and copied directory identity refuse without mutation',async t=>{
 for(const mutation of ['bytes','hardlink','symlink','inode'])await t.test(mutation,async t=>{
  const f=fixture(t);await run(f,()=>{});const stage=f.destination+'.preparing',path=join(stage,'src/a.txt');
  if(mutation==='bytes')fs.writeFileSync(path,'changed');
  if(mutation==='hardlink')fs.linkSync(path,join(f.root,'alias'));
  if(mutation==='symlink'){fs.unlinkSync(path);fs.symlinkSync(join(f.root,'dependencies'),path);}
  if(mutation==='inode'){fs.renameSync(stage,stage+'.original');fs.cpSync(stage+'.original',stage,{recursive:true,verbatimSymlinks:true});}
  const before=inventory(stage);
  await assert.rejects(run(f,()=>assert.fail('foreign stage admitted')),/preparation|directory identity/);
  assert.deepEqual(inventory(stage),before);
 });
});
test('actual helper SIGKILL at materialization boundaries preserves exact recoverable input',async t=>{
 const faults=[
  ['after-intent','            for path, raw in files.items(): write(path, raw)','            os.kill(os.getpid(), 9)\n            for path, raw in files.items(): write(path, raw)'],
  ['partial-file','out.write(raw); out.flush(); os.fsync(out.fileno())','out.write(raw[:max(1, len(raw)//2)]); out.flush(); os.fsync(out.fileno()); os.kill(os.getpid(), 9)'],
  ['before-rename','check(); rename_exclusive(temp, target); sync(target.parent)','check(); os.kill(os.getpid(), 9); rename_exclusive(temp, target); sync(target.parent)'],
  ['after-rename','check(); rename_exclusive(temp, target); sync(target.parent)','check(); rename_exclusive(temp, target); sync(target.parent); os.kill(os.getpid(), 9)'],
  ['after-links','        allowed = dict(files, **{intent_path: encode(intent)}, **validation)','        os.kill(os.getpid(), 9)\n        allowed = dict(files, **{intent_path: encode(intent)}, **validation)']
 ];
 for(const [name,from,to] of faults)await t.test(name,async t=>{
  const f=fixture(t);assert.equal(helper.split(from).length,2,'fault site must be unique');
  const path=join(f.root,'fault.py');fs.writeFileSync(path,helper.replace(from,to));
  const child=spawn('python3',[path],{stdio:['pipe','pipe','pipe']});let stderr='';child.stderr.on('data',b=>stderr+=b);child.stdin.on('error',()=>{});
  const ended=once(child,'close');child.stdin.end(JSON.stringify({destination:f.destination,binding:f.binding,
   files:[...f.files].map(([path,raw])=>({path,raw:raw.toString('base64')})),links:f.links})+'\n');
  const [code,signal]=await ended;assert.equal(code,null,stderr);assert.equal(signal,'SIGKILL');
  await run(f,async lease=>{assert(lease.recovered);await validated(lease);await lease.commit(finalFiles);});
  for(const [path,raw] of f.files)assert.deepEqual(fs.readFileSync(join(f.destination,path)),raw);
 });
});
test('validation interruption stays fenced and helper death cannot publish',async t=>{
 const f=fixture(t);
 await run(f,async lease=>{await lease.validate();});
 const stage=f.destination+'.preparing',before=inventory(stage);
 await assert.rejects(run(f,()=>{}),/validation already started/);assert.deepEqual(inventory(stage),before);
 const g=fixture(t);
 await run(g,async lease=>{
  process.kill(lease.writerPid,'SIGKILL');
  await assert.rejects(lease.commit(finalFiles),/writer|EPIPE/);
 });
 assert.equal(fs.existsSync(g.destination),false);
});
test('failed validation retains exact stdout and stderr and cannot commit or retry',async t=>{
 const f=fixture(t),result={status:17,signal:null,error:null,stdout:'partial work\n',stderr:'actual failure\n'};
 await run(f,async lease=>{
  await lease.validate();await lease.recordValidation(result);
  await assert.rejects(lease.commit(finalFiles),/validation failed/);
 });
 const stage=f.destination+'.preparing';
 assert.deepEqual(JSON.parse(fs.readFileSync(join(stage,'evidence/fresh-release/preparation-validation-result.json'))),result);
 const before=inventory(stage);
 await assert.rejects(run(f,()=>{}),/validation failed/);
 assert.deepEqual(inventory(stage),before);assert(!fs.existsSync(f.destination));
});
test('invalid recipes fail before creating a stage or mutating the parent',async t=>{
 for(const files of [new Map([['../escape',Buffer.from('x')]]),new Map([['a',Buffer.from('x')],['a/b',Buffer.from('y')]]),
  new Map([['evidence/fresh-release/prepared.json',Buffer.from('forged')]])]){
  const f=fixture(t),before=inventory(f.root);
  await assert.rejects(run({...f,files},()=>{}),/preparation|reserved/);
  assert.deepEqual(inventory(f.root),before);
 }
});
test('deleting an expected file during validation cannot produce an incomplete prepared manifest',async t=>{
 const f=fixture(t);
 await run(f,async lease=>{
  await validated(lease);
  fs.unlinkSync(join(lease.stage,'src/a.txt'));
  await assert.rejects(lease.commit(finalFiles),/missing preparation files/);
 });
 assert(!fs.existsSync(f.destination));
});
test('actual sealing crashes resume exact bytes and lost publication acknowledgement is read-only',async t=>{
 const sites=[
  ['partial-journal',"with temporary.open('wb') as out: out.write(proposed_raw); out.flush(); os.fsync(out.fileno())", "with temporary.open('wb') as out: out.write(proposed_raw[:len(proposed_raw)//2]); out.flush(); os.fsync(out.fileno()); os.kill(os.getpid(), 9)"],
  ['before-journal-publish','rename_exclusive(temporary, seal_path); sync(parent)','os.kill(os.getpid(), 9); rename_exclusive(temporary, seal_path); sync(parent)'],
  ['after-journal-publish','rename_exclusive(temporary, seal_path); sync(parent)','rename_exclusive(temporary, seal_path); sync(parent); os.kill(os.getpid(), 9)'],
  ['after-first-file','                    write(path, raw)','                    write(path, raw); os.kill(os.getpid(), 9)'],
  ['before-directory-publish','                rename_exclusive(stage, destination)','                os.kill(os.getpid(), 9); rename_exclusive(stage, destination)'],
  ['after-directory-publish','                rename_exclusive(stage, destination)','                rename_exclusive(stage, destination); os.kill(os.getpid(), 9)']
 ];
 for(const [name,from,to] of sites)await t.test(name,async t=>{
  const f=fixture(t);assert.equal(helper.split(from).length,2,'unique seal fault site');
  const path=join(f.root,'seal-fault.py');fs.writeFileSync(path,helper.replace(from,to));
  const child=spawn('python3',[path],{stdio:['pipe','pipe','pipe']});let stderr='';child.stderr.on('data',b=>stderr+=b);child.stdin.on('error',()=>{});
  const lines=createInterface({input:child.stdout}),ended=once(child,'close');
  const send=value=>child.stdin.write(JSON.stringify(value)+'\n');
  lines.on('line',line=>{
   const r=JSON.parse(line);
   if(r.ready)send({operation:'validate'});
   else if(r.operation==='validate')send({operation:'validation-result',result:{status:0,signal:null,error:null,stdout:'fixture\n',stderr:'',supervision:{cleanupConfirmed:true},capture:{complete:true}}});
   else if(r.operation==='validation-result')send({operation:'commit',files:Object.fromEntries([...finalFiles].map(([p,b])=>[p,b.toString('base64')]))});
  });
  send({destination:f.destination,binding:f.binding,files:[...f.files].map(([path,raw])=>({path,raw:raw.toString('base64')})),links:f.links});
  const [code,signal]=await ended;lines.close();assert.equal(code,null,stderr);assert.equal(signal,'SIGKILL');
  const before=inventory(f.root),alreadyPublished=fs.existsSync(f.destination);
  await run(f,async lease=>{assert(lease.validationResult);assert.equal(lease.published,alreadyPublished);await lease.commit(finalFiles);});
  if(alreadyPublished)assert.deepEqual(inventory(f.root),before);
  for(const [p,b] of finalFiles)assert.deepEqual(fs.readFileSync(join(f.destination,p)),b);
 });
});
test('changed seal retry, foreign destination and incomplete cleanup cannot be adopted',async t=>{
 const f=fixture(t);await run(f,async lease=>{await validated(lease);await lease.commit(finalFiles);});
 const before=inventory(f.root),changed=new Map(finalFiles);changed.set('work/enterprise/fresh/launch.json',Buffer.from('different'));
 await assert.rejects(run(f,lease=>lease.commit(changed)),/different preparation seal/);assert.deepEqual(inventory(f.root),before);
 const g=fixture(t);fs.mkdirSync(g.destination);fs.writeFileSync(join(g.destination,'old-progress.json'),'protected');
 const foreign=inventory(g.root);await assert.rejects(run(g,()=>{}),/existing destination/);assert.deepEqual(inventory(g.root),foreign);
 const h=fixture(t);await run(h,async lease=>{await lease.validate();await lease.recordValidation({status:0,signal:null,error:null,capture:{complete:true},supervision:{cleanupConfirmed:false}});});
 const incomplete=inventory(h.root);await assert.rejects(run(h,()=>{}),/cleanup/);assert.deepEqual(inventory(h.root),incomplete);
});

const completedResult={status:0,signal:null,error:null,stdout:'actual fixture output\n',stderr:'fixture diagnostic\n',supervision:{cleanupConfirmed:true},capture:{complete:true}};
async function crashResult(f,from,to,result=completedResult){
 assert.equal(helper.split(from).length,2,'unique validation fault site');
 const path=join(f.root,'result-fault.py');fs.writeFileSync(path,helper.replace(from,to));
 const child=spawn('python3',[path],{stdio:['pipe','pipe','pipe']});let stderr='';child.stderr.on('data',b=>stderr+=b);child.stdin.on('error',()=>{});
 const lines=createInterface({input:child.stdout}),ended=once(child,'close');
 const send=value=>child.stdin.write(JSON.stringify(value)+'\n');
 lines.on('line',line=>{const r=JSON.parse(line);if(r.ready)send({operation:'validate'});else if(r.operation==='validate')send({operation:'validation-result',result});});
 send({destination:f.destination,binding:f.binding,files:[...f.files].map(([path,raw])=>({path,raw:raw.toString('base64')})),links:f.links});
 const [code,signal]=await ended;lines.close();assert.equal(code,null,stderr);assert.equal(signal,'SIGKILL');
}
const journalSite='                journal_raw = proposed';
test('actual helper death while publishing a journaled result resumes exact output without repeating validation',async t=>{
 const faults=[
  ['after-journal',journalSite,journalSite+'\n                os.kill(os.getpid(), 9)'],
  ['partial-result',"with temp.open('wb') as out: out.write(raw); out.flush(); os.fsync(out.fileno())", "with temp.open('wb') as out:\n                    out.write(raw[:len(raw)//2] if path == outcome_path else raw); out.flush(); os.fsync(out.fileno())\n                    if path == outcome_path: os.kill(os.getpid(), 9)"],
  ['before-result-rename','                check(); rename_exclusive(temp, target); sync(target.parent)','                if path == outcome_path: os.kill(os.getpid(), 9)\n                check(); rename_exclusive(temp, target); sync(target.parent)'],
  ['after-result-rename','                check(); rename_exclusive(temp, target); sync(target.parent)','                check(); rename_exclusive(temp, target); sync(target.parent)\n                if path == outcome_path: os.kill(os.getpid(), 9)']
 ];
 for(const [name,from,to] of faults)await t.test(name,async t=>{
  const f=fixture(t);await crashResult(f,from,to);
  const journal=fs.readFileSync(f.destination+'.preparation-validation.json');
  await run(f,async lease=>{assert.deepEqual(lease.validationResult,completedResult);await lease.commit(finalFiles);});
  assert.deepEqual(JSON.parse(fs.readFileSync(join(f.destination,'evidence/fresh-release/preparation-validation-result.json'))),completedResult);
  assert.deepEqual(fs.readFileSync(f.destination+'.preparation-validation.json'),journal);
 });
});
test('missing durable journal, failed result and unproven cleanup remain fenced after helper death',async t=>{
 const cases=[
  ['before-journal','                check(); rename_exclusive(temporary, journal_path); sync(parent)','                os.kill(os.getpid(), 9)\n                check(); rename_exclusive(temporary, journal_path); sync(parent)',completedResult],
  ['failed',journalSite,journalSite+'\n                os.kill(os.getpid(), 9)',{...completedResult,status:19}],
  ['cleanup',journalSite,journalSite+'\n                os.kill(os.getpid(), 9)',{...completedResult,supervision:{cleanupConfirmed:false}}]
 ];
 for(const [name,from,to,result] of cases)await t.test(name,async t=>{
  const f=fixture(t);await crashResult(f,from,to,result);const before=inventory(f.root);
  await assert.rejects(run(f,()=>assert.fail('unproven validation admitted')),/completion|failed|cleanup/);
  assert.deepEqual(inventory(f.root),before);assert(!fs.existsSync(f.destination));
 });
});
test('journaled recovery checks every existing input before restoring a result',async t=>{
 for(const mutation of ['binding','unknown','partial','journal-link'])await t.test(mutation,async t=>{
  const f=fixture(t);await crashResult(f,journalSite,journalSite+'\n                os.kill(os.getpid(), 9)');
  const stage=f.destination+'.preparing';
  if(mutation==='binding')f.binding={...f.binding,review:'different'};
  if(mutation==='unknown')fs.writeFileSync(join(stage,'unknown'),'foreign');
  if(mutation==='partial')fs.writeFileSync(join(stage,'evidence/fresh-release/preparation-validation-result.json.preparing-partial'),'not a prefix');
  if(mutation==='journal-link')fs.linkSync(f.destination+'.preparation-validation.json',join(f.root,'alias'));
  const before=inventory(f.root);await assert.rejects(run(f,()=>assert.fail('changed recovery admitted')),/preparation|journal|partial/);
  assert.deepEqual(inventory(f.root),before);
  assert(!fs.existsSync(join(stage,'evidence/fresh-release/preparation-validation-result.json')));
 });
});
test('legacy completed validation without the new journal still seals',async t=>{
 const f=fixture(t);await run(f,lease=>validated(lease));
 // Remove only this test's journal to represent the retained legacy format.
 fs.unlinkSync(f.destination+'.preparation-validation.json');
 await run(f,async lease=>{assert(lease.validationResult);await lease.commit(finalFiles);});
 assert(fs.existsSync(f.destination));
});
test('orphan result journals refuse before creating a preparation directory',async t=>{
 for(const suffix of ['', '.partial'])await t.test(suffix||'complete',async t=>{
  const f=fixture(t);fs.writeFileSync(f.destination+'.preparation-validation.json'+suffix,'foreign');
  const before=inventory(f.root);await assert.rejects(run(f,()=>{}),/journal/);
  assert.deepEqual(inventory(f.root),before);assert(!fs.existsSync(f.destination+'.preparing'));
 });
});
test('changed durable validation journal prevents sealing',async t=>{
 const f=fixture(t);
 await run(f,async lease=>{
  await validated(lease);fs.writeFileSync(f.destination+'.preparation-validation.json','changed');
  const before=inventory(f.root);await assert.rejects(lease.commit(finalFiles),/journal changed/);
  assert.deepEqual(inventory(f.root),before);
 });
 assert(!fs.existsSync(f.destination));
});
