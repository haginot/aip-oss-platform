// Export accounting only. This is not the generic retention allocation policy.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {dirname, join, resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
import {bindDirectoryReader, DirectoryDeviceChange} from './host-export-directory.mjs';
import {coordinationAuthority, bindFixtureCoordination} from './fixture-coordination.mjs';

const MiB = 1024 ** 2;
function plist(args) {
  const raw = execFileSync('/usr/bin/hdiutil', args, {
    encoding: 'utf8', input: '', timeout: 10000, maxBuffer: 4 * MiB,
  });
  return JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], {
    input: raw, encoding: 'utf8', timeout: 10000, maxBuffer: 4 * MiB,
  }));
}
const system = {
  disk: fs,
  inventory: () => process.platform === 'darwin' ? plist(['info', '-plist']) : {images: []},
  imageInfo: image => plist(['imageinfo', '-plist', image]),
};

// Explicit module-only injection for portable topology unit tests. Neither the
// CLI request nor hostExportAllocatedBytes accepts filesystem/inventory/timing hooks.
export function createHostExportAllocationCounter({disk, inventory, imageInfo, directory,
  clock = () => performance.now(),
  wait = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
}) {
  return function count(root) {
    assert.equal(resolve(root), root, 'canonical export root required');
    const inside = path => typeof path === 'string' && path.startsWith(root + '/');
    const canonical = path => assert.equal(disk.realpathSync(path), path, 'allocation path alias');
    canonical(root);
    const rootStat = disk.lstatSync(root);
    assert(rootStat.isDirectory() && !rootStat.isSymbolicLink(), 'export root directory required');
    const device = rootStat.dev, allocations = new Map(), owners = new Map(), images = new Set(), emptyDirectories = new Set();
    const identity = st => [st.dev, st.ino, st.mode, st.uid, st.gid];
    const ownership = st => [...identity(st), st.nlink];
    const stamp = st => [...ownership(st), st.size, st.blocks, st.mtimeMs, st.ctimeMs];
    let total = 0, allocationChanged = false;
    function charge(st) {
      const key = st.dev + ':' + st.ino, bytes = st.blocks * 512;
      assert(Number.isSafeInteger(bytes) && bytes >= 0, 'allocated physical blocks unavailable');
      const previous = allocations.get(key);
      if (previous) {
        allocationChanged ||= previous.last !== bytes;
        total += Math.max(0, bytes - previous.maximum);
        previous.maximum = Math.max(previous.maximum, bytes);
        previous.last = bytes;
      } else {
        allocations.set(key, {last: bytes, maximum: bytes});
        total += bytes;
      }
      assert(Number.isSafeInteger(total), 'export allocation overflow');
    }
    function own(path, st) {
      const value = st.isFile() ? ownership(st) : identity(st);
      if (owners.has(path)) assert.deepEqual(value, owners.get(path), 'export ownership race');
      else owners.set(path, value);
    }
    own(root, rootStat); charge(rootStat);
    const metadataImages = new Set();
    function authenticateImage(image, metadata = true) {
      canonical(image);
      const backing = disk.lstatSync(image);
      assert(backing.isFile() && !backing.isSymbolicLink() && backing.nlink === 1 && backing.dev === device, 'unsafe backing image ownership race');
      own(image, backing); charge(backing);
      if (!metadata) return;
      metadataImages.add(image);
      const info = imageInfo(image);
      assert.equal(info?.['Size Information']?.['Total Bytes'], 64 * MiB, 'backing image must have original 64 MiB capacity');
      return info;
    }
    // Only relevant inventory is compared. Global image/device uniqueness is
    // still mandatory for every relevant entry.
    // Observed zero-mount attach/detach windows were ~100/~150 ms. Keep two
    // resamples, paced at 175 ms, with 400 ms wall time including sampling work.
    // All three censuses and transition checks share this nonrenewable budget.
    let inventoryResamples = 2, inventoryDeadline;
    function publishedDevice(path) {
      try { return disk.lstatSync(path); }
      catch (error) {
        // Only a published device lookup may disappear during the lifecycle.
        // Missing nodes provide no rdev or boundary authority.
        if (error.code !== 'ENOENT') throw error;
        return null;
      }
    }
    function authenticate(pending = new Map()) {
      const sampledAt = clock();
      if (inventoryDeadline !== undefined) assert(sampledAt <= inventoryDeadline, 'ambiguous or missing fixture mount');
      const current = inventory(), boundaries = new Map(), missing = new Map();
      assert(current && Array.isArray(current.images), 'invalid image inventory');
      for (const entry of current.images) {
        assert(entry && typeof entry['image-path'] === 'string' && Array.isArray(entry['system-entities']), 'invalid image inventory entry');
        for (const entity of entry['system-entities']) assert(entity && typeof entity === 'object', 'invalid image inventory entity');
      }
      for (const entry of current.images) {
        const mounts = entry['system-entities'].filter(e => e['mount-point'] !== undefined);
        if (!inside(entry['image-path']) && !mounts.some(e => inside(e['mount-point']) || e['mount-point'] === root)) continue;
        if (mounts.length === 0) {
          const image = entry['image-path'], base = dirname(image), mount = join(base, 'mount');
          assert.equal(image, join(base, 'bounded.sparseimage'), 'foreign fixture image');
          assert(/^volume-[A-Za-z0-9]+$/.test(base.slice(base.lastIndexOf('/') + 1)) && dirname(base).endsWith('/observations'), 'unexpected fixture ownership layout');
          canonical(base); canonical(mount);
          assert.equal(current.images.filter(e => e['image-path'] === image).length, 1, 'ambiguous image ownership');
          for (const entity of entry['system-entities']) {
            // Partial CREATE and ATTACH inventories omit devices. Absence
            // grants no mount authority; every published device stays unique.
            if (entity['dev-entry'] === undefined) continue;
            assert(typeof entity['dev-entry'] === 'string' && /^\/dev\/disk\d+(s\d+)*$/.test(entity['dev-entry']), 'missing fixture device');
            assert.equal(current.images.flatMap(e => e['system-entities']).filter(e => e['dev-entry'] === entity['dev-entry']).length, 1, 'ambiguous fixture device');
            const published = publishedDevice(entity['dev-entry']);
            assert(!published || published.isBlockDevice(), 'invalid fixture device');
          }
          const parent = disk.lstatSync(base);
          assert(parent.isDirectory() && !parent.isSymbolicLink() && parent.dev === device, 'invalid fixture boundary');
          own(base, parent); charge(parent);
          const local = disk.lstatSync(mount);
          if (local.dev === device && (!owners.has(mount) || emptyDirectories.has(mount))) {
            assert(local.isDirectory() && !local.isSymbolicLink(), 'invalid detached fixture boundary');
            assert(!owners.has(mount) || emptyDirectories.has(mount), 'unsafe detached fixture over populated directory');
            own(mount, local); charge(local);
            assert.equal(directory(mount, local, charge).length, 0, 'unsafe detached fixture payload');
            emptyDirectories.add(mount);
            // Physical accounting needs no imageinfo subprocess while CREATE
            // is writing. This proves only an empty local directory, no mount.
            authenticateImage(image, metadataImages.has(image)); images.add(image);
            continue;
          }
          authenticateImage(image); images.add(image);
          missing.set(image, mount);
          continue; // No boundary or ordinary traversal until authoritative resolution.
        }
        assert.equal(mounts.length, 1, 'ambiguous or missing fixture mount');
        const mount = mounts[0]['mount-point'], image = entry['image-path'];
        assert(inside(mount), 'foreign fixture mount');
        const base = dirname(mount);
        assert.equal(mount, join(base, 'mount'), 'unexpected fixture mount layout');
        assert(/^volume-[A-Za-z0-9]+$/.test(base.slice(base.lastIndexOf('/') + 1)) && dirname(base).endsWith('/observations'), 'unexpected fixture ownership layout');
        assert.equal(image, join(base, 'bounded.sparseimage'), 'foreign fixture image');
        canonical(base); canonical(mount); canonical(image);
        assert(!boundaries.has(mount), 'ambiguous fixture mapping');
        assert.equal(current.images.filter(e => e['image-path'] === image).length, 1, 'ambiguous image ownership');
        const entity = mounts[0];
        assert(typeof entity['dev-entry'] === 'string' && /^\/dev\/disk\d+(s\d+)*$/.test(entity['dev-entry']), 'missing fixture device');
        assert.equal(current.images.flatMap(e => e['system-entities']).filter(e => e['dev-entry'] === entity['dev-entry']).length, 1, 'ambiguous fixture device');
        const backing = disk.lstatSync(image), mounted = disk.lstatSync(mount), parent = disk.lstatSync(base);
        assert(backing.isFile() && !backing.isSymbolicLink() && backing.nlink === 1 && backing.dev === device, 'unsafe backing image ownership race');
        assert(parent.isDirectory() && !parent.isSymbolicLink() && parent.dev === device, 'invalid fixture boundary');
        own(image, backing); own(base, parent); charge(backing); charge(parent);
        const mappedDevice = publishedDevice(entity['dev-entry']);
        if (!mappedDevice) {
          // Even a formerly authenticated mapping must be sampled afresh. The
          // mount may already have detached; neither its old dev nor this stale
          // inventory establishes a boundary. Retain backing proof/high water.
          authenticateImage(image); images.add(image);
          missing.set(image, mount);
          continue;
        }
        assert(mappedDevice.isBlockDevice() && mappedDevice.rdev === mounted.dev, 'inventory device does not own fixture mount');
        assert(parent.isDirectory() && parent.dev === device && mounted.isDirectory() && !mounted.isSymbolicLink() && mounted.dev !== device, 'invalid fixture boundary');
        const stat = disk.statfsSync(mount), bytes = stat.blocks * stat.bsize;
        assert(Number.isSafeInteger(bytes) && bytes > 0 && bytes <= 64 * MiB, 'fixture capacity exceeds original 64 MiB');
        images.add(image);
        const info = authenticateImage(image);
        boundaries.set(mount, {image, mounted: identity(mounted), device: entity['dev-entry'], bytes, info});
      }
      for (const image of images) if (![...boundaries.values()].some(boundary => boundary.image === image)) authenticateImage(image, metadataImages.has(image));
      for (const [image, mount] of pending) {
        if (missing.has(image) || boundaries.get(mount)?.image === image) continue;
        // Disappearance alone is not proof of detach. Require a pinned empty
        // directory on the export device; never read an unknown mounted payload.
        canonical(mount);
        const detached = disk.lstatSync(mount);
        assert(detached.isDirectory() && !detached.isSymbolicLink() && detached.dev === device, 'invalid detached fixture boundary');
        assert(!owners.has(mount) || emptyDirectories.has(mount), 'unsafe detached fixture over populated directory');
        own(mount, detached); charge(detached);
        assert.equal(directory(mount, detached, charge).length, 0, 'unsafe detached fixture payload');
        emptyDirectories.add(mount);
      }
      if (inventoryDeadline !== undefined) assert(clock() <= inventoryDeadline, 'ambiguous or missing fixture mount');
      if (missing.size) {
        inventoryDeadline ??= sampledAt + 400;
        assert(inventoryResamples > 0 && clock() + 175 <= inventoryDeadline, 'ambiguous or missing fixture mount');
        inventoryResamples--;
        wait(175);
        return authenticate(new Map([...pending, ...missing]));
      }
      return boundaries;
    }
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const topology = boundaries => [...boundaries].sort(([a], [b]) => a.localeCompare(b));
    let obligations = new Map();
    let previousBoundaries = new Map();
    function transition(path, before, after) {
      assert(before.has(path) !== after.has(path), 'unexpected cross-device fixture boundary race');
      canonical(path);
      const st = disk.lstatSync(path);
      if (after.has(path)) {
        assert(!owners.has(path) || emptyDirectories.has(path), 'unsafe fixture attach over populated directory');
        assert.deepEqual(identity(st), after.get(path).mounted, 'fixture namespace race');
      }
      else {
        assert(st.isDirectory() && !st.isSymbolicLink() && st.dev === device, 'invalid detached fixture boundary');
        own(path, st); charge(st);
        let names;
        try { names = directory(path, st, charge); }
        catch (error) {
          if (!(error instanceof DirectoryDeviceChange)) throw error;
          const fresh = authenticate();
          assert(fresh.has(path) && before.has(path), 'unauthenticated detach/reattach');
          assert.deepEqual(identity(error.sample), fresh.get(path).mounted, 'fixture namespace race');
          assert.deepEqual(before.get(path).mounted, fresh.get(path).mounted, 'fixture boundary race');
          assert(emptyDirectories.has(path), 'unsafe fixture attach over unverified directory');
          return fresh;
        }
        assert.equal(names.length, 0, 'unsafe detached fixture payload');
        emptyDirectories.add(path);
      }
      return after;
    }
    // Full authenticated censuses, with one shared allocation high-water map.
    // Only explicitly classified lifecycle transitions permit a topology retry.
    for (let pass = 0; pass < 3; pass++) {
      allocationChanged = false;
      let boundaries = authenticate();
      const snapshots = new Map(obligations), files = new Map(), visited = new Set();
      let changed = false;
      for (const [path, before] of previousBoundaries) {
        if (!boundaries.has(path)) {
          boundaries = transition(path, previousBoundaries, boundaries);
        } else assert.deepEqual(boundaries.get(path).mounted, before.mounted, 'fixture boundary race');
      }
      function walk(path) {
        canonical(path);
        const st = disk.lstatSync(path), boundary = boundaries.get(path);
        assert(!st.isSymbolicLink(), 'export allocation symlink outside authenticated fixture');
        if (boundary || st.dev !== device) {
          if (!boundary || !same(identity(st), boundary.mounted)) {
            const fresh = authenticate();
            transition(path, boundaries, fresh);
            // Finish the census before judging hardlinks; a second internal name
            // may follow this boundary. Never enumerate the mounted payload.
            changed = true;
            visited.add(path);
            snapshots.set(path, {path, boundary});
            return;
          }
          if (owners.has(path)) {
            assert.equal(owners.get(path).length, 5, 'fixture ownership race');
            assert(emptyDirectories.has(path), 'unsafe fixture attach over populated directory');
            owners.delete(path);
          }
          visited.add(path);
          snapshots.set(path, {path, boundary});
          return; // Never enumerate mounted payload.
        }
        assert(st.isDirectory() || st.isFile(), 'unsafe export allocation node');
        own(path, st); charge(st);
        let names = null;
        if (st.isDirectory()) {
          try { names = directory(path, st, charge); }
          catch (error) {
            if (!(error instanceof DirectoryDeviceChange)) throw error;
            const fresh = authenticate();
            assert(fresh.has(path), 'unexpected cross-device fixture boundary race');
            assert.deepEqual(identity(error.sample), fresh.get(path).mounted, 'fixture namespace race');
            transition(path, boundaries, fresh);
            changed = true;
            visited.add(path);
            if (!snapshots.has(path)) snapshots.set(path, {path, st, names: null});
            return; // Finish partial hardlink census, without reading payload.
          }
        }
        if (names) {
          const previous = snapshots.get(path)?.names;
          if (previous) assert(previous.every(name => names.includes(name)), 'export directory removal race');
          if (names.length === 0) emptyDirectories.add(path);
          else emptyDirectories.delete(path);
        }
        const key = st.dev + ':' + st.ino;
        if (st.isFile() && files.has(key)) files.get(key).links++;
        else if (st.isFile()) files.set(key, {links: 1, expected: st.nlink});
        snapshots.set(path, {path, st, names});
        if (names) for (const name of names) walk(join(path, name));
      }
      walk(root);
      for (const path of boundaries.keys()) assert(visited.has(path), 'unreachable fixture mapping');
      for (const file of files.values()) assert.equal(file.links, file.expected, 'export file has foreign hard links');
      let final = authenticate();
      changed ||= !same(topology(boundaries), topology(final));
      // Retain ordinary owners and memberships even if the next census omits them.
      // Only authenticated fixture transitions settle these obligations.
      const nextObligations = new Map();
      for (const {path, st, names, boundary} of snapshots.values()) {
        const sampled = boundary ? new Map([[path, boundary]]) : new Map();
        canonical(path);
        let current = disk.lstatSync(path);
        const expectedDevice = final.has(path) ? final.get(path).mounted[0] : device;
        if (current.dev !== expectedDevice) {
          assert(sampled.has(path) === final.has(path), 'invalid detached fixture boundary or unauthenticated attach race');
          const fresh = authenticate();
          final = transition(path, final, fresh);
          current = disk.lstatSync(path);
          changed = true;
        }
        if (sampled.has(path) !== final.has(path)) {
          final = transition(path, sampled, final);
          nextObligations.delete(path);
          continue;
        }
        if (boundary) {
          assert.deepEqual(identity(current), boundary.mounted, 'fixture namespace race');
          nextObligations.delete(path);
          continue;
        }
        own(path, current); charge(current);
        nextObligations.set(path, {path, st: current, names});
        if (names) {
          let now;
          try { now = directory(path, current, charge); }
          catch (error) {
            if (!(error instanceof DirectoryDeviceChange)) throw error;
            const fresh = authenticate();
            assert(fresh.has(path), 'unexpected cross-device fixture boundary race');
            assert.deepEqual(identity(error.sample), fresh.get(path).mounted, 'fixture namespace race');
            final = transition(path, final, fresh);
            nextObligations.delete(path);
            changed = true;
            continue;
          }
          assert(names.every(name => now.includes(name)), 'export directory removal race');
          nextObligations.get(path).names = now;
          if (now.length === 0) emptyDirectories.add(path);
          else emptyDirectories.delete(path);
          changed ||= !same(names, now) || !same(stamp(st), stamp(current));
        }
      }
      for (const [path, before] of boundaries) if (final.has(path)) {
        assert.deepEqual(final.get(path).mounted, before.mounted, 'fixture boundary race');
      }
      obligations = nextObligations;
      previousBoundaries = final;
      if (!changed && !allocationChanged) return total;
    }
    assert.fail('export topology/namespace/allocation remained unstable');
  };
}

export function hostExportAllocatedBytes(root, releaseSource) {
  assert.equal(arguments.length, 2, 'census overrides forbidden');
  const authority = coordinationAuthority(releaseSource, path => fs.readFileSync(new URL('../../' + path, import.meta.url)));
  const lease = bindFixtureCoordination(authority)(root);
  try {
    lease.shared();
    const directory = bindDirectoryReader(releaseSource);
    return createHostExportAllocationCounter({...system, directory})(root);
  } finally { lease.close(); }
}
