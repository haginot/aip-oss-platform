// Portable real-process test worker. Never imported by an operator runner.
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createFixtureCoordination} from './fixture-coordination.mjs';

const config=JSON.parse(process.argv[2]);
if(config.mode==='census'){
 const {hostExportAllocatedBytes}=await import('./host-export-allocation.mjs');
 const {coordinationSources}=await import('./fixture-coordination.mjs');
 const {systemDirectoryRuntime}=await import('../../scripts/enterprise/system-directory-runtime.mjs');
 const {hash}=await import('../../scripts/enterprise/evidence.mjs');
 const files=[...new Set([...coordinationSources,'tests/native-controls/host-export-directory.rb','tests/native-controls/host-export-directory.mjs'])].map(path=>{
  const raw=fs.readFileSync(new URL('../../'+path,import.meta.url));return {path,bytes:raw.length,sha256:hash(raw)};
 });
 const manifest={purpose:'FRESH_ENTRY_RELEASE_SOURCE',directoryRuntime:systemDirectoryRuntime(),files};
 process.stdout.write('census-ready\n');
 const bytes=hostExportAllocatedBytes(config.root,manifest);
 process.stdout.write(JSON.stringify({bytes})+'\n');
 process.exit(0);
}
let source=fs.readFileSync(new URL('./fixture-coordination.rb',import.meta.url),'utf8');
if(config.command){
 // Only the unit-test source substitutes the fixed, harmless Ruby command.
 // Production retains the exact hdiutil/plutil allowlist.
 source=source.replace('# The supervisor is detached',
  'argv = '+JSON.stringify(['/usr/bin/ruby','--disable-gems','--disable-rubyopt','-e',config.command])+'\n# The supervisor is detached');
 source='File.write('+JSON.stringify(config.root+'/helper.json')+', Process.pid.to_s);\n'+source;
}
const run=(file,args,options)=>spawnSync(file,args,{...options,
 ...(config.transportTimeout?{timeout:config.transportTimeout}:{})});
const lease=createFixtureCoordination({executable:'/usr/bin/ruby',source},run)(config.root);
try{
 lease[config.mode??'exclusive']();
 process.stdout.write('held\n');
 if(config.command){
  const out=lease.execute('/usr/bin/plutil',['-convert','json','-o','-','-'],{input:'',timeout:config.timeout??1500});
  process.stdout.write(JSON.stringify({output:out})+'\n');
  if(config.wait) await new Promise(resolve=>process.stdin.once('data',resolve));
 } else if(config.wait) await new Promise(resolve=>process.stdin.once('data',resolve));
}catch(error){process.stderr.write(error.message+'\n');process.exitCode=1;}
finally{lease.close();}
