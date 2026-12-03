import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {assertNoFreshHistory} from '../../scripts/enterprise/fresh-history.mjs';
test('fresh admission allows an empty provisioned output directory and rejects every existing history entry without mutation',()=>{
 const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'fresh-history-'))),out=join(root,'evidence/enterprise');
 try{
  assertNoFreshHistory(root);fs.mkdirSync(out,{recursive:true});assertNoFreshHistory(root);
  for(const name of ['index.json','receipt.json','unknown']){
   fs.writeFileSync(join(out,name),'retained');assert.throws(()=>assertNoFreshHistory(root),/history/);
   assert.deepEqual(fs.readdirSync(out),[name]);assert.equal(fs.readFileSync(join(out,name),'utf8'),'retained');fs.unlinkSync(join(out,name));
  }
  fs.rmdirSync(out);fs.symlinkSync(root,out);assert.throws(()=>assertNoFreshHistory(root),/alias/);fs.unlinkSync(out);
  fs.mkdirSync(join(root,'work/enterprise'),{recursive:true});fs.writeFileSync(join(root,'work/enterprise/progress.json'),'{}');
  assert.throws(()=>assertNoFreshHistory(root),/history/);assert.equal(fs.readFileSync(join(root,'work/enterprise/progress.json'),'utf8'),'{}');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
