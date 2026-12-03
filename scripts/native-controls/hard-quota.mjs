// Kernel enforcement for direct writes, including detached descendants. Limits
// are verified mounts, not a du sampler, stdio limit or monkeypatched fs API.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {dirname} from 'node:path';
export function inspectHardDomain(domain){
 assert.equal(process.platform,'darwin','qualified hard quotas require Darwin');
 const p=domain.path,s=fs.lstatSync(p),v=fs.statfsSync(p);
 assert(s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync(p)===p,'hard domain must be canonical');
 assert.equal(s.uid,process.getuid(),'hard domain owner');
 assert.equal(s.dev,domain.device,'hard domain device changed');assert.equal(s.ino,domain.inode,'hard domain inode changed');
 assert.notEqual(s.dev,fs.statSync(dirname(p)).dev,'hard domain is not a mount');
 const capacity=v.blocks*v.bsize;
 assert(Number.isSafeInteger(domain.bytes)&&domain.bytes>0&&capacity>0&&capacity<=domain.bytes,'hard domain exceeds reservation');
 return {path:p,device:s.dev,inode:s.ino,capacity,available:v.bavail*v.bsize};
}
export function domainPolicy(domains,{readonly=false}={}){
 assert.equal(typeof readonly,'boolean','explicit quota access mode required');
 assert(domains.length>0&&domains.length<=8,'explicit writable domains required');
 const actual=domains.map(inspectHardDomain);assert.equal(new Set(actual.map(d=>d.device)).size,actual.length,'duplicate quota device');
 // Nested mounts remain independently capped. Callers must exclude authority
 // mounts from every writable ancestor (the central binder enforces this).
 return {policy:'(version 1)\n(allow default)\n(deny file-write*)\n'+
  '(allow file-write* (literal "/dev/null") '+(readonly?'':actual.map((_,n)=>`(subpath (param "Q${n}"))`).join(' '))+')\n'+
  '(allow process-exec (literal "/bin/ps") (with no-sandbox))',
  args:actual.flatMap((d,n)=>['-D',`Q${n}=${d.path}`]),domains:actual};
}
export function quotaCommand(domains,command,args,options){
 const boundary=domainPolicy(domains,options);
 assert(typeof command==='string'&&command.startsWith('/')&&!command.includes('\0'),'absolute quota executable required');
 assert(args.every(a=>typeof a==='string'&&!a.includes('\0')),'quota arguments');
 return {command:'/usr/bin/sandbox-exec',args:['-p',boundary.policy,...boundary.args,command,...args],domains:boundary.domains};
}
export function assertPrivateStdio(options){
 const stdio=options?.stdio??['pipe','pipe','pipe'];
 assert(Array.isArray(stdio)&&stdio.length===3&&stdio.every(s=>s==='pipe'||s==='ignore'),'quota process cannot inherit writable descriptors');
}
