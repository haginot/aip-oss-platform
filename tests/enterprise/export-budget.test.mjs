import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {allocation,observeExportBudget,verifyReservedImage} from '../../scripts/native-controls/export-budget.mjs';
function fixture(t){
 const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'export-budget-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const image=join(root,'run.sparseimage'),output=join(root,'output');fs.writeFileSync(image,Buffer.alloc(1024**2,1));
 const st=fs.statSync(image),binding={path:image,device:st.dev,inode:st.ino};
 const images=[{'image-path':image,'owner-uid':process.getuid(),writeable:true,blocksize:512,blockcount:4096,'system-entities':[{'mount-point':'/fixture-mount'}]}];
 const args={exportRoot:root,output,backingImage:binding,domain:'/fixture-mount',domainBytes:2*1024**2,exportBytes:512*1024,temporaryBytes:256*1024};
 return {root,image,output,binding,images,args};
}
test('exact live image charged once; sibling evidence and full pending fixture remain charged',t=>{
 const f=fixture(t);assert(allocation([f.root])>f.args.exportBytes);
 const first=observeExportBudget(f.args,f.images);assert(first.charged>=256*1024);
 fs.mkdirSync(f.output);assert(observeExportBudget(f.args,f.images).charged>=first.charged);
 fs.writeFileSync(join(f.output,'early-proof'),Buffer.alloc(1024,1));
 assert(observeExportBudget(f.args,f.images).charged>=first.charged);
 fs.writeFileSync(join(f.root,'failed-proof'),Buffer.alloc(300*1024,2));
 assert.throws(()=>observeExportBudget(f.args,f.images),/export reservation/);
});
test('wrong mount, ambiguous authority, replaced inode and image alias fail closed',t=>{
 const f=fixture(t),verify=(b=f.binding,images=f.images)=>verifyReservedImage(b,images,'/fixture-mount',2*1024**2);
 for(const images of [[],[...f.images,...f.images],[{...f.images[0],'image-path':join(f.root,'other')}]])assert.throws(()=>verify(f.binding,images));
 fs.renameSync(f.image,f.image+'.old');fs.writeFileSync(f.image,'replacement');assert.throws(()=>verify(),/inode changed/);
 fs.unlinkSync(f.image);fs.symlinkSync(f.image+'.old',f.image);assert.throws(()=>verify(),/regular inode/);
});
test('large temporary output stays charged and unrelated symlink is never traversed',t=>{
 const f=fixture(t);fs.mkdirSync(f.output);fs.writeFileSync(join(f.output,'full'),Buffer.alloc(600*1024,3));
 assert.throws(()=>observeExportBudget(f.args,f.images),/export reservation/);
 const before=allocation([f.root]);fs.symlinkSync('/does/not/exist',join(f.root,'history-link'));
 assert(allocation([f.root])>=before);assert.throws(()=>allocation([f.root,f.output]),/overlapping/);
});
test('backing container framing consumes exports while the strict legacy verifier still refuses',t=>{
 const f=fixture(t),first=observeExportBudget(f.args,f.images);
 fs.writeFileSync(f.image,Buffer.alloc(f.args.domainBytes+4096,1));
 const result=observeExportBudget(f.args,f.images);
 assert.equal(result.backingOverheadBytes,4096);
 assert.equal(result.charged,first.charged+4096);
 assert.throws(()=>verifyReservedImage(f.binding,f.images,f.args.domain,f.args.domainBytes),/backing allocation/);
 assert.throws(()=>observeExportBudget({...f.args,exportBytes:result.charged-1},f.images),/export reservation/);
 assert.equal(observeExportBudget({...f.args,exportBytes:result.charged},f.images).charged,result.charged);
 // Future sparse allocation is reserved before it can consume export space.
 fs.truncateSync(f.image,f.args.domainBytes+128*1024);
 const sparse=observeExportBudget(f.args,f.images);assert.equal(sparse.backingOverheadBytes,128*1024);
 fs.truncateSync(f.image,f.args.domainBytes+f.args.exportBytes);
 assert.throws(()=>observeExportBudget(f.args,f.images),/export reservation/);
});
test('accounting for framing never allows an oversized or falsely identified live image',t=>{
 const f=fixture(t);fs.writeFileSync(f.image,Buffer.alloc(f.args.domainBytes+4096,1));
 const large=[{...f.images[0],blockcount:f.images[0].blockcount+1}];
 assert.throws(()=>observeExportBudget(f.args,large),/exceeds live reservation/);
 assert.throws(()=>observeExportBudget(f.args,[...f.images,...f.images]),/ambiguous/);
 fs.renameSync(f.image,f.image+'.old');fs.writeFileSync(f.image,Buffer.alloc(f.args.domainBytes+4096,1));
 assert.throws(()=>observeExportBudget(f.args,f.images),/inode changed/);
});
