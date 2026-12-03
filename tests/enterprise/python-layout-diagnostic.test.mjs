import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {pythonStandardLibrary} from '../../scripts/enterprise/executable-closure.mjs';
test('Python refusal identifies selected alias and resolved rejected target without widening the framework boundary',t=>{
 const root=fs.mkdtempSync(join(tmpdir(),'python-layout-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const suffix of ['bin/python3.14','Frameworks/Python.framework/Versions/3.14/bin/python3','Frameworks/Python.framework/Versions/3.14/Resources/Python.app/Contents/MacOS/Python','Frameworks/Python.framework/Versions/3.14/bin/python3.14-extra']){
  const target=join(root,suffix),alias=join(root,'selected-python');fs.mkdirSync(join(target,'..'),{recursive:true});fs.writeFileSync(target,'not executed');fs.symlinkSync(target,alias);
  assert.throws(()=>pythonStandardLibrary(alias),e=>e.message.includes('unreviewed Python installation layout')&&e.message.includes(JSON.stringify(alias))&&e.message.includes(JSON.stringify(target)));
  fs.unlinkSync(alias);
 }
});
test('exact approved framework layout retains standard library byte binding and escaping alias rejection',t=>{
 const root=fs.mkdtempSync(join(tmpdir(),'python-binding-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const prefix=join(root,'Frameworks/Python.framework/Versions/3.14'),exe=join(prefix,'bin/python3.14'),lib=join(prefix,'lib/python3.14');
 fs.mkdirSync(join(prefix,'bin'),{recursive:true});fs.mkdirSync(lib,{recursive:true});fs.writeFileSync(exe,'not executed');
 const source=join(lib,'reviewed.py');fs.writeFileSync(source,'first bytes');
 const before=pythonStandardLibrary(exe);assert.equal(before.files[0].sha256,createHash('sha256').update('first bytes').digest('hex'));
 fs.writeFileSync(source,'changed bytes');assert.notDeepEqual(pythonStandardLibrary(exe),before);
 fs.symlinkSync(exe,join(lib,'escape'));assert.throws(()=>pythonStandardLibrary(exe),/alias escapes/);
});
