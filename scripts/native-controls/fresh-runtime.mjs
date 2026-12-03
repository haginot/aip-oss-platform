// Builds a distinct next-run candidate. Never modifies the sealed running package.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {prepare,originalUpstream,patchSources,sha256,root} from './patch.mjs';
import {boundedRunner,ownedRunner,commandGateRunnerSource} from "./command-gate-runner.mjs";
import {runtimeTree} from './runtime-tree.mjs';
const worker='dist/features/web-ui/central-worker.js';
function editOnce(text,before,after){
 assert.equal(text.split(before).length,2,'unique identity/environment anchor: '+before);
 return text.replace(before,after);
}
// Generated alongside the upstream registry and repository. Identity is captured
// only by their creation paths; readers require the persisted binding.
// The private staging name never crosses the process boundary before the object
// is opened. The descriptor remains held through exclusive native publication;
// JavaScript receives that identity, not an observation of the public pathname.
const directoryPublisher=String.raw`import os,sys,ctypes,json,tempfile
target=sys.argv[1]
parent=os.path.dirname(target)
expected=tuple(map(int,sys.argv[2:]))
def identity(path):
 s=os.lstat(path)
 assert os.path.realpath(path)==path and not os.path.islink(path)
 return (s.st_dev,s.st_ino)
assert identity(parent)==expected
stage=tempfile.mkdtemp(prefix='.native-directory-',dir=parent)
fd=os.open(stage,os.O_RDONLY|os.O_NOFOLLOW|os.O_DIRECTORY)
s=os.fstat(fd)
owned=(s.st_dev,s.st_ino)
try:
 assert identity(stage)==owned and identity(parent)==expected
 lib=ctypes.CDLL(None,use_errno=True)
 if sys.platform=='darwin':
  result=lib.renamex_np(os.fsencode(stage),os.fsencode(target),4)
 elif sys.platform.startswith('linux'):
  result=lib.renameat2(-100,os.fsencode(stage),-100,os.fsencode(target),1)
 else:
  raise RuntimeError('Exclusive directory publication unsupported')
 if result:
  print(json.dumps({'errno':ctypes.get_errno()}))
  sys.exit(1)
 assert identity(target)==owned and identity(parent)==expected
 print(json.dumps({'dev':s.st_dev,'ino':s.st_ino}))
finally:
 if os.path.lexists(stage):
  assert identity(stage)==owned
  os.rmdir(stage)
 os.close(fd)
`;
const directoryIdentitySource=`import fs from 'node:fs';
import {dirname} from 'node:path';
import childProcess from 'node:child_process';
export function requireFingerprint(value) {
 if (!value || !Number.isSafeInteger(value.dev) || value.dev < 0 || !Number.isSafeInteger(value.ino) || value.ino <= 0)
  throw new Error('Missing or invalid directory fingerprint');
 return {dev:value.dev,ino:value.ino};
}
export function sameFingerprint(a,b) {
 a=requireFingerprint(a);b=requireFingerprint(b);return a.dev===b.dev && a.ino===b.ino;
}
export function readDirectoryFingerprint(path) {
 const before=fs.lstatSync(path);
 if (!before.isDirectory() || before.isSymbolicLink() || fs.realpathSync(path)!==path)
  throw new Error('Directory identity alias or non-directory');
 const fd=fs.openSync(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try {
  const opened=fs.fstatSync(fd),after=fs.lstatSync(path);
  if (!opened.isDirectory() || !after.isDirectory() || after.isSymbolicLink() || fs.realpathSync(path)!==path ||
      !sameFingerprint(before,opened) || !sameFingerprint(opened,after)) throw new Error('Directory identity changed during read');
  return requireFingerprint(opened);
 } finally {fs.closeSync(fd);}
}
export function assertDirectoryFingerprint(path,expected) {
 if (!sameFingerprint(requireFingerprint(expected),readDirectoryFingerprint(path))) throw new Error('Directory fingerprint changed');
}
export function createDirectoryFingerprint(path) {
 // Bind a private, unpredictable staging object before it has a public name.
 // Never observe a directory newly occupying the destination as our creation.
 const parent=dirname(path),parentIdentity=readDirectoryFingerprint(parent);
 const result=childProcess.spawnSync('python3',['-c',${JSON.stringify(directoryPublisher)},
  path,String(parentIdentity.dev),String(parentIdentity.ino)],
  {stdio:['ignore','pipe','pipe'],encoding:'utf8',timeout:5000,maxBuffer:16384});
  if(result.status!==0){
   const error=new Error('Exclusive directory publication failed: '+(result.error?.message??result.stderr));
   if(result.stdout?.trim()==='{"errno": 17}')error.code='EEXIST';
   throw error;
  }
 const identity=requireFingerprint(JSON.parse(result.stdout));
 assertDirectoryFingerprint(parent,parentIdentity);
 assertDirectoryFingerprint(path,identity);
 return identity;
}
`;
export function freshRuntimeSources(source=originalUpstream()){
 const native=patchSources(Object.fromEntries([worker,'dist/core/workflow/quality-gates/commandGateRunner.js','dist/infra/task/project-execution-lock.js'].map(p=>[p,fs.readFileSync(join(source,p),'utf8')])));
 const anchor='        const executionRequest = task.executionRequest;';
 assert.equal(native[worker].split(anchor).length,2);
 native[worker]="import {recordExecutionRuntime} from './native-execution-runtime.mjs';\n"+native[worker].replace(anchor,'        recordExecutionRuntime(repository, task, executionCwd);\n'+anchor);
 native[worker]="import {recordQuotaFailure,assertQuotaHealthy,quotaCommitTerminal,assertQuotaSuccessorAllowed} from './occurrence-quota.mjs';\n"+native[worker];
 assert.equal(native[worker].split('await repository.terminal({').length,3,'both central terminal paths');
 native[worker]=native[worker].replaceAll('await repository.terminal({','await quotaCommitTerminal(repository, {');
 const successor='            await spawnNextCentralTask(repository, options);';
 assert.equal(native[worker].split(successor).length,2);
 native[worker]=native[worker].replace(successor,'            await assertQuotaSuccessorAllowed(repository);\n'+successor);
 const terminal='        const succeeded = result.success && postExecutionFailure === undefined;';
 assert.equal(native[worker].split(terminal).length,2);
 native[worker]=native[worker].replace(terminal,"        assertQuotaHealthy();\n"+terminal+"\n        if (!succeeded) recordQuotaFailure(result.reason ?? 'Workflow failed');");
 const failure='        if (!terminalized && task.activeExecution !== undefined) {';
 assert.equal(native[worker].split(failure).length,2);
 native[worker]=native[worker].replace(failure,"        recordQuotaFailure(error);\n"+failure);
 const gate='dist/core/workflow/quality-gates/commandGateRunner.js';
 native['dist/features/web-ui/native-execution-runtime.mjs']=fs.readFileSync(new URL('./execution-runtime.mjs',import.meta.url),'utf8');
 for(const name of ['occurrence-quota.mjs','runtime-record-quota.mjs','quota-journal.mjs','quota-head.mjs','quota-copy.mjs','terminal-copy.mjs','quota-start.mjs','provider-quota.mjs','owner-write.mjs','owner-history.mjs','hard-quota.mjs','source-storage.mjs','quota-object.mjs','payload-observation.mjs','payload-archive.mjs','gate-output.mjs'])
  native['dist/features/web-ui/'+name]=fs.readFileSync(new URL('./'+name,import.meta.url),'utf8');
 // Atomic replacements charge/verify the exclusive temporary write, but their
 // public history belongs to the destination being replaced, not a random name.
 const quotaPort='dist/features/web-ui/occurrence-quota.mjs',ownerPort='dist/features/web-ui/owner-write.mjs';
 native[quotaPort]=editOnce(native[quotaPort],
  "export function quotaOwnerPerform(path,content,operation,action){\n return owner?.writePort?owner.writePort.perform(path,content,operation,action):action();",
  "export function quotaOwnerPerform(path,content,operation,action,historyTarget){\n return owner?.writePort?owner.writePort.perform(path,content,operation,action,undefined,historyTarget):action();");
 native[ownerPort]=editOnce(native[ownerPort],"const before=(file,content,operation='replace',treePaths)=>{",
  "const before=(file,content,operation='replace',treePaths,historyTarget)=>{");
 native[ownerPort]=editOnce(native[ownerPort],"   const retained=history&&claim.scope==='public'&&operation!=='directory'?history.prepare(path,data,operation,prior):null;",
  `   let historyPath=path,historyPrior=prior;
   if (historyTarget!==undefined) {
    historyPath=resolve(historyTarget);
    assert(operation==='replace' && treePaths===undefined && dirname(historyPath)===dirname(path) && path.startsWith(historyPath+'.') && path.endsWith('.tmp'),'atomic history destination');
    if (history && claim.scope==='public') {
     const digest=createHash('sha256');historyPrior={bytes:0,allocatedBytes:0};
     if(fs.existsSync(historyPath))historyPrior=inspect(historyPath,digest);
     historyPrior.sha256=digest.digest('hex');claim.pathSha256=hash(historyPath);
    }
   }
   const retained=history&&claim.scope==='public'&&operation!=='directory'?history.prepare(historyPath,data,operation,historyPrior):null;`);
 native[ownerPort]=editOnce(native[ownerPort],'const perform=(file,content,operation,action,treePaths)=>{\n  const claim=before(file,content,operation,treePaths);',
  'const perform=(file,content,operation,action,treePaths,historyTarget)=>{\n  const claim=before(file,content,operation,treePaths,historyTarget);');
 native['dist/features/web-ui/quota-copy.mjs']=native['dist/features/web-ui/quota-copy.mjs'].replace("'../enterprise/quota-archive.mjs'","'./quota-archive.mjs'");
 native['dist/features/web-ui/quota-archive.mjs']=fs.readFileSync(new URL('../enterprise/quota-archive.mjs',import.meta.url),'utf8').replaceAll("'../native-controls/","'./");
 native['dist/features/web-ui/quota-manifest.mjs']=fs.readFileSync(new URL('../enterprise/quota-manifest.mjs',import.meta.url),'utf8');
 native[ownedRunner]=commandGateRunnerSource(fs.readFileSync(join(source,boundedRunner),'utf8'),{quota:true});
 // buildCommandEnv receives the worker's configuration environment, never the
 // caller's childProcessEnv. Preserve only HOME; owner tokens, config overrides
 // and provider/bypass variables remain outside the upstream allowlist.
 native[ownedRunner]=editOnce(native[ownedRunner],"    'PATH', 'Path', 'SHELL', 'TMPDIR', 'TMP', 'TEMP',",
  "    'HOME', 'PATH', 'Path', 'SHELL', 'TMPDIR', 'TMP', 'TEMP',");
 const spawnGuard='dist/infra/codex/codex-spawn-guard.js';
 let guard=fs.readFileSync(join(source,spawnGuard),'utf8');
 const spawnAnchor='        const child = originalSpawn(command, childArgsOrOptions, childOptions);';
 assert.equal(guard.split(spawnAnchor).length,2);
 guard="import {quotaProviderSpawn} from '../../features/web-ui/occurrence-quota.mjs';\n"+guard.replace(spawnAnchor,
  '        const quota = codexSpawn ? quotaProviderSpawn(command, childArgsOrOptions, childOptions) : {command,args:childArgsOrOptions,options:childOptions};\n'+
  '        const child = originalSpawn(quota.command, quota.args, quota.options);');
 native[spawnGuard]=guard;
 const client='dist/infra/codex/client.js';let sdk=fs.readFileSync(join(source,client),'utf8');
 for(const [before,after] of [
  ['            const codex = new Codex(codexClientOptions);','            quotaBeginProviderAttempt();\n            const codex = new Codex(codexClientOptions);'],
  ['                if (idleTimeoutId !== undefined) {','                quotaEndProviderAttempt();\n                if (idleTimeoutId !== undefined) {']]){
  // The timeout guard occurs in both the reset callback and finally; bind the
  // finally block explicitly below instead of patching all textual matches.
  const anchor=before.includes('idleTimeoutId')?'            finally {\n'+before:before;
  const replacement=before.includes('idleTimeoutId')?'            finally {\n'+after:after;
  assert.equal(sdk.split(anchor).length,2,'unique SDK attempt boundary');sdk=sdk.replace(anchor,replacement);
 }
 native[client]="import {quotaBeginProviderAttempt,quotaEndProviderAttempt} from '../../features/web-ui/occurrence-quota.mjs';\n"+sdk;
 const runtimeEnvironment='dist/core/runtime/runtime-environment.js';
 const runtimePrepare='export function prepareRuntimeEnvironment(cwd, runtime) {';
 let preparation=fs.readFileSync(join(source,runtimeEnvironment),'utf8');
 assert.equal(preparation.split(runtimePrepare).length,2,'unique runtime preparation entry');
 native[runtimeEnvironment]="import {assertQuotaRuntimePreparation} from '../../features/web-ui/occurrence-quota.mjs';\n"+
  preparation.replace(runtimePrepare,runtimePrepare+'\n    assertQuotaRuntimePreparation(runtime);');
 const privateFile='dist/shared/utils/private-file.js';
 let privateSource=fs.readFileSync(join(source,privateFile),'utf8');
 privateSource="import {quotaOwnerPerform,quotaOwnerCreation,quotaRetainPreparationFailure} from '../../features/web-ui/occurrence-quota.mjs';\n"+privateSource;
 const privateEdit=(before,after)=>{
  assert.equal(privateSource.split(before).length,2,'unique private writer: '+before);
  privateSource=privateSource.replace(before,after);
 };
 // Complete receipts against the actual temporary path before publication.
 // Recursive mkdir retains upstream behavior and charges every missing parent.
 privateEdit("mkdirSync(absolute, { recursive: true, mode: 0o700 })",
  "quotaOwnerPerform(absolute,'','directory',()=>mkdirSync(absolute, { recursive: true, mode: 0o700 }))");
 privateEdit('function withCleanup(action, cleanup) {','function withCleanup(action, cleanup, retainFailure = false) {');
 privateEdit('        failure = error;','        failure = error;\n        if (retainFailure && quotaRetainPreparationFailure(error)) throw error;');
 privateEdit(`        const descriptor = openSync(temporary, 'wx', mode);
        created = true;
        withCleanup(() => {`, `        let descriptor;
        withCleanup(() => {
            quotaOwnerCreation(temporary,'replace',()=>{
                descriptor = openSync(temporary, 'wx', mode);
                created = true;
                return descriptor;
            });`);
 privateEdit('                writeFileSync(descriptor, content);',
  "                quotaOwnerPerform(temporary,content,'replace',()=>writeFileSync(descriptor, content));");
 privateEdit(`                    const replacement = openSync(temporary, 'w');
                    try {
                        writeFileSync(replacement, content);
                    }
                    finally {
                        closeSync(replacement);
                    }`, `                    quotaOwnerPerform(temporary,content,'replace',()=>{
                        const replacement = openSync(temporary, 'w');
                        try {
                            writeFileSync(replacement, content);
                        }
                        finally {
                            closeSync(replacement);
                        }
                    });`);
 privateEdit('        }, () => closeSync(descriptor));','        }, () => { if (descriptor !== undefined) closeSync(descriptor); });');
 privateEdit('    });\n    return { published, stat };','    }, true);\n    return { published, stat };');
 privateEdit('export function appendPrivateFile(path, content) {', `export function appendPrivateFile(path, content) {
    return quotaOwnerPerform(path,content,'append',()=>appendPrivateFileUnmetered(path,content));
}
function appendPrivateFileUnmetered(path, content) {`);
 native[privateFile]=privateSource;
 // These selected writers do not use private-file. Charge the actual content
 // before creating their temporary files, snapshots or inherited report copy.
 // Anchors are unique in the separately verified upstream; no global fs patch.
 for(const [path,importPath,edits] of [
  ['dist/core/workflow/engine/WorkflowEngineSetup.js','../../../features/web-ui/occurrence-quota.mjs',[
   ['export function ensureRunDirsExist(runPaths) {\n    for (const dir of [','export function ensureRunDirsExist(runPaths) {\n    const directories = ['],
   ['        runPaths.logsAbs,\n    ]) {','        runPaths.logsAbs,\n    ];\n    return quotaOwnerDirectories(runPaths.runRootAbs,directories,()=>ensureRunDirectoryTree(directories));\n}\nfunction ensureRunDirectoryTree(directories) {\n    for (const dir of directories) {']]],
  ['dist/shared/utils/atomic-file.js','../../features/web-ui/occurrence-quota.mjs',[
   ["        writeFileSync(tempPath, content, { encoding: 'utf-8', mode, flag: 'wx' });", "        quotaOwnerPerform(tempPath,content,'replace',()=>writeFileSync(tempPath, content, { encoding: 'utf-8', mode, flag: 'wx' }),filePath);"],
   ['    catch (error) {\n        try {', '    catch (error) {\n        if (quotaRetainPreparationFailure(error)) throw error;\n        try {']]],
  ['dist/core/workflow/engine/instruction-build-transaction.js','../../../features/web-ui/occurrence-quota.mjs',[
   ['            writeFileSync(snapshot.path, snapshot.content);',"            quotaOwnerPerform(snapshot.path,snapshot.content,'replace',()=>writeFileSync(snapshot.path, snapshot.content));"]]],
  ['dist/core/workflow/report-inheritance.js','../../features/web-ui/occurrence-quota.mjs',[
   ['            mkdirSync(current);',"            quotaOwnerPerform(current,'','directory',()=>mkdirSync(current));"],
   ['            copyFileSync(candidate.path, targetPath, constants.COPYFILE_EXCL);',"            quotaOwnerPerform(targetPath,readFileSync(candidate.path),'replace',()=>copyFileSync(candidate.path, targetPath, constants.COPYFILE_EXCL));"],
   ["    writeFileSync(join(options.targetReportDirectory, 'review-report-inheritance.json'), JSON.stringify(result, null, 2), { flag: 'wx' });","    quotaOwnerPerform(join(options.targetReportDirectory, 'review-report-inheritance.json'),JSON.stringify(result,null,2),'replace',()=>writeFileSync(join(options.targetReportDirectory, 'review-report-inheritance.json'), JSON.stringify(result, null, 2), { flag: 'wx' }));"]]]]){
  let text=fs.readFileSync(join(source,path),'utf8');
  for(const [before,after] of edits){assert.equal(text.split(before).length,2,'unique direct writer: '+path);text=text.replace(before,after);}
  const port=path.endsWith('/WorkflowEngineSetup.js')?'quotaOwnerDirectories':path.endsWith('/atomic-file.js')?'quotaOwnerPerform,quotaRetainPreparationFailure':'quotaOwnerPerform';
  native[path]=`import {${port}} from '${importPath}';\n`+text;
 }
 for(const name of ['providerEventLogger','usageEventLogger']){
  const path='dist/core/logging/'+name+'.js';let text=fs.readFileSync(join(source,path),'utf8');
  const anchor="            appendFileSync(filepath, JSON.stringify(record) + '\\n', 'utf-8');";
  assert.equal(text.split(anchor).length,2);
  text="import {quotaOwnerPerform,assertQuotaHealthy} from '../../features/web-ui/occurrence-quota.mjs';\n"+text.replace(anchor,"            quotaOwnerPerform(filepath,JSON.stringify(record)+'\\n','append',()=>"+anchor.trim().slice(0,-1)+");");
  text=text.replace('        catch (error) {','        catch (error) {\n            assertQuotaHealthy();');native[path]=text;
 }
 native['dist/features/web-ui/describe-runtime.mjs']=fs.readFileSync(new URL('./describe-runtime.mjs',import.meta.url),'utf8');
 native['dist/features/web-ui/runtime-tree.mjs']=fs.readFileSync(new URL('./runtime-tree.mjs',import.meta.url),'utf8');
 native['dist/features/web-ui/runtime-record.mjs']=fs.readFileSync(new URL('./runtime-record.mjs',import.meta.url),'utf8');
 native['dist/features/web-ui/native-phase-evidence.mjs']=fs.readFileSync(new URL('./phase-evidence.mjs',import.meta.url),'utf8');
 native['dist/features/web-ui/native-launch-state.mjs']=fs.readFileSync(new URL('./launch-state.mjs',import.meta.url),'utf8');
 native['dist/features/web-ui/native-fresh-admission.mjs']=fs.readFileSync(new URL('./fresh-admission.mjs',import.meta.url),'utf8');
 native['dist/features/web-ui/native-fresh-admission-authority.mjs']=fs.readFileSync(new URL('./fresh-admission-authority.mjs',import.meta.url),'utf8');
 const registry='dist/infra/config/global/projectRegistry.js';
 native['dist/shared/utils/native-directory-identity.mjs']=directoryIdentitySource;
 let registration=fs.readFileSync(join(source,registry),'utf8');
 registration="import {readDirectoryFingerprint,assertDirectoryFingerprint,requireFingerprint} from '../../../shared/utils/native-directory-identity.mjs';\n"+registration;
 registration=editOnce(registration,'        canonicalDirectory,\n        displayName:', '        canonicalDirectory,\n        fingerprint: requireFingerprint(raw.fingerprint),\n        displayName:');
 // A preexisting record without a binding is evidence, never an invitation to
 // stamp the directory currently occupying the path with a new identity.
 registration=editOnce(registration,'            if (!canReplaceInvalidRegistration(raw, locationId))\n                throw error;','            throw error;');
 registration=editOnce(registration,"import { basename, join } from 'node:path';","import { basename, join, resolve } from 'node:path';");
 registration=editOnce(registration,'        await verifyProjectDirectory(canonical);','        await verifyProjectDirectory(canonical);\n        assertDirectoryFingerprint(canonical,stored.fingerprint);');
 registration=editOnce(registration,'    await verifyProjectDirectory(canonicalDirectory);',
  "    await verifyProjectDirectory(canonicalDirectory);\n    if (resolve(options.projectDirectory)!==canonicalDirectory) throw new Error('Project directory identity alias');\n    const fingerprint=readDirectoryFingerprint(canonicalDirectory);");
 registration=editOnce(registration,'            canonicalDirectory,\n            displayName:',
  '            canonicalDirectory,\n            fingerprint,\n            displayName:');
 registration=editOnce(registration,'    const now = new Date().toISOString();',
  '    if (existing) assertDirectoryFingerprint(canonicalDirectory,existing.fingerprint);\n    assertDirectoryFingerprint(canonicalDirectory,fingerprint);\n    const now = new Date().toISOString();');
 registration=editOnce(registration,'        await rename(temporary, path);',
  '        assertDirectoryFingerprint(value.canonicalDirectory,value.fingerprint);\n        await rename(temporary, path);\n        assertDirectoryFingerprint(value.canonicalDirectory,value.fingerprint);');
 registration=editOnce(registration,'    return toPublicProject(registration, true);',
  '    assertDirectoryFingerprint(canonicalDirectory,fingerprint);\n    return toPublicProject(registration, true);');
 const registrationAnchor='export async function registerProject(options) {';
 assert.equal(registration.split(registrationAnchor).length,2);
 registration="import {withRegistrationAdmission,freshReservedIdentity} from '../../../features/web-ui/native-fresh-admission.mjs';\n"+
  registration.replace(registrationAnchor,registrationAnchor+"\n    return withRegistrationAdmission(options.globalConfigDirectory,options.projectDirectory,()=>registerProjectUnderAdmission(options));\n}\nasync function registerProjectUnderAdmission(options) {");
 assert.equal(registration.split('stateId: randomUUID(),').length,2);
 native[registry]=registration.replace('stateId: randomUUID(),','stateId: freshReservedIdentity()?.stateId ?? randomUUID(),');
 const repository='dist/infra/task/centralStateRepository.js';
 let central=fs.readFileSync(join(source,repository),'utf8');
 central="import {readDirectoryFingerprint,createDirectoryFingerprint,assertDirectoryFingerprint,requireFingerprint,sameFingerprint} from '../../shared/utils/native-directory-identity.mjs';\n"+central;
 central=editOnce(central,'        && first.canonicalDirectory === second.canonicalDirectory;',
  '        && first.canonicalDirectory === second.canonicalDirectory\n        && sameFingerprint(first.fingerprint,second.fingerprint)\n        && sameFingerprint(first.stateDirectoryFingerprint,second.stateDirectoryFingerprint)\n        && sameFingerprint(first.runsRootFingerprint,second.runsRootFingerprint);');
 central=editOnce(central,'        canonicalDirectory: raw.canonicalDirectory,',
  '        canonicalDirectory: raw.canonicalDirectory,\n        fingerprint: requireFingerprint(raw.fingerprint),\n        stateDirectoryFingerprint: requireFingerprint(raw.stateDirectoryFingerprint),\n        runsRootFingerprint: requireFingerprint(raw.runsRootFingerprint),');
 central=editOnce(central,'async function verifyStateLocationIdentity(state) {',
  'async function verifyStateLocationIdentity(state) {\n    assertDirectoryFingerprint(state.canonicalDirectory,state.fingerprint);');
 central=editOnce(central,"        throw new CentralTaskCasError('Central project location identity changed');\n    }\n}",
  "        throw new CentralTaskCasError('Central project location identity changed');\n    }\n    assertDirectoryFingerprint(state.canonicalDirectory,state.fingerprint);\n}");
 central=editOnce(central,'        || registered.canonicalDirectory !== state.canonicalDirectory)',
  '        || registered.canonicalDirectory !== state.canonicalDirectory\n        || !sameFingerprint(registered.fingerprint,state.fingerprint))');
 central=editOnce(central,'async function verifyRunsRoot(paths) {',
  'async function verifyRunsRoot(paths, fingerprint) {\n    assertDirectoryFingerprint(paths.runsDirectory,fingerprint);');
 central=editOnce(central,"        throw new CentralTaskCasError('Central runs root identity changed');\n    }\n}",
  "        throw new CentralTaskCasError('Central runs root identity changed');\n    }\n    assertDirectoryFingerprint(paths.runsDirectory,fingerprint);\n}");
 central=central.replaceAll('await verifyRunsRoot(this.paths);','await verifyRunsRoot(this.paths, this.state.runsRootFingerprint);');
 central=editOnce(central,'        assertStateId(options.stateId);\n        await verifyStateLocationIdentity({',
  `        assertStateId(options.stateId);
        const registered=await resolveRegisteredProject(options.globalConfigDirectory,options.locationId);
        if (registered.stateId!==options.stateId || registered.canonicalDirectory!==options.canonicalDirectory ||
            (options.fingerprint!==undefined && !sameFingerprint(options.fingerprint,registered.fingerprint)))
            throw new CentralTaskCasError('Central open identity does not match registration');
        const fingerprint=requireFingerprint(registered.fingerprint);
        await verifyStateLocationIdentity({
            fingerprint,`);
 central=editOnce(central,'        await ensureCentralTree(paths);',
  `        // Claim a new state directory exclusively. A later opener may never
        // authenticate an already present, incomplete tree by observing it.
        await ensurePrivateDirectory(dirname(paths.stateDirectory));
        let created=false,stateDirectoryFingerprint,initialRunsFingerprint;
        try {stateDirectoryFingerprint=createDirectoryFingerprint(paths.stateDirectory);created=true;}
        catch(error) {if (!isExists(error)) throw error;}
        if (created) initialRunsFingerprint=createDirectoryFingerprint(paths.runsDirectory);
        if (!created) {
            const prior=parseState(JSON.parse(await readFile(paths.stateFile,'utf8')));
            stateDirectoryFingerprint=prior.stateDirectoryFingerprint;
            assertDirectoryFingerprint(paths.stateDirectory,stateDirectoryFingerprint);
            await verifyStateRegistryIdentity(options.globalConfigDirectory,prior);
            await verifyStateLocationIdentity(prior);
            await verifyRunsRoot(paths,prior.runsRootFingerprint);
            initialRunsFingerprint=prior.runsRootFingerprint;
        }
        const openingGuard=()=>{
            assertDirectoryFingerprint(options.canonicalDirectory,fingerprint);
            assertDirectoryFingerprint(paths.stateDirectory,stateDirectoryFingerprint);
            assertDirectoryFingerprint(paths.runsDirectory,initialRunsFingerprint);
        };
        openingGuard();
        await ensureCentralTree(paths);
        assertDirectoryFingerprint(paths.stateDirectory,stateDirectoryFingerprint);
        if (created) assertDirectoryFingerprint(paths.runsDirectory,initialRunsFingerprint);`);
 central=editOnce(central,'                let tasksExist = false;',
  "                if (!created) throw new CentralTaskCasError('Central unbound state cannot be initialized');\n                let tasksExist = false;");
 central=editOnce(central,'                await verifyRunsRoot(paths);',
  '                assertDirectoryFingerprint(paths.stateDirectory,stateDirectoryFingerprint);\n                await verifyRunsRoot(paths,initialRunsFingerprint);');
 central=editOnce(central,'                    canonicalDirectory: options.canonicalDirectory,',
  '                    canonicalDirectory: options.canonicalDirectory,\n                    fingerprint,\n                    stateDirectoryFingerprint,\n                    runsRootFingerprint: initialRunsFingerprint,');
 central=editOnce(central,'            await verifyRunsRoot(paths);','            await verifyRunsRoot(paths,state.runsRootFingerprint);');
 central=editOnce(central,'        return new CentralTaskRepository({',
  '        assertDirectoryFingerprint(paths.stateDirectory,stateDirectoryFingerprint);\n        await verifyStateLocationIdentity(state);\n        await verifyRunsRoot(paths,state.runsRootFingerprint);\n        openingGuard();\n        assertDirectoryFingerprint(paths.stateDirectory,state.stateDirectoryFingerprint);\n        return new CentralTaskRepository({');
 central=editOnce(central,'        }, paths, state, options.globalConfigDirectory);',
  '        }, paths, state, options.globalConfigDirectory,stateDirectoryFingerprint);');
 for(const statement of [
  '                await atomicWrite(paths.stateFile, `${JSON.stringify(state, null, 2)}\\n`);',
  '                await atomicWrite(paths.tasksFile, `${JSON.stringify({ version: TASKS_VERSION, tasks: [] }, null, 2)}\\n`);'])
  central=editOnce(central,statement,statement.slice(0,-2)+', openingGuard);');
 // All queue mutations pass this writer while holding the original state lock.
 central=editOnce(central,'    async writeTasks(tasks) {',
  '    async writeTasks(tasks) {\n        await this.readAndVerifyPersistedIdentityUnlocked();');
 central="import {assertFreshTaskWrite,freshReservedIdentity} from '../../features/web-ui/native-fresh-admission.mjs';\n"+central;
 const writer='    async writeTasks(tasks) {';assert.equal(central.split(writer).length,2);
 central=central.replace(writer,writer+'\n        assertFreshTaskWrite(this.globalConfigDirectory,this.state.canonicalDirectory,tasks);');
 // An awaited check is not a lease. Recheck the attached identities and the
 // proposed ledger synchronously at each side-effect boundary, including after
 // user cleanup and metadata reads. Keep upstream CAS/finalization semantics.
 central="import nativeFs from 'node:fs';\n"+central;
 // A worker refused by the project lock has not necessarily created its run.
 // Only omit the implicit source for that exact failure and lexical ENOENT;
 // explicit requests and existing entries retain upstream report validation.
 central=editOnce(central,`            const executionRequest = options.executionRequest ?? {
                resumeMode: 'requeue',
                ...(task.runId === undefined ? {} : { sourceRunSlug: task.runId }),
            };`, `            let sourceRunSlug = task.runId;
            if (options.executionRequest === undefined && task.status === 'failed'
                && task.failure?.code === 'project_execution_conflict' && sourceRunSlug !== undefined) {
                try { nativeFs.lstatSync(join(this.paths.runsDirectory, sourceRunSlug)); }
                catch (error) { if (!isMissing(error)) throw error; sourceRunSlug = undefined; }
            }
            const executionRequest = options.executionRequest ?? {
                resumeMode: 'requeue',
                ...(sourceRunSlug === undefined ? {} : { sourceRunSlug }),
            };`);
 central=editOnce(central,'    constructor(locations, paths, state, globalConfigDirectory) {',
  '    constructor(locations, paths, state, globalConfigDirectory, stateDirectoryFingerprint) {');
 central=editOnce(central,'        this.globalConfigDirectory = globalConfigDirectory;',
  '        this.globalConfigDirectory = globalConfigDirectory;\n        this.stateDirectoryFingerprint = requireFingerprint(stateDirectoryFingerprint);');
 central=editOnce(central,'    async readAndVerifyPersistedIdentityUnlocked() {',
  '    async readAndVerifyPersistedIdentityUnlocked() {\n        this.assertMutationIdentity();');
 central=editOnce(central,'    async verifyProjectIdentityUnlocked() {',`    assertMutationIdentity(tasks) {
        assertDirectoryFingerprint(this.paths.stateDirectory,this.stateDirectoryFingerprint);
        assertDirectoryFingerprint(this.paths.stateDirectory,this.state.stateDirectoryFingerprint);
        const read = path => {
            if (nativeFs.realpathSync(path)!==path) throw new CentralTaskCasError('Central identity file alias');
            const fd=nativeFs.openSync(path,nativeFs.constants.O_RDONLY|nativeFs.constants.O_NOFOLLOW);
            try {
                const before=nativeFs.fstatSync(fd),value=JSON.parse(nativeFs.readFileSync(fd,'utf8')),after=nativeFs.lstatSync(path);
                if(!before.isFile() || !after.isFile() || after.isSymbolicLink() || !sameFingerprint(before,after))
                    throw new CentralTaskCasError('Central identity file changed');
                return value;
            } finally {nativeFs.closeSync(fd);}
        };
        const persisted=parseState(read(this.paths.stateFile));
        const registered=read(join(this.globalConfigDirectory,'projects',this.state.locationId+'.json'));
        if(!sameCentralStateIdentity(persisted,this.state) || registered.version!==2 ||
           registered.stateId!==this.state.stateId || registered.locationId!==this.state.locationId ||
           registered.canonicalDirectory!==this.state.canonicalDirectory ||
           !sameFingerprint(registered.fingerprint,this.state.fingerprint))
            throw new CentralTaskCasError('Central persisted identity changed');
        assertDirectoryFingerprint(this.state.canonicalDirectory,this.state.fingerprint);
        assertDirectoryFingerprint(this.paths.runsDirectory,this.state.runsRootFingerprint);
        if(tasks!==undefined) {
            tasks.forEach(validateTask);
            assertFreshTaskWrite(this.globalConfigDirectory,this.state.canonicalDirectory,tasks);
        }
    }
    async verifyProjectIdentityUnlocked() {
        this.assertMutationIdentity();`);
 const locked='        return withLock(this.paths, async () => {';
 assert(central.split(locked).length>10,'repository mutation lock boundaries');
 central=central.replaceAll(locked,'        this.assertMutationIdentity();\n'+locked+'\n            this.assertMutationIdentity();');
 central=editOnce(central,'            await options.cleanup?.(task);',`            const remaining=tasks.filter((_,i)=>i!==index);
            const readRunIdentity=path=>{
                let entry;
                try {entry=nativeFs.lstatSync(path);}
                catch(error) {if(isMissing(error)) return null;throw error;}
                if(entry.isSymbolicLink() || !entry.isDirectory())
                    throw new CentralTaskCasError('Central run artifact directory is invalid');
                const identity=readDirectoryFingerprint(path);
                if(!sameFingerprint(entry,identity))
                    throw new CentralTaskCasError('Central run artifact identity changed');
                return identity;
            };
            const runIdentities=new Map(task.runIds.map(runId=>{
                const path=resolve(this.paths.runsDirectory,runId);
                const relativePath=relative(resolve(this.paths.runsDirectory),path);
                if(relativePath==='' || relativePath.startsWith('..') || isAbsolute(relativePath))
                    throw new CentralTaskCasError('Central run artifact path is invalid');
                return [path,readRunIdentity(path)];
            }));
            const guard=()=>{
                this.assertMutationIdentity(remaining);
                for(const [path,identity] of runIdentities) {
                    const current=readRunIdentity(path);
                    if(identity===null ? current!==null : current===null || !sameFingerprint(identity,current))
                        throw new CentralTaskCasError('Central run artifact identity changed during delete');
                }
            };
            guard();
            await options.cleanup?.(task);
            guard();`);
 central=editOnce(central,'                await rm(runPath, { recursive: true, force: true });',
  '                guard();\n                await rm(runPath, { recursive: true, force: true });\n                runIdentities.delete(runPath);\n                guard();');
 // Refuse reserved-task deletion even before acquiring the mutation lock.
 central=editOnce(central,'    async deleteTask(taskId, expectedGeneration, options = {}) {\n        assertTaskId(taskId);',
  '    async deleteTask(taskId, expectedGeneration, options = {}) {\n        assertTaskId(taskId);\n        this.assertMutationIdentity((await this.readTasks()).filter(task=>task.taskId!==taskId));');
 central=editOnce(central,'async function terminalizeCentralRunArtifact(paths, runId, message, at) {',
  'async function terminalizeCentralRunArtifact(paths, runId, message, at, guard) {\n    guard();');
 central=editOnce(central,"    const metaPath = join(runPath, 'meta.json');",
  "    guard();\n    const runIdentity=readDirectoryFingerprint(runPath);\n    if(!sameFingerprint(runStats,runIdentity)) throw new CentralTaskCasError('Central run artifact changed');\n    const checked=()=>{guard();assertDirectoryFingerprint(runPath,runIdentity);};\n    const metaPath = join(runPath, 'meta.json');");
 central=editOnce(central,'        updatedAt: at,\n    }, null, 2)}\\n`);',
  '        updatedAt: at,\n    }, null, 2)}\\n`, checked);');
 const forceArtifact=`            const runId = active.runId;
            if (runId !== undefined) {
                await terminalizeCentralRunArtifact(this.paths, runId, message, now);
            }
`;
 central=editOnce(central,forceArtifact,'');
 central=editOnce(central,'            delete failed.activeExecution;\n            tasks[index] = failed;\n            await this.writeTasks(tasks);\n            return failed;\n        });\n    }\n    /** Persist a PR URL',
  `            delete failed.activeExecution;
            tasks[index] = failed;
            const guard=()=>this.assertMutationIdentity(tasks);
            guard();
            await terminalizeCentralRunArtifact(this.paths, active.runId, message, now, guard);
            await this.writeTasks(tasks);
            return failed;
        });
    }
    /** Persist a PR URL`);
 const drainingArtifact="                await terminalizeCentralRunArtifact(this.paths, draining.runId, boundPersistedFailureText(task.failure?.message ?? 'Task was marked as failed from the Web UI'), now);";
 central=editOnce(central,drainingArtifact,`                const finalize=async()=>{
                    const guard=()=>this.assertMutationIdentity(tasks);
                    guard();
                    await terminalizeCentralRunArtifact(this.paths, draining.runId, boundPersistedFailureText(task.failure?.message ?? 'Task was marked as failed from the Web UI'), now, guard);
                    await this.writeTasks(tasks);
                };`);
 central=editOnce(central,'                    tasks[index] = pending;\n                    await this.writeTasks(tasks);',
  '                    tasks[index] = pending;\n                    await finalize();');
 central=editOnce(central,'                tasks[index] = acknowledged;\n                await this.writeTasks(tasks);',
  '                tasks[index] = acknowledged;\n                await finalize();');
 central=editOnce(central,'async function atomicWrite(path, content) {',
  'async function atomicWrite(path, content, guard) {\n    guard?.();');
 central=editOnce(central,'        await chmod(temporary, 0o600);\n        await rename(temporary, path);',
  '        guard?.();\n        await chmod(temporary, 0o600);\n        guard?.();\n        await rename(temporary, path);\n        guard?.();');
 central=editOnce(central,'        await unlink(temporary).catch(() => undefined);\n    }\n}\nasync function terminalizeCentralRunArtifact',
  `        // A lost identity is not permission to clean a new namespace. Keep
        // the original error and any retained temporary evidence on rejection.
        let owned=true;
        try {guard?.();} catch {owned=false;}
        if(owned) await unlink(temporary).catch(() => undefined);
    }
}
async function terminalizeCentralRunArtifact`);
 central=editOnce(central,'        await atomicWrite(this.paths.tasksFile, `${JSON.stringify({ version: TASKS_VERSION, tasks: bounded }, null, 2)}\\n`);',
  '        await atomicWrite(this.paths.tasksFile, `${JSON.stringify({ version: TASKS_VERSION, tasks: bounded }, null, 2)}\\n`,()=>this.assertMutationIdentity(bounded));');
 central="import {quotaOwnerPerform} from '../../features/web-ui/occurrence-quota.mjs';\n"+central;
 for(const [before,call] of [
  ["        await writeFile(temporary, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });","await quotaOwnerPerform(temporary,content,'replace',()=>writeFile(temporary, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 }));"],
  ["        await writeFile(temporary, `${JSON.stringify(claim)}\\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });","await quotaOwnerPerform(temporary,`${JSON.stringify(claim)}\\n`,'replace',()=>writeFile(temporary, `${JSON.stringify(claim)}\\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 }));"],
  ["            temporaryHandle = await open(temporary, 'wx', 0o600);","temporaryHandle = await quotaOwnerPerform(temporary,'','replace',()=>open(temporary, 'wx', 0o600));"],
  ["            await temporaryHandle.writeFile(JSON.stringify(owner), 'utf8');","await quotaOwnerPerform(temporary,JSON.stringify(owner),'replace',()=>temporaryHandle.writeFile(JSON.stringify(owner), 'utf8'));"]]){
  assert.equal(central.split(before).length,2,'unique central writer');central=central.replace(before,'        '+call);
 }
 const start=central.indexOf('    async enqueueAndClaim(input) {'),end=central.indexOf('    async enqueueOrReuse(input) {');
 assert(start>=0&&end>start);let claim=central.slice(start,end);
 for(const [name,original] of [['taskId','randomUUID()'],['executionId','randomUUID()'],['runId','makeRunId(now)'],['ownerToken','makeOwnerToken()']]){
  const anchor=`const ${name} = ${original};`;assert.equal(claim.split(anchor).length,2);
  claim=claim.replace(anchor,`const ${name} = freshReservedIdentity()?.${name} ?? ${original};`);
 }
 central=central.slice(0,start)+claim+central.slice(end);
 central+=`\nexport async function withFreshRegistryLock(globalDirectory,locationId,action) {
    if (!/^[a-f0-9]{64}$/.test(locationId)) throw new Error('invalid fresh location');
    const locksDirectory=join(globalDirectory,'fresh-project-locks',locationId);
    await mkdir(locksDirectory,{recursive:true,mode:0o700});
    if (await realpath(locksDirectory) !== locksDirectory) throw new Error('fresh lock directory alias');
    return withLock({locksDirectory},action);
}\n`;
 native[repository]=central;
 const launcher='dist/features/web-ui/launcher.js';
 let launch=fs.readFileSync(join(source,launcher),'utf8');
 const openRepository='export async function openProjectRepository(globalConfigDirectory, project) {';
 assert.equal(launch.split(openRepository).length,2);
 native[launcher]="import {assertNoFreshAdmission} from './native-fresh-admission.mjs';\n"+
  launch.replace(openRepository,openRepository+'\n    assertNoFreshAdmission(globalConfigDirectory,project.canonicalDirectory);');
 const server='dist/features/web-ui/server.js';
 let http=fs.readFileSync(join(source,server),'utf8');
 const tasks="            if (method === 'GET' && url.pathname === '/api/tasks') {";
 assert.equal(http.split(tasks).length,2,'unique upstream task route required');
 http="import {readFreshLaunchState} from './native-launch-state.mjs';\nimport {launchFreshProject,readFreshAdmission} from './native-fresh-admission.mjs';\n"+http.replace(tasks,
  "            if (method === 'GET' && url.pathname === '/api/fresh-project-launches') {\n"+
  "                sendJson(response, 200, readFreshAdmission(options.globalConfigDirectory, url.searchParams.get('project'), url.searchParams.get('nonce')));\n"+
  "                return;\n            }\n"+
  "            if (method === 'POST' && url.pathname === '/api/fresh-project-launches') {\n"+
  "                requireSessionToken(request, sessionToken);\n"+
  "                sendJson(response, 202, await launchFreshProject(options.globalConfigDirectory, await readJsonBody(request)));\n"+
  "                return;\n            }\n"+
  "            if (method === 'GET' && url.pathname === '/api/fresh-launch-state') {\n"+
  "                sendJson(response, 200, await readFreshLaunchState(options.globalConfigDirectory, projectIdFromQuery(url)));\n"+
  "                return;\n            }\n"+tasks);
 native[server]=http;
 const executor='dist/core/workflow/engine/StepExecutor.js';
 const phase1='            let response = phase1Result.response;';
 let engine=fs.readFileSync(join(source,executor),'utf8');assert.equal(engine.split(phase1).length,2);
 engine="import {recordPhaseResponse} from '../../../features/web-ui/native-phase-evidence.mjs';\n"+engine.replace(phase1,phase1+"\n            recordPhaseResponse(step,state.iteration,1,phase1Result.finalAttempt.sequence,sessionKey,response,baseAgentOptions.sessionId);");
 const snapshotWrite="        writeFileSync(absPath, content, 'utf-8');";
 assert.equal(engine.split(snapshotWrite).length,2);
 engine="import {quotaOwnerPerform} from '../../../features/web-ui/occurrence-quota.mjs';\n"+engine.replace(snapshotWrite,"        quotaOwnerPerform(absPath,content,'replace',()=>writeFileSync(absPath, content, 'utf-8'));");
 native[executor]=engine;
 const report='dist/core/workflow/report-phase-runner.js';
 let reporter=fs.readFileSync(join(source,report),'utf8');
 const phase2="    ctx.onPhaseComplete?.(step, 2, 'report', finalReportContent, response.status, undefined, phaseExecutionId, ctx.iteration);";
 assert.equal(reporter.split(phase2).length,2);
 reporter="import {recordPhaseResponse} from '../../features/web-ui/native-phase-evidence.mjs';\n"+reporter.replace(phase2,
  "    recordPhaseResponse(step,ctx.iteration,2,phaseExecutionId,buildReportAttemptIdentity(step,options,response,ctx).sessionKey,response,options.sessionId,finalReportContent);\n"+phase2);
 native[report]=reporter;
 // Preparation writes occur inside the real worker too. Preserve partial
 // context/bundle evidence when quota-bound; do not let legacy rollback erase it.
 for(const [path,importPath,edits] of [
  ['dist/infra/task/enqueueService.js','../../features/web-ui/occurrence-quota.mjs',[
   ["fs.mkdirSync(tasksDir, { recursive: true });","quotaOwnerPerform(tasksDir,'','directory',()=>fs.mkdirSync(tasksDir, { recursive: true }));"],
   ["            fs.mkdirSync(taskDir);","            if (fs.existsSync(taskDir)) { sequence += 1; continue; }\n            quotaOwnerPerform(taskDir,'','directory',()=>fs.mkdirSync(taskDir));"],
   ["export function cleanupTaskSpecDirectory(taskDir) {","export function cleanupTaskSpecDirectory(taskDir) {\n    if (quotaRetainPreparationFailure(new Error('Task preparation cleanup requires retained evidence'))) return;"],
   ["        fs.writeFileSync(path.join(preparedSpec.taskDir, 'order.md'), options.orderContent ?? taskContent, {\n            encoding: 'utf-8',\n            flag: 'wx',\n        });","        quotaOwnerPerform(path.join(preparedSpec.taskDir, 'order.md'),options.orderContent ?? taskContent,'replace',()=>fs.writeFileSync(path.join(preparedSpec.taskDir, 'order.md'), options.orderContent ?? taskContent, {\n            encoding: 'utf-8',\n            flag: 'wx',\n        }));"],
   ["        cleanupTaskSpecDirectory(preparedSpec.taskDir);","        if (!quotaRetainPreparationFailure(error)) cleanupTaskSpecDirectory(preparedSpec.taskDir);"]]],
  ['dist/features/tasks/execute/taskSpecContext.js','../../web-ui/occurrence-quota.mjs',[
   ["fs.mkdirSync(runPaths.contextTaskAbs, { recursive: true });","quotaOwnerEnsureDirectories(runPaths.contextTaskAbs,[runPaths.contextTaskAbs,...taskSpec.attachmentManifest.filter(entry=>entry.kind==='directory').map(entry=>path.join(runPaths.contextTaskAbs,entry.relativePath))],()=>fs.mkdirSync(runPaths.contextTaskAbs, { recursive: true }));"],
   ["fs.writeFileSync(runPaths.contextTaskOrderAbs, taskSpec.stagedOrderContent, 'utf-8');","quotaOwnerPerform(runPaths.contextTaskOrderAbs,taskSpec.stagedOrderContent,'replace',()=>fs.writeFileSync(runPaths.contextTaskOrderAbs, taskSpec.stagedOrderContent, 'utf-8'));"],
   ["fs.rmSync(runPaths.contextTaskAbs, { recursive: true, force: true });","if (!quotaRetainPreparationFailure(error)) fs.rmSync(runPaths.contextTaskAbs, { recursive: true, force: true });"]]],
  ['dist/features/tasks/attachments.js','../web-ui/occurrence-quota.mjs',[
   ["fs.mkdirSync(attachmentsDir, { recursive: true });","quotaOwnerDirectories(attachmentsDir,[attachmentsDir],()=>fs.mkdirSync(attachmentsDir, { recursive: true }));"],
   ["fs.copyFileSync(attachment.tempPath, destinationPath, fs.constants.COPYFILE_EXCL);","quotaOwnerPerform(destinationPath,fs.readFileSync(attachment.tempPath),'replace',()=>fs.copyFileSync(attachment.tempPath, destinationPath, fs.constants.COPYFILE_EXCL));"],
   ["fs.mkdirSync(destinationPath, { recursive: true });","quotaOwnerDirectories(destinationPath,[destinationPath],()=>fs.mkdirSync(destinationPath, { recursive: true }));"],
   ["fs.mkdirSync(path.dirname(destinationPath), { recursive: true });","quotaOwnerDirectories(path.dirname(destinationPath),[path.dirname(destinationPath)],()=>fs.mkdirSync(path.dirname(destinationPath), { recursive: true }));"],
   ["fs.copyFileSync(sourcePath, destinationPath);","quotaOwnerPerform(destinationPath,fs.readFileSync(sourcePath),'replace',()=>fs.copyFileSync(sourcePath, destinationPath));"]]],
  ['dist/features/tasks/execute/workflowExecutionBundle.js','../../web-ui/occurrence-quota.mjs',[
   ["mkdirSync(dirname(runPaths.workflowBundleAbs), { recursive: true });","quotaOwnerDirectories(dirname(runPaths.workflowBundleAbs),[dirname(runPaths.workflowBundleAbs)],()=>mkdirSync(dirname(runPaths.workflowBundleAbs), { recursive: true }));"],
   ["const temporary = mkdtempSync(join(dirname(runPaths.workflowBundleAbs), '.workflow-bundle-'));","const temporary = quotaOwnerTemporaryTree(dirname(runPaths.workflowBundleAbs),'.workflow-bundle-',['objects','resources']) ?? mkdtempSync(join(dirname(runPaths.workflowBundleAbs), '.workflow-bundle-'));"],
   ["mkdirSync(join(bundleRoot, 'objects'), { recursive: true, mode: 0o700 });","quotaOwnerDirectories(join(bundleRoot,'objects'),[join(bundleRoot,'objects')],()=>mkdirSync(join(bundleRoot, 'objects'), { recursive: true, mode: 0o700 }));"],
   ["mkdirSync(join(bundleRoot, 'resources'), { recursive: true, mode: 0o700 });","quotaOwnerDirectories(join(bundleRoot,'resources'),[join(bundleRoot,'resources')],()=>mkdirSync(join(bundleRoot, 'resources'), { recursive: true, mode: 0o700 }));"],
   ["writeFileSync(join(bundleRoot, 'objects', `${hash}.json`), `${encoded}\\n`, { mode: 0o600 });","quotaOwnerPerform(join(bundleRoot, 'objects', `${hash}.json`),`${encoded}\\n`,'replace',()=>writeFileSync(join(bundleRoot, 'objects', `${hash}.json`), `${encoded}\\n`, { mode: 0o600 }));"],
   ["writeFileSync(join(bundleRoot, 'resources', hash), bytes, { mode: 0o600 });","quotaOwnerPerform(join(bundleRoot, 'resources', hash),bytes,'replace',()=>writeFileSync(join(bundleRoot, 'resources', hash), bytes, { mode: 0o600 }));"],
   ["writeFileSync(join(bundleRoot, 'manifest.json'), `${manifest}\\n`, { mode: 0o600 });","quotaOwnerPerform(join(bundleRoot, 'manifest.json'),`${manifest}\\n`,'replace',()=>writeFileSync(join(bundleRoot, 'manifest.json'), `${manifest}\\n`, { mode: 0o600 }));"],
   ["writeFileSync(join(bundleRoot, 'manifest.sha256'), `${sha256(manifest)}\\n`, { mode: 0o600 });","quotaOwnerPerform(join(bundleRoot, 'manifest.sha256'),`${sha256(manifest)}\\n`,'replace',()=>writeFileSync(join(bundleRoot, 'manifest.sha256'), `${sha256(manifest)}\\n`, { mode: 0o600 }));"],
   ["rmSync(temporary, { recursive: true, force: true });","if (!quotaRetainPreparationFailure(error)) rmSync(temporary, { recursive: true, force: true });"]]]]){
  let text=fs.readFileSync(join(source,path),'utf8');
  for(const [before,after] of edits){assert.equal(text.split(before).length,2,'unique preparation writer: '+path);text=text.replace(before,after);}
  const extra=path.endsWith('/workflowExecutionBundle.js')?',quotaOwnerDirectories,quotaOwnerTemporaryTree':path.endsWith('/attachments.js')?',quotaOwnerDirectories':path.endsWith('/taskSpecContext.js')?',quotaOwnerEnsureDirectories':'';
  native[path]=`import {quotaOwnerPerform,quotaRetainPreparationFailure${extra}} from '${importPath}';\n`+text;
 }
 return native;
}
export function verifyFreshRuntime(runtime){
 const source=originalUpstream(),expected=new Map(runtimeTree(source).entries.map(e=>[e.path,e]));
 for(const [path,content] of Object.entries(freshRuntimeSources(source)))expected.set(path,{path,type:'file',sha256:sha256(content),bytes:Buffer.byteLength(content)});
 const actual=runtimeTree(runtime),order=(a,b)=>a.path<b.path?-1:a.path>b.path?1:0;
 assert.deepEqual(actual.entries.filter(e=>!['native-controls-receipt.json','fresh-runtime-receipt.json'].includes(e.path)).sort(order),[...expected.values()].sort(order),'Fresh runtime differs from full upstream and recipe');
 const receipt=JSON.parse(fs.readFileSync(join(runtime,'fresh-runtime-receipt.json')));
 assert.equal(receipt.schemaVersion,1);assert.equal(receipt.upstreamDigest,runtimeTree(source).digest);
 assert.deepEqual(receipt.replacements,Object.fromEntries(Object.entries(freshRuntimeSources(source)).map(([p,c])=>[p,sha256(c)])));
 return actual;
}
export function prepareFreshRuntime(destination){
 const source=originalUpstream();prepare(source,destination,{cloneFrom:fs.realpathSync(join(root,'node_modules/takt'))});
 const replacement=freshRuntimeSources(source);
 for(const [p,c] of Object.entries(replacement))fs.writeFileSync(join(destination,p),c);
 fs.writeFileSync(join(destination,'fresh-runtime-receipt.json'),JSON.stringify({schemaVersion:1,upstreamDigest:runtimeTree(source).digest,replacements:Object.fromEntries(Object.entries(replacement).map(([p,c])=>[p,sha256(c)]))},null,2)+'\n');
 return verifyFreshRuntime(destination);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const [mode,path]=process.argv.slice(2);assert(path&&['prepare','verify'].includes(mode),'fresh-runtime.mjs prepare|verify PATH');
 const result=mode==='prepare'?prepareFreshRuntime(resolve(path)):verifyFreshRuntime(resolve(path));
 console.log(JSON.stringify({digest:result.digest,entries:result.entries.length}));
}
