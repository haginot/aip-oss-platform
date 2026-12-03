import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join,dirname} from 'node:path';
import {createRequire,isBuiltin} from 'node:module';
import {runtimeTree,digest} from './runtime-tree.mjs';
export function describeRuntime(packageRoot) {
  packageRoot=fs.realpathSync(packageRoot);
  const queue=[packageRoot], seen=new Set(), dependencies=[];
  while(queue.length){
    const base=queue.shift();if(seen.has(base))continue;seen.add(base);
    const json=JSON.parse(fs.readFileSync(join(base,'package.json'))), require=createRequire(join(base,'package.json'));
    dependencies.push({root:base,name:json.name,version:json.version,manifest:runtimeTree(base)});
    for(const name of Object.keys(json.dependencies??{}).sort()){
      if(isBuiltin(name))continue; // Bound by the Node executable hash.
      // Package exports may be import-only or omit package.json. Resolve the
      // package directory using Node's actual search path, then bind all bytes.
      const entry=require.resolve.paths(name).map(p=>join(p,name,'package.json')).find(p=>fs.existsSync(p));
      assert(entry,'Unresolved runtime dependency '+name);
      const p=dirname(fs.realpathSync(entry));
      assert.equal(JSON.parse(fs.readFileSync(entry)).name,name,'dependency package identity');
      queue.push(p);
    }
  }
  dependencies.sort((a,b)=>a.root.localeCompare(b.root,'en'));
  const node=fs.realpathSync(process.execPath);
  // TAKT 0.71 loads Codex from the managed global generation, not from its
  // declared production dependency tree. Bind that entire resolved generation.
  const global=fs.realpathSync(join(process.env.HOME,'.takt')),managedRoot=join(global,'codex');
  let managedCodex=null;
  if(fs.existsSync(managedRoot)){
    assert(!fs.existsSync(join(managedRoot,'.sdk-publication.json')),'managed SDK publication is incomplete');
    const current=join(managedRoot,'sdk');assert(fs.lstatSync(current).isSymbolicLink(),'managed current generation must be a link');
    const directory=fs.realpathSync(current);assert.equal(dirname(directory),fs.realpathSync(managedRoot),'managed generation escapes root');
    const tree=runtimeTree(directory),marker=JSON.parse(fs.readFileSync(join(directory,'.ready.json')));
    assert.equal(marker.manifestSha256,digest(fs.readFileSync(join(directory,'package.json'))),'managed manifest changed');
    assert.equal(marker.lockSha256,digest(fs.readFileSync(join(directory,'package-lock.json'))),'managed lock changed');
    for(const [path,sha256] of Object.entries(marker.files))assert.equal(tree.entries.find(e=>e.path===path)?.sha256,sha256,'managed executable/SDK changed');
    managedCodex={directory,manifest:tree};
  }
  return {packageRoot,node:{path:node,version:process.version,sha256:digest(fs.readFileSync(node))},dependencies,managedCodex};
}
