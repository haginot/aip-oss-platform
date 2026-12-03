// Read-only host admission. A mounted image is charged to its live reservation,
// not again as an export. Only the exact, independently observed backing inode
// may be excluded; siblings, failed outputs and temporary overlap still count.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
const inside=(path,root)=>path===root||path.startsWith(root+'/');
export function allocation(paths,excluded=[]){
 const roots=paths.map(p=>fs.realpathSync(p)).sort(),seen=new Set(),skip=new Set(excluded);
 for(let n=1;n<roots.length;n++)assert(!inside(roots[n],roots[n-1]),'overlapping allocation roots');
 const walk=(p,dev)=>{if(skip.has(p))return 0;
  const s=fs.lstatSync(p),key=s.dev+':'+s.ino;
  if(s.dev!==dev||seen.has(key))return 0;seen.add(key);
  let size=s.blocks*512;assert(Number.isSafeInteger(size)&&size>=0,'allocation unavailable');
  if(s.isDirectory())for(const name of fs.readdirSync(p))size+=walk(join(p,name),dev);
  return size;
 };
 return roots.reduce((n,p)=>n+walk(p,fs.statSync(p).dev),0);
}
function inspectReservedImage(binding,images,domain,domainBytes){
 assert(binding&&binding.path,'exact reserved backing image required');
 const st=fs.lstatSync(binding.path);
 assert(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1,'backing image must be a single regular inode');
 assert.equal(fs.realpathSync(binding.path),binding.path,'backing image alias');
 assert.equal(st.dev,binding.device,'backing image device changed');
 assert.equal(st.ino,binding.inode,'backing image inode changed');
 assert.equal(st.uid,process.getuid(),'backing image owner');
 const matches=images.filter(i=>i['system-entities']?.some(e=>e['mount-point']===domain));
 assert.equal(matches.length,1,'ambiguous or missing mounted image');
 const image=matches[0];assert.equal(image['image-path'],binding.path,'backing image is not the reserved mount');
 assert.equal(image['owner-uid'],process.getuid(),'mounted image owner');
 assert.equal(image.writeable,true,'reserved image is not writable');
 assert(Number.isSafeInteger(image.blockcount)&&Number.isSafeInteger(image.blocksize),'image capacity unavailable');
 assert(image.blockcount*image.blocksize>0&&image.blockcount*image.blocksize<=domainBytes,'backing image exceeds live reservation');
 const blockBytes=fs.statfsSync(binding.path).bsize;
 const allocatedBytes=st.blocks*512,extentBytes=Math.max(allocatedBytes,Math.ceil(st.size/blockBytes)*blockBytes);
 assert(Number.isSafeInteger(extentBytes)&&extentBytes>=0,'backing allocation unavailable');
 return {path:binding.path,allocatedBytes,extentBytes};
}
// Preserve the original strict verifier for callers requiring the entire
// backing allocation to fit the live reservation alone.
export function verifyReservedImage(binding,images,domain,domainBytes){
 const image=inspectReservedImage(binding,images,domain,domainBytes);
 assert(image.allocatedBytes<=domainBytes,'backing allocation exceeds live reservation');
 return image.path;
}
export function mountedImages(){
 const info=spawnSync('/usr/bin/hdiutil',['info','-plist'],{encoding:'utf8',maxBuffer:1024**2,timeout:10000});
 assert.equal(info.status,0,'hdiutil image observation failed');
 const json=spawnSync('/usr/bin/plutil',['-convert','json','-o','-','-'],{input:info.stdout,encoding:'utf8',maxBuffer:1024**2,timeout:10000});
 assert.equal(json.status,0,'image observation decode failed');return JSON.parse(json.stdout).images;
}
export function observeExportBudget({exportRoot,output,backingImage,domain,domainBytes,exportBytes,temporaryBytes},images=mountedImages()){
 assert.equal(fs.realpathSync(exportRoot),exportRoot,'export root alias');
 assert(inside(output,exportRoot)&&output!==exportRoot,'output outside exports');
 const image=inspectReservedImage(backingImage,images,domain,domainBytes),excluded=image.path;
 assert(inside(excluded,exportRoot)&&!inside(excluded,output),'backing image outside export accounting');
 if(fs.existsSync(output))assert(fs.lstatSync(output).isDirectory()&&fs.realpathSync(output)===output,'output alias');
 const retained=allocation([exportRoot],[excluded,output]);
 const temporary=fs.existsSync(output)?allocation([output]):0;
 // Reserve the whole still-live fixture even after its output directory exists.
 // A sparse image's container has framing outside the filesystem capacity.
 // Reserve its full observed extent (including currently sparse blocks), not
 // only its allocation today. Charge every excess byte to the existing export
 // envelope; this neither enlarges the live domain nor excludes the overhead.
 const backingOverheadBytes=Math.max(0,image.extentBytes-domainBytes);
 const charged=retained+backingOverheadBytes+Math.max(temporaryBytes,temporary);
 assert(charged<=exportBytes,'host export reservation');
 return {retained,temporary,temporaryReserved:temporaryBytes,backingOverheadBytes,
  backingAllocatedBytes:image.allocatedBytes,backingExtentBytes:image.extentBytes,charged,excludedBackingImage:excluded};
}
