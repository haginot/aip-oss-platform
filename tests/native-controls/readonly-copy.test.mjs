import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {originalUpstream,prepare,root,manifest} from '../../scripts/native-controls/patch.mjs';
import {prepareFreshRuntime,verifyFreshRuntime} from '../../scripts/native-controls/fresh-runtime.mjs';
import {runtimeTree} from '../../scripts/native-controls/runtime-tree.mjs';

function identities(base) {
  const entries=[];
  function visit(path='') {
    const absolute=join(base,path),st=fs.lstatSync(absolute);
    entries.push({path,dev:st.dev,ino:st.ino,mode:st.mode,nlink:st.nlink,
      type:st.isDirectory()?'directory':st.isSymbolicLink()?'symlink':'file'});
    if(st.isDirectory())for(const name of fs.readdirSync(absolute).sort())visit(join(path,name));
  }
  visit();
  return entries;
}

// A fixture is registered immediately after exclusive creation. Never remove a
// path whose root identity has changed, and never follow links during cleanup.
function withFixture(action) {
  const base=fs.mkdtempSync(join(fs.realpathSync(root),'.readonly-copy-'));
  const identity=fs.lstatSync(base);
  try { return action(base); }
  finally {
    const current=fs.lstatSync(base);
    assert(current.isDirectory()&&!current.isSymbolicLink());
    assert.equal(current.dev,identity.dev,'cleanup fixture device');
    assert.equal(current.ino,identity.ino,'cleanup fixture inode');
    fs.rmSync(base,{recursive:true});
  }
}

test('immutable official upstream copies remain writable through native and fresh recipes',()=>{
  const source=originalUpstream(),beforeTree=runtimeTree(source),before=identities(source);
  assert.equal(manifest.version,'0.76.1');
  assert(before.some(e=>e.type==='directory'&&(e.mode&0o777)===0o555),'actual immutable directory');
  assert(before.some(e=>e.type==='file'&&(e.mode&0o777)===0o444),'actual immutable file');
  const sourceInodes=new Set(before.map(e=>`${e.dev}:${e.ino}`));
  function checkCopy(destination) {
    const copied=new Map(identities(destination).map(e=>[e.path,e]));
    for(const original of before) {
      const copy=copied.get(original.path);
      assert(copy,original.path);
      assert.equal(copy.type,original.type,original.path);
      assert(!sourceInodes.has(`${copy.dev}:${copy.ino}`),'source/copy inode separation: '+original.path);
      if(copy.type==='symlink') {
        assert.equal(fs.readlinkSync(join(destination,copy.path)),fs.readlinkSync(join(source,original.path)));
      } else {
        assert.equal(copy.mode&0o555,original.mode&0o555,'retain read/execute: '+original.path);
        assert(copy.mode&0o200,'owner writable: '+original.path);
        if(copy.type==='file')assert.equal(copy.nlink,1,'no hardlinks: '+original.path);
      }
    }
  }
  try {
    // Sequential full copies bound peak fixture storage to one runtime.
    for(const route of ['clone','fallback','clone-miss'])withFixture(base=>{
      const destination=join(base,'runtime');
      const empty=join(base,'empty');fs.mkdirSync(empty);
      const options=route==='clone'?{cloneFrom:source}:route==='clone-miss'?{cloneFrom:empty}:{};
      const receipt=prepare(source,destination,options);
      assert.equal(receipt.version,'0.76.1');
      checkCopy(destination);
      const saved=runtimeTree(destination),savedIdentities=identities(destination);
      assert.throws(()=>prepare(source,destination,options),/already exists/);
      assert.deepEqual(runtimeTree(destination),saved);
      assert.deepEqual(identities(destination),savedIdentities);
      const alias=join(base,'alias');fs.symlinkSync(base,alias);
      assert.throws(()=>prepare(source,join(alias,'rejected'),options),/must not contain symlinks/);
      assert(!fs.existsSync(join(base,'rejected')));
    });
    withFixture(base=>{
      const destination=join(base,'runtime');
      const prepared=prepareFreshRuntime(destination);
      assert.equal(verifyFreshRuntime(destination).digest,prepared.digest);
      checkCopy(destination);
    });
  } finally {
    assert.deepEqual(runtimeTree(source),beforeTree,'original source content and links unchanged');
    assert.deepEqual(identities(source),before,'original source modes and identities unchanged');
  }
});
