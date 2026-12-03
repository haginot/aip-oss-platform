import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {browserToolchain} from '../../scripts/enterprise/browser-toolchain.mjs';
import {runtimeTree} from '../../scripts/native-controls/runtime-tree.mjs';

test('browser authority includes the complete distribution and rejects stale or foreign configuration',t=>{
 const root=fs.mkdtempSync(join(tmpdir(),'browser-binding-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const directory=join(root,'distribution');fs.mkdirSync(directory);fs.mkdirSync(join(root,'config'));
 fs.writeFileSync(join(directory,'browser'),'#!/bin/sh\nexit 0\n',{mode:0o700});fs.writeFileSync(join(directory,'library.dat'),'original library');
 const config={schemaVersion:1,purpose:'FRESH_BROWSER_INSTALLATION',platform:process.platform,arch:process.arch,directory,executable:'browser',treeSha256:runtimeTree(directory).digest};
 const save=value=>fs.writeFileSync(join(root,'config/fresh-browser.json'),JSON.stringify(value));save(config);
 assert.equal(browserToolchain(root).executable.target,join(directory,'browser'));
 fs.writeFileSync(join(directory,'library.dat'),'changed library');assert.throws(()=>browserToolchain(root),/installation changed/);
 fs.writeFileSync(join(directory,'library.dat'),'original library');fs.writeFileSync(join(directory,'browser'),'#!/bin/sh\nexit 1\n');assert.throws(()=>browserToolchain(root),/installation changed/);
 save({...config,platform:'foreign'});assert.throws(()=>browserToolchain(root),/platform/);
 save({...config,executable:'../outside'});assert.throws(()=>browserToolchain(root));
 fs.unlinkSync(join(root,'config/fresh-browser.json'));assert.throws(()=>browserToolchain(root),{code:'ENOENT'});
});
