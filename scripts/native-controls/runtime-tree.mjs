import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join, relative, isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
// Inventory links as links; never silently follow a link out of a package.
export function runtimeTree(base) {
  base = fs.realpathSync(base);
  const entries = [];
  function walk(rel = '') {
    for (const name of fs.readdirSync(join(base, rel)).sort()) {
      const path = join(rel, name), absolute = join(base, path), stat = fs.lstatSync(absolute);
      if (stat.isSymbolicLink()) {
        const target = fs.readlinkSync(absolute), local = relative(base, fs.realpathSync(absolute));
        assert(!isAbsolute(local) && local !== '..' && !local.startsWith('../'), `Runtime link escapes package: ${path}`);
        entries.push({path, type: 'symlink', target});
      } else if (stat.isDirectory()) walk(path);
      else {
        assert(stat.isFile(), `Unexpected runtime type: ${path}`);
        entries.push({path, type: 'file', sha256: digest(fs.readFileSync(absolute)), bytes: stat.size});
      }
    }
  }
  walk();
  return {digest: digest(JSON.stringify(entries)), entries};
}
