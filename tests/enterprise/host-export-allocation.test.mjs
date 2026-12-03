import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {hostExportAllocatedBytes, createHostExportAllocationCounter} from '../native-controls/host-export-allocation.mjs';
import {createDirectoryReader} from '../native-controls/host-export-directory.mjs';
import {systemDirectoryRuntime} from '../../scripts/enterprise/system-directory-runtime.mjs';
import {createHash} from 'node:crypto';
import {coordinationSources} from '../native-controls/fixture-coordination.mjs';

let binding;
function directoryBinding() {
  return binding ??= {purpose: 'FRESH_ENTRY_RELEASE_SOURCE', directoryRuntime: systemDirectoryRuntime(),
    files: [...new Set(['tests/native-controls/host-export-directory.rb', 'tests/native-controls/host-export-directory.mjs',
      ...coordinationSources])].map(path => {
      const raw = fs.readFileSync(new URL('../../' + path, import.meta.url));
      return {path, bytes: raw.length, sha256: createHash('sha256').update(raw).digest('hex')};
    })};
}

const MiB = 1024 ** 2;
function temporary(t) {
  const root = fs.realpathSync(fs.mkdtempSync(join(os.tmpdir(), 'host-allocation-')));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  return root;
}
function physical(path) {
  const st = fs.lstatSync(path);
  return st.blocks * 512 + (st.isDirectory() ? fs.readdirSync(path).reduce((n, name) => n + physical(join(path, name)), 0) : 0);
}

test('portable: real ordinary file and directory physical allocation', t => {
  const root = temporary(t);
  fs.mkdirSync(join(root, 'output'));
  fs.writeFileSync(join(root, 'output', 'capture'), Buffer.alloc(100003, 7));
  fs.writeFileSync(join(root, 'metadata.json'), '{}');
  assert.equal(hostExportAllocatedBytes(root, directoryBinding()), physical(root));
});

test('portable: real symlink outside a fixture is refused', t => {
  const root = temporary(t);
  fs.writeFileSync(join(root, 'file'), 'payload');
  fs.symlinkSync('file', join(root, 'alias'));
  assert.throws(() => hostExportAllocatedBytes(root, directoryBinding()), /alias|symlink/);
});

// These are injected topology policy unit cases, never native/APFS proof.
function topology(t) {
  const root = temporary(t), base = join(root, 'case', 'observations', 'volume-abc123');
  const mount = join(base, 'mount'), image = join(base, 'bounded.sparseimage');
  fs.mkdirSync(mount, {recursive: true});
  fs.writeFileSync(image, Buffer.alloc(8193, 3));
  fs.writeFileSync(join(root, 'stdout.tap'), 'portable only');
  fs.symlinkSync('/not-a-real-runtime', join(mount, 'fixture-only-link'));
  const entry = {'image-path': image, 'system-entities': [{'dev-entry': '/dev/disk99s1', 'mount-point': mount}]};
  const state = {inventory: {images: [entry]}, mounted: true, capacity: 63 * MiB, imageBytes: 64 * MiB, calls: 0,
    now: 0, waits: []};
  const disk = {
    ...fs,
    lstatSync(path) {
      if (path === '/dev/disk99s1') return {isBlockDevice: () => true, rdev: fs.lstatSync(mount).dev + 100};
      assert(!state.mounted || !path.startsWith(mount + '/'), 'counter traversed mounted payload');
      const st = fs.lstatSync(path);
      if (path === mount && state.mounted) st.dev += 100;
      return st;
    },
    readdirSync(path) {
      assert(!state.mounted || path !== mount, 'counter traversed mounted payload');
      return fs.readdirSync(path);
    },
    statfsSync(path) {
      assert.equal(path, mount);
      return {blocks: state.capacity / 4096, bsize: 4096};
    },
  };
  const handles = new Map();
  disk.openSync = (path, flags) => {
    state.onOpen?.(path);
    const fd = fs.openSync(path, flags);
    handles.set(fd, {path, mountedAtOpen: state.mounted});
    return fd;
  };
  disk.fstatSync = fd => {
    const st = fs.fstatSync(fd), {path, mountedAtOpen} = handles.get(fd);
    if (path === mount && mountedAtOpen) st.dev += 100;
    return st;
  };
  disk.closeSync = fd => { handles.delete(fd); fs.closeSync(fd); };
  const directory = createDirectoryReader({executable: '/module-only-system-ruby', source: 'snapshot'}, disk, (_ruby, args, options) => {
    assert.deepEqual(args, ['--disable-gems', '--disable-rubyopt', '-e', 'snapshot']);
    const fd = options.stdio[3], {path} = handles.get(fd);
    const before = disk.fstatSync(fd);
    const pinnedNames = state.onRead?.(path);
    const names = (pinnedNames ?? disk.readdirSync(path)).map(name => Buffer.from(name).toString('base64'));
    return {status: 0, signal: null, stdout: JSON.stringify({names, samples: [before, disk.fstatSync(fd)]})};
  });
  t.after(() => assert.equal(handles.size, 0, 'directory descriptors leaked'));
  const count = createHostExportAllocationCounter({disk, directory,
    clock: () => state.now,
    wait(ms) { state.waits.push(ms); state.now += ms; state.onWait?.(); },
    inventory() {
      state.calls++;
      if (state.fail) throw new Error('inventory unavailable');
      state.onInventory?.(state.calls);
      if (state.calls === 2) state.liveWrite?.();
      if (state.race && state.calls === 2) return {images: []};
      return structuredClone(state.inventory);
    },
    imageInfo() {
      state.metadataCalls = (state.metadataCalls ?? 0) + 1;
      state.onImageInfo?.();
      if (state.namespaceRace) fs.writeFileSync(join(root, 'late-output'), 'changed');
      return {'Size Information': {'Total Bytes': state.imageBytes}};
    },
  });
  const expected = path => {
    if (path === mount && state.mounted) return 0;
    const st = fs.lstatSync(path);
    return st.blocks * 512 + (st.isDirectory() ? fs.readdirSync(path).reduce((n, name) => n + expected(join(path, name)), 0) : 0);
  };
  return {root, base, mount, image, entry, state, disk, count, expected: () => expected(root)};
}

for (const site of ['census', 'final', 'detach']) {
 for (const timing of ['open', 'read']) {
  test(`portable FD boundary: verified attach before ${site} ${timing} settles without payload enumeration`, t => {
    const x = topology(t);
    mounted(x, false);
    let attacked = false;
    x.state.onInventory = call => {
      if (site === 'census' && call === 2) fs.mkdirSync(join(x.root, 'force-another-pass'));
      if (site === 'detach' && call === 2) mounted(x, true);
      if (site === 'detach' && call === 3) mounted(x, false);
    };
    x.state[timing === 'open' ? 'onOpen' : 'onRead'] = path => {
      const call = site === 'final' ? 2 : 3;
      if (!attacked && path === x.mount && x.state.calls === call) {
        attacked = true; mounted(x, true);
        if (timing === 'read') return []; // Entries of the pinned ordinary FD.
      }
    };
    assert(x.count(x.root) >= x.expected());
    assert(attacked); assert(x.state.calls <= 9);
  });
 }
}

test('portable FD boundary: first unverified attach at open refuses without payload enumeration', t => {
  const x = topology(t);
  mounted(x, false);
  x.state.onOpen = path => { if (path === x.mount) mounted(x, true); };
  assert.throws(() => x.count(x.root), /attach over populated directory/);
});

test('portable FD boundary: same-device replacement at open is never a topology retry', t => {
  const x = topology(t), outside = temporary(t);
  x.state.onOpen = path => {
    if (path === x.root) {
      fs.renameSync(x.root, join(outside, 'old')); fs.mkdirSync(x.root);
    }
  };
  assert.throws(() => x.count(x.root), /handle ownership race/);
  assert.equal(x.state.calls, 1);
});

test('portable FD boundary: handle allocation high water survives later samples', t => {
  const x = topology(t), fstat = x.disk.fstatSync;
  let sampled = false;
  x.disk.fstatSync = fd => {
    const st = fstat(fd);
    if (!sampled) { sampled = true; st.blocks += 64; }
    return st;
  };
  assert.equal(x.count(x.root), x.expected() + 64 * 512);
});

function mounted(x, value) {
  x.state.mounted = value;
  x.state.inventory.images = value ? [x.entry] : [];
  const link = join(x.mount, 'fixture-only-link');
  if (value && !fs.existsSync(link)) {
    // existsSync follows the intentionally dangling payload link.
    try { fs.lstatSync(link); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      fs.symlinkSync('/not-a-real-runtime', link);
    }
  } else if (!value) fs.unlinkSync(link);
}

test('portable CREATE: missing device, system image, devices, disappearance count physical high water without metadata probing', t => {
  const x = topology(t), lstat = x.disk.lstatSync;
  mounted(x, false);
  x.entry['system-image'] = true;
  x.entry.autodiskmount = false;
  x.state.onImageInfo = () => assert.fail('CREATE must not query backing metadata');
  x.state.onInventory = call => {
    x.state.now += 500; // CREATE does not acquire the mounted-transition deadline.
    x.entry['system-entities'] = call === 1 ? [{'content-hint': ''}] : [{'dev-entry': '/dev/disk99s1'}];
    x.state.inventory.images = call <= 2 ? [x.entry] : [];
  };
  x.disk.lstatSync = path => {
    const st = lstat(path);
    if (path === x.image && x.state.calls === 1) st.blocks += 64;
    return st;
  };
  assert.equal(x.count(x.root), x.expected() + 64 * 512);
  assert.equal(x.state.calls, 4);
  assert.deepEqual(x.state.waits, []);
  assert.equal(x.state.metadataCalls ?? 0, 0);
});

test('portable ATTACH: partial device inventory requires authoritative mounted mapping before success', t => {
  const x = topology(t), entities = structuredClone(x.entry['system-entities']);
  x.entry.autodiskmount = true;
  x.entry['system-entities'] = [{'dev-entry': '/dev/disk99s1'}, {'content-hint': '7C3457EF-0000-11AA-AA11-00306543ECAC'}];
  x.state.onInventory = call => { if (call === 2) x.entry['system-entities'] = entities; };
  assert.equal(x.count(x.root), x.expected());
  assert.equal(x.state.calls, 3);
  assert.deepEqual(x.state.waits, [175]);
  assert(x.state.metadataCalls > 0);
});

for (const unsafe of ['unknown cross-device', 'populated', 'duplicate device', 'hardlink', 'symlink', 'foreign device']) {
  test(`portable CREATE: flags and missing device cannot authorize ${unsafe}`, t => {
    const x = topology(t);
    if (unsafe !== 'unknown cross-device') mounted(x, false);
    x.entry['system-image'] = true;
    x.entry.autodiskmount = false;
    x.entry['system-entities'] = [{'content-hint': ''}];
    x.state.inventory.images = [x.entry];
    if (unsafe === 'populated') fs.writeFileSync(join(x.mount, 'payload'), 'unsafe');
    if (unsafe === 'hardlink') fs.linkSync(x.image, join(temporary(t), 'foreign'));
    if (unsafe === 'symlink') {
      fs.renameSync(x.image, x.image + '.real'); fs.symlinkSync('bounded.sparseimage.real', x.image);
    }
    if (unsafe === 'duplicate device') {
      x.entry['system-entities'].push({'dev-entry': '/dev/disk99s1'});
      x.state.inventory.images.push({'image-path': '/foreign', 'system-entities': [{'dev-entry': '/dev/disk99s1'}]});
    }
    if (unsafe === 'foreign device') x.entry['system-entities'].push({'dev-entry': '/foreign/device'});
    assert.throws(() => x.count(x.root), /missing fixture mount|unsafe detached fixture payload|unsafe backing|alias|ambiguous fixture device|missing fixture device/);
    assert.equal(x.state.calls, unsafe === 'unknown cross-device' ? 3 : 1);
    assert.deepEqual(x.state.waits, unsafe === 'unknown cross-device' ? [175, 175] : []);
  });
}

for (const site of [1, 2]) {
  for (const attach of [true, false]) {
    test(`portable zero-mount inventory at ${site} settles to authenticated ${attach ? 'attach' : 'detach'}`, t => {
      const x = topology(t), entities = structuredClone(x.entry['system-entities']);
      x.state.onInventory = call => {
        if (call === site) x.entry['system-entities'] = [{'dev-entry': '/dev/disk99s1'}];
        if (call === site + 1) {
          x.entry['system-entities'] = entities;
          if (!attach) mounted(x, false);
        }
      };
      assert(x.count(x.root) >= x.expected());
      assert.equal(x.state.calls, attach || site === 1 ? 3 : 5);
    });
  }
}

for (const [attach, settleMs] of [[true, 100], [false, 150]]) {
  test(`portable paced inventory: ${attach ? 'attach' : 'detach'} settles after ${settleMs} ms with full validation`, t => {
    const x = topology(t), entities = structuredClone(x.entry['system-entities']), times = [];
    x.entry['system-entities'] = [{'dev-entry': '/dev/disk99s1'}];
    x.state.onInventory = () => {
      times.push(x.state.now);
      if (x.state.now >= settleMs) {
        x.entry['system-entities'] = entities;
        if (!attach && x.state.mounted) mounted(x, false);
      }
    };
    assert.equal(x.count(x.root), x.expected());
    assert.deepEqual(times, [0, 175, 175]);
    assert.deepEqual(x.state.waits, [175]);
  });
}

test('portable paced inventory: persistent transition exhausts exactly two waits and three samples', t => {
  const x = topology(t);
  x.entry['system-entities'] = [{'dev-entry': '/dev/disk99s1'}];
  assert.throws(() => x.count(x.root), /missing fixture mount/);
  assert.deepEqual(x.state.waits, [175, 175]);
  assert.equal(x.state.now, 350);
  assert.equal(x.state.calls, 3);
});

test('portable paced inventory: attach then detach share two waits and require empty detach proof', t => {
  const x = topology(t), entities = structuredClone(x.entry['system-entities']);
  x.state.onInventory = call => {
    if (call === 1 || call === 3) x.entry['system-entities'] = [{'dev-entry': '/dev/disk99s1'}];
    if (call === 2) x.entry['system-entities'] = entities;
    if (call === 4) mounted(x, false);
  };
  assert(x.count(x.root) >= x.expected());
  assert.deepEqual(x.state.waits, [175, 175]);
  assert.equal(x.state.now, 350);
  assert.equal(x.state.calls, 6);
});

test('portable paced inventory: fully authenticated result at exactly 400 ms is allowed', t => {
  const x = topology(t), entities = structuredClone(x.entry['system-entities']);
  x.entry['system-entities'] = [];
  x.state.onInventory = call => {
    if (call === 2) { x.state.now = 400; x.entry['system-entities'] = entities; }
  };
  assert.equal(x.count(x.root), x.expected());
  assert.deepEqual(x.state.waits, [175]);
  assert.equal(x.state.calls, 3);
});

test('portable paced inventory: attempt cap also bounds a stalled injected clock', t => {
  const x = topology(t);
  x.entry['system-entities'] = [];
  x.state.onWait = () => { x.state.now = 0; };
  assert.throws(() => x.count(x.root), /missing fixture mount/);
  assert.deepEqual(x.state.waits, [175, 175]);
  assert.equal(x.state.calls, 3);
});

for (const delay of ['authentication', 'oversleep']) {
  test(`portable paced inventory: ${delay} exceeding 400 ms refuses even a valid result`, t => {
    const x = topology(t), entities = structuredClone(x.entry['system-entities']);
    x.entry['system-entities'] = [];
    if (delay === 'oversleep') x.state.onWait = () => { x.state.now = 401; };
    x.state.onInventory = call => {
      if (call === 2) { x.state.now = 401; x.entry['system-entities'] = entities; }
    };
    assert.throws(() => x.count(x.root), /missing fixture mount/);
    assert.deepEqual(x.state.waits, [175]);
    assert.equal(x.state.calls, delay === 'oversleep' ? 1 : 2);
  });
}

for (const site of ['final', 'census']) {
  for (const timing of ['before', 'during']) {
    test(`portable paced inventory: shared deadline refuses ${timing} later stable ${site} authentication`, t => {
      const x = topology(t), entities = structuredClone(x.entry['system-entities']);
      const targetCall = site === 'final' ? 3 : 4;
      x.entry['system-entities'] = [];
      x.state.onInventory = call => {
        if (call === 2) {
          assert.equal(x.state.now, 175);
          x.entry['system-entities'] = entities;
        }
        if (site === 'census' && call === 3) fs.mkdirSync(join(x.root, 'force-second-census'));
        if (timing === 'during' && call === targetCall) x.state.now = 401;
      };
      x.state.onRead = path => {
        if (timing === 'before' && path === x.root && x.state.calls === targetCall - 1) x.state.now = 401;
      };
      assert.throws(() => x.count(x.root), /missing fixture mount/);
      assert.deepEqual(x.state.waits, [175]);
      assert.equal(x.state.now, 401);
      assert.equal(x.state.calls, targetCall - (timing === 'before' ? 1 : 0));
    });
  }
}

test('portable stable inventory: no transition creates no deadline', t => {
  const x = topology(t);
  x.state.onInventory = () => { x.state.now += 401; };
  assert.equal(x.count(x.root), x.expected());
  assert.deepEqual(x.state.waits, []);
  assert.equal(x.state.calls, 2);
  assert.equal(x.state.now, 802);
});

test('portable paced inventory: wall budget is not renewed by another census', t => {
  const x = topology(t), entities = structuredClone(x.entry['system-entities']);
  x.state.onInventory = call => {
    x.entry['system-entities'] = call === 1 || call === 4 ? [] : entities;
    if (call === 3) fs.mkdirSync(join(x.root, 'force-second-census'));
    if (call === 4) x.state.now = 250;
  };
  assert.throws(() => x.count(x.root), /missing fixture mount/);
  assert.deepEqual(x.state.waits, [175]);
  assert.equal(x.state.calls, 4);
});

test('portable paced inventory: attempt budget is shared through the third census', t => {
  const x = topology(t), entities = structuredClone(x.entry['system-entities']);
  x.state.onInventory = call => {
    x.entry['system-entities'] = [1, 4, 7].includes(call) ? [] : entities;
    if ([3, 6].includes(call)) fs.mkdirSync(join(x.root, 'force-census-' + call));
  };
  assert.throws(() => x.count(x.root), /missing fixture mount/);
  assert.deepEqual(x.state.waits, [175, 175]);
  assert.equal(x.state.calls, 7);
});

for (const invalid of ['malformed', 'foreign']) {
  test(`portable paced inventory: ${invalid} entry alongside transition refuses before waiting`, t => {
    const x = topology(t);
    x.entry['system-entities'] = [];
    x.state.inventory.images.push(invalid === 'malformed' ? {'image-path': '/foreign'} : {
      'image-path': x.image + '.foreign',
      'system-entities': [{'dev-entry': '/dev/disk98s1', 'mount-point': '/Volumes/foreign'}],
    });
    assert.throws(() => x.count(x.root), /invalid image inventory entry|foreign fixture mount/);
    assert.deepEqual(x.state.waits, []);
    assert.equal(x.state.calls, 1);
  });
}

test('portable paced inventory: waiting during final inventory retains ordinary ownership obligations', t => {
  const x = topology(t), entities = structuredClone(x.entry['system-entities']);
  x.state.onInventory = call => { x.entry['system-entities'] = call === 2 ? [] : entities; };
  x.state.onWait = () => fs.unlinkSync(join(x.root, 'stdout.tap'));
  assert.throws(() => x.count(x.root), /removal race|ENOENT/);
  assert.deepEqual(x.state.waits, [175]);
  assert.equal(x.state.calls, 3);
});

test('portable zero-mount inventory retains backing allocation high water', t => {
  const x = topology(t), entities = structuredClone(x.entry['system-entities']), lstat = x.disk.lstatSync;
  x.entry['system-entities'] = [];
  x.disk.lstatSync = path => {
    const st = lstat(path);
    if (path === x.image && x.state.calls === 1) st.blocks += 64;
    return st;
  };
  x.state.onInventory = call => { if (call === 2) x.entry['system-entities'] = entities; };
  assert.equal(x.count(x.root), x.expected() + 64 * 512);
  assert.equal(x.state.calls, 5);
});

for (const [name, mutate, refusal, calls] of [
  ['persistent missing mount', () => {}, /missing fixture mount/, 3],
  ['duplicate image', x => x.state.inventory.images.push(structuredClone(x.entry)), /ambiguous image/, 1],
  ['duplicate device', x => x.state.inventory.images.push({'image-path': '/foreign', 'system-entities': [{'dev-entry': '/dev/disk99s1'}]}), /ambiguous fixture device/, 1],
  ['foreign image', x => { x.entry['image-path'] = join(x.base, 'foreign.sparseimage'); }, /foreign fixture image/, 1],
  ['malformed inventory', x => x.state.inventory.images.push(null), /invalid image inventory entry/, 1],
  ['unbounded image', x => { x.state.imageBytes = 128 * MiB; }, /original 64 MiB/, 1],
  ['unsafe backing', (x, t) => fs.linkSync(x.image, join(temporary(t), 'foreign')), /unsafe backing/, 1],
  ['concurrent foreign mapping', x => x.state.inventory.images.push({
    'image-path': join(x.root, 'foreign.sparseimage'),
    'system-entities': [{'dev-entry': '/dev/disk98s1', 'mount-point': '/Volumes/foreign'}],
  }), /foreign fixture mount/, 1],
  ['oversized settled mount', x => { x.state.onInventory = call => {
    if (call === 2) {
      x.entry['system-entities'] = [{'dev-entry': '/dev/disk99s1', 'mount-point': x.mount}];
      x.state.capacity = 65 * MiB;
    }
  }; }, /original 64 MiB/, 2],
  ['wrong settled device', x => {
    const lstat = x.disk.lstatSync;
    x.disk.lstatSync = path => path === '/dev/disk99s1' && x.state.calls === 2 ? {isBlockDevice: () => true, rdev: -1} : lstat(path);
    x.state.onInventory = call => {
      if (call === 2) x.entry['system-entities'] = [{'dev-entry': '/dev/disk99s1', 'mount-point': x.mount}];
    };
  }, /device does not own/, 2],
  ['foreign mount after resample', x => { x.state.onInventory = call => {
    if (call === 2) x.entry['system-entities'] = [{'dev-entry': '/dev/disk99s1', 'mount-point': '/Volumes/foreign'}];
  }; }, /foreign fixture mount/, 2],
  ['multiple mounts after resample', x => { x.state.onInventory = call => {
    if (call === 2) x.entry['system-entities'] = [1, 2].map(() => ({'dev-entry': '/dev/disk99s1', 'mount-point': x.mount}));
  }; }, /ambiguous or missing fixture mount/, 2],
  ['unavailable resample', x => { x.state.onInventory = call => { if (call === 2) throw new Error('inventory unavailable'); }; }, /inventory unavailable/, 2],
  ['unknown mounted disappearance', x => { x.state.onInventory = call => { if (call === 2) x.state.inventory.images = []; }; }, /invalid detached fixture/, 2],
  ['populated detach', x => { x.state.onInventory = call => {
    if (call === 2) { mounted(x, false); fs.writeFileSync(join(x.mount, 'payload'), 'unsafe'); }
  }; }, /unsafe detached fixture payload/, 2],
]) {
  test(`portable zero-mount inventory refuses ${name} with bounded work`, t => {
    const x = topology(t);
    x.entry['system-entities'] = [{'dev-entry': '/dev/disk99s1'}];
    mutate(x, t);
    assert.throws(() => x.count(x.root), refusal);
    assert.equal(x.state.calls, calls);
  });
}

test('portable zero-mount resample budget is shared across censuses', t => {
  const x = topology(t), entities = structuredClone(x.entry['system-entities']);
  x.state.onInventory = call => {
    x.entry['system-entities'] = call % 2 ? [] : entities;
    fs.mkdirSync(join(x.root, 'addition-' + call));
  };
  assert.throws(() => x.count(x.root), /missing fixture mount/);
  assert.equal(x.state.calls, 5);
});

test('portable zero-mount detach cannot erase a populated directory obligation', t => {
  const x = topology(t);
  mounted(x, false);
  const child = join(x.mount, 'ordinary-child');
  fs.writeFileSync(child, 'accountable');
  x.state.onInventory = call => {
    if (call === 2) x.state.inventory.images = [{'image-path': x.image, 'system-entities': []}];
    if (call === 3) {
      x.state.inventory.images = [];
      fs.unlinkSync(child);
    }
  };
  assert.throws(() => x.count(x.root), /populated directory/);
  assert.equal(x.state.calls, 3);
});

for (const attach of [true, false]) {
  test(`portable injected topology: owned ${attach ? 'attach' : 'detach'} settles`, t => {
    const x = topology(t);
    if (attach) mounted(x, false);
    x.state.liveWrite = () => mounted(x, attach);
    const before = x.expected(), actual = x.count(x.root);
    assert(actual >= before && actual >= x.expected());
    assert(x.state.calls > 2 && x.state.calls <= 6);
  });

  test(`portable injected topology: owned ${attach ? 'attach' : 'detach'} during walk settles`, t => {
    const x = topology(t);
    if (attach) mounted(x, false);
    const lstat = x.disk.lstatSync;
    let reads = 0;
    x.disk.lstatSync = path => {
      if (path === x.mount && ++reads === (attach ? 1 : 2)) mounted(x, attach);
      return lstat(path);
    };
    assert(x.count(x.root) >= x.expected());
    assert(x.state.calls <= 6);
  });
}

// Interrupt the sorted walk after root/a but before later ordinary names.
function attachDuringWalk(x) {
  mounted(x, false);
  const lstat = x.disk.lstatSync;
  let attached = false;
  x.disk.lstatSync = path => {
    if (path === x.mount && !attached) {
      attached = true;
      mounted(x, true);
    }
    return lstat(path);
  };
}

test('portable injected topology: early attach cannot hide sampled foreign hardlink then unlink', t => {
  const x = topology(t), file = join(x.root, 'a');
  fs.writeFileSync(file, 'ordinary');
  fs.linkSync(file, join(temporary(t), 'foreign'));
  attachDuringWalk(x);
  let removed = false;
  x.state.onInventory = call => {
    if (call === 2) { fs.unlinkSync(file); removed = true; }
  };
  assert.throws(() => x.count(x.root), /foreign hard links|removal race|ENOENT/);
  assert(removed);
  assert(x.state.calls <= 6);
});

for (const call of [2, 4]) {
  for (const mutation of ['removal', 'replacement', 'directory removal', 'directory rename']) {
    test(`portable injected topology: sampled ${mutation} at inventory ${call} across early attach refuses`, t => {
      const x = topology(t), path = join(x.root, 'a'), outside = temporary(t);
      if (mutation.startsWith('directory')) {
        fs.mkdirSync(path);
        fs.writeFileSync(join(path, 'child'), 'ordinary');
      } else fs.writeFileSync(path, 'ordinary');
      attachDuringWalk(x);
      let mutated = false;
      x.state.onInventory = current => {
        if (current !== call) return;
        mutated = true;
        if (mutation === 'replacement') {
          fs.renameSync(path, join(outside, 'old'));
          fs.writeFileSync(path, 'replacement');
        } else if (mutation === 'directory rename') fs.renameSync(path, join(x.root, 'renamed'));
        else fs.rmSync(path, {recursive: true});
      };
      assert.throws(() => x.count(x.root), /ownership race|removal race|ENOENT/);
      assert(mutated);
      assert(x.state.calls <= 6);
    });
  }
}

test('portable injected topology: early attach finishes internal hardlink census', t => {
  const x = topology(t), file = join(x.root, 'a');
  fs.writeFileSync(file, 'ordinary');
  fs.linkSync(file, join(x.root, 'z'));
  attachDuringWalk(x);
  assert.equal(x.count(x.root), x.expected() - fs.lstatSync(file).blocks * 512);
  assert(x.state.calls > 2 && x.state.calls <= 6);
});

test('portable injected topology: directory and file additions settle and are charged', t => {
  const x = topology(t);
  x.state.liveWrite = () => {
    fs.mkdirSync(join(x.root, 'new-output'));
    fs.writeFileSync(join(x.root, 'new-output', 'capture'), Buffer.alloc(131072, 7));
  };
  assert.equal(x.count(x.root), x.expected());
  assert(x.state.calls > 2 && x.state.calls <= 6);
});

for (const mutation of ['removal', 'rename']) {
  test(`portable injected topology: addition observed at final verification cannot escape by ${mutation} before next census`, t => {
    const x = topology(t), added = join(x.root, 'new-output');
    const readdir = x.disk.readdirSync;
    let observed = false;
    x.disk.readdirSync = path => {
      const names = readdir(path);
      if (path === x.root && x.state.calls === 2 && names.includes('new-output')) observed = true;
      assert.notEqual(path, added, 'new directory must not be entered before its removal or rename');
      return names;
    };
    x.state.onInventory = call => {
      if (call === 2) {
        fs.mkdirSync(added);
        fs.writeFileSync(join(added, 'capture'), Buffer.alloc(131072, 7));
      }
      if (call === 3) {
        assert(observed, 'final verification must observe the added membership');
        if (mutation === 'removal') fs.rmSync(added, {recursive: true});
        else fs.renameSync(added, join(x.root, 'renamed-output'));
      }
    };
    assert.throws(() => x.count(x.root), /export directory removal race/);
    assert(observed);
    assert.equal(x.state.calls, 3);
  });
}

test('portable injected topology: unrelated host image changes do not invalidate census', t => {
  const x = topology(t);
  x.state.liveWrite = () => x.state.inventory.images.push({
    'image-path': '/outside/other.sparseimage',
    'system-entities': [{'mount-point': '/Volumes/other', 'dev-entry': '/dev/disk100s1'}],
  });
  assert.equal(x.count(x.root), x.expected());
  assert.equal(x.state.calls, 2);
});

test('portable injected topology: final observed child prevents later authenticated attach', t => {
  const x = topology(t);
  mounted(x, false);
  let observed = false;
  const readdir = x.disk.readdirSync;
  x.disk.readdirSync = path => {
    const names = readdir(path);
    if (path === x.mount && x.state.calls === 2) {
      assert.deepEqual(names, ['ordinary-child']);
      observed = true;
    }
    return names;
  };
  x.state.onInventory = call => {
    if (call === 2) fs.writeFileSync(join(x.mount, 'ordinary-child'), 'must remain accountable');
    if (call === 3) {
      assert(observed, 'final verification must retain populated classification');
      mounted(x, true);
    }
  };
  assert.throws(() => x.count(x.root), /attach over populated directory/);
  assert(observed);
  assert.equal(x.state.calls, 3);
});

for (const target of ['initial root', 'authenticated parent']) {
  for (const invalid of [false, true]) {
    test(`portable injected topology: ${target} sample ${invalid ? 'rejects invalid blocks' : 'retains allocation maximum'}`, t => {
      const x = topology(t), path = target === 'initial root' ? x.root : x.base;
      const lstat = x.disk.lstatSync;
      let observed = false;
      x.disk.lstatSync = name => {
        const st = lstat(name);
        if (name === path && !observed) {
          observed = true;
          st.blocks = invalid ? NaN : st.blocks + 64;
        }
        return st;
      };
      if (invalid) assert.throws(() => x.count(x.root), /blocks unavailable/);
      else assert.equal(x.count(x.root), x.expected() + 64 * 512);
      assert(observed);
    });
  }
}

test('portable injected topology: unrelated inventory cannot alias a relevant device', t => {
  const x = topology(t);
  x.state.liveWrite = () => x.state.inventory.images.push({
    'image-path': '/outside/other.sparseimage',
    'system-entities': [{'dev-entry': '/dev/disk99s1'}],
  });
  assert.throws(() => x.count(x.root), /ambiguous fixture device/);
});

for (const kind of ['topology', 'namespace']) {
  test(`portable injected topology: persistent ${kind} churn is bounded`, t => {
    const x = topology(t);
    x.state.onInventory = call => {
      if (call % 2 !== 0) return;
      if (kind === 'topology') mounted(x, !x.state.mounted);
      else {
        fs.mkdirSync(join(x.root, 'addition-' + call));
        fs.writeFileSync(join(x.root, 'addition-' + call, 'file'), 'new');
      }
    };
    assert.throws(() => x.count(x.root), /remained unstable/);
    assert.equal(x.state.calls, 6);
  });
}

test('portable injected topology: transient backing blocks survive namespace retry', t => {
  const x = topology(t), baseline = x.expected(), lstat = x.disk.lstatSync;
  let observed = false;
  x.state.liveWrite = () => {
    fs.mkdirSync(join(x.root, 'late-directory'));
  };
  x.disk.lstatSync = path => {
    const st = lstat(path);
    if (path === x.image && x.state.calls === 2 && !observed) {
      st.blocks += 64;
      observed = true;
    }
    return st;
  };
  const actual = x.count(x.root);
  assert(observed);
  assert.equal(actual, x.expected() + 64 * 512);
  assert(actual > baseline);
});

test('portable injected topology: transient backing blocks survive detach retry', t => {
  const x = topology(t), baseline = x.expected(), lstat = x.disk.lstatSync;
  let observed = false;
  x.disk.lstatSync = path => {
    const st = lstat(path);
    if (path === x.image && !observed) { st.blocks += 64; observed = true; }
    return st;
  };
  x.state.liveWrite = () => mounted(x, false);
  const actual = x.count(x.root);
  assert(observed);
  assert(actual >= baseline + 64 * 512);
  assert(actual >= x.expected() + 64 * 512);
});

for (const unsafe of ['replacement', 'symlink', 'hardlink', 'capacity', 'unavailable']) {
  test(`portable injected topology: namespace retry cannot hide ${unsafe}`, t => {
    const x = topology(t);
    x.state.onInventory = call => {
      if (call === 2) fs.mkdirSync(join(x.root, 'new-directory'));
      if (call !== 3) return;
      const output = join(x.root, 'stdout.tap');
      if (unsafe === 'replacement' || unsafe === 'symlink') {
        fs.renameSync(output, output + '.old');
        if (unsafe === 'replacement') fs.writeFileSync(output, 'replacement');
        else fs.symlinkSync(x.image, output);
      } else if (unsafe === 'hardlink') fs.linkSync(output, join(temporary(t), 'foreign'));
      else if (unsafe === 'capacity') x.state.imageBytes = 128 * MiB;
      else throw new Error('inventory unavailable');
    };
    assert.throws(() => x.count(x.root), /race|alias|foreign hard links|original 64 MiB|unavailable/);
  });
}

test('portable injected topology: image, outputs and metadata counted once; fixture links never visited', t => {
  const x = topology(t);
  assert.equal(x.count(x.root), x.expected());
  assert.equal(x.state.calls, 2);
});

test('portable injected topology: stable-inode stdout append with unchanged blocks is accepted', t => {
  const x = topology(t), output = join(x.root, 'stdout.tap');
  const before = fs.lstatSync(output), expected = x.expected();
  x.state.liveWrite = () => {
    fs.appendFileSync(output, ' live');
    fs.utimesSync(output, 2000, 2000);
    const after = fs.lstatSync(output);
    assert.equal(after.ino, before.ino);
    assert.equal(after.blocks, before.blocks);
    assert(after.size > before.size);
    assert.notEqual(after.mtimeMs, before.mtimeMs);
  };
  assert.equal(x.count(x.root), expected);
});

test('portable injected topology: backing-image content writes preserve ownership', t => {
  const x = topology(t), before = fs.lstatSync(x.image);
  x.state.liveWrite = () => {
    fs.writeFileSync(x.image, Buffer.alloc(8194, 9));
    fs.utimesSync(x.image, 2000, 2000);
    const after = fs.lstatSync(x.image);
    assert.equal(after.ino, before.ino);
    assert.notEqual(after.size, before.size);
    assert.notEqual(after.mtimeMs, before.mtimeMs);
  };
  assert.equal(x.count(x.root), x.expected());
});

for (const target of ['stdout', 'backing']) {
  test(`portable injected topology: ${target} allocation growth is charged`, t => {
    const x = topology(t), path = target === 'stdout' ? join(x.root, 'stdout.tap') : x.image;
    const before = x.expected(), inode = fs.lstatSync(path).ino;
    x.state.liveWrite = () => fs.appendFileSync(path, Buffer.alloc(256 * 1024, 7));
    const actual = x.count(x.root);
    assert.equal(fs.lstatSync(path).ino, inode);
    assert(x.expected() > before);
    assert.equal(actual, x.expected());
  });
}

test('portable injected topology: bounded rescan retains allocation high water after shrink', t => {
  const x = topology(t), output = join(x.root, 'stdout.tap'), baseline = x.expected();
  const lstat = x.disk.lstatSync;
  let reads = 0;
  x.disk.lstatSync = path => {
    const st = lstat(path);
    if (path === output && x.state.calls >= 2) {
      if (++reads === 1) st.blocks += 32;
    }
    return st;
  };
  assert.equal(x.count(x.root), baseline + 32 * 512);
  assert.equal(reads, 5);
});

for (const target of ['stdout', 'backing']) {
  for (const field of ['ino', 'dev', 'mode', 'nlink']) {
    test(`portable injected topology refuses live ${target} ${field} change (not native proof)`, t => {
      const x = topology(t), path = target === 'stdout' ? join(x.root, 'stdout.tap') : x.image;
      const lstat = x.disk.lstatSync;
      x.disk.lstatSync = name => {
        const st = lstat(name);
        if (name === path && x.state.calls >= 2) st[field]++;
        return st;
      };
      assert.throws(() => x.count(x.root), /race/);
    });
  }
}

for (const [name, mutate, refusal] of [
  ['live stdout replacement', x => { x.state.liveWrite = () => {
    const path = join(x.root, 'stdout.tap');
    fs.renameSync(path, path + '.old');
    fs.writeFileSync(path, 'replacement');
  }; }, /race/],
  ['live backing replacement', x => { x.state.liveWrite = () => {
    fs.renameSync(x.image, x.image + '.old');
    fs.writeFileSync(x.image, 'replacement');
  }; }, /race/],
  ['foreign hardlink', (x, t) => {
    const outside = temporary(t);
    fs.linkSync(join(x.root, 'stdout.tap'), join(outside, 'alias'));
  }, /foreign hard links/],
  ['live foreign hardlink', (x, t) => {
    const outside = temporary(t);
    x.state.liveWrite = () => fs.linkSync(join(x.root, 'stdout.tap'), join(outside, 'alias'));
  }, /race/],
  ['live output symlink', x => { x.state.liveWrite = () => {
    const path = join(x.root, 'stdout.tap');
    fs.unlinkSync(path);
    fs.symlinkSync(x.image, path);
  }; }, /alias|race/],
  ['unavailable final allocation', x => {
    const lstat = x.disk.lstatSync;
    x.disk.lstatSync = path => {
      const st = lstat(path);
      if (path === x.image && x.state.calls >= 2) st.blocks = NaN;
      return st;
    };
  }, /blocks unavailable/],
  ['unresolved allocation growth', x => {
    const lstat = x.disk.lstatSync;
    let reads = 0;
    x.disk.lstatSync = path => {
      const st = lstat(path);
      if (path === join(x.root, 'stdout.tap') && x.state.calls >= 2) st.blocks += ++reads;
      return st;
    };
  }, /remained unstable/],
]) {
  test(`portable injected topology refuses ${name} (not native proof)`, t => {
    const x = topology(t);
    mutate(x, t);
    assert.throws(() => x.count(x.root), refusal);
  });
}

for (const [name, mutate, refusal] of [
  ['unknown mount', x => { x.state.inventory.images = []; }, /cross-device/],
  ['missing mapping', x => { x.entry['system-entities'] = []; }, /missing fixture mount/],
  ['ambiguous mapping', x => { x.state.inventory.images.push(structuredClone(x.entry)); }, /ambiguous/],
  ['foreign image', x => { x.entry['image-path'] = join(x.root, 'foreign.sparseimage'); }, /foreign fixture image/],
  ['aliased image', x => { x.entry['image-path'] = x.base + '/./bounded.sparseimage'; }, /foreign fixture image/],
  ['aliased mount', x => { x.entry['system-entities'][0]['mount-point'] = x.base + '/./mount'; }, /layout|alias|foreign/],
  ['wrong image capacity', x => { x.state.imageBytes = 128 * MiB; }, /original 64 MiB/],
  ['oversized mounted capacity', x => { x.state.capacity = 65 * MiB; }, /original 64 MiB/],
  ['inventory command failure', x => { x.state.fail = true; }, /inventory unavailable/],
  ['invalid inventory', x => { x.state.inventory = {}; }, /invalid image inventory/],
  ['unauthenticated inventory disappearance', x => { x.state.race = true; }, /invalid detached fixture/],
  ['device mapping mismatch', x => {
    const lstat = x.disk.lstatSync;
    x.disk.lstatSync = path => path === '/dev/disk99s1' ? {isBlockDevice: () => true, rdev: -1} : lstat(path);
  }, /device does not own/],
  ['missing backing', x => { fs.unlinkSync(x.image); }, /ENOENT/],
  ['backing symlink', x => { fs.renameSync(x.image, x.image + '.real'); fs.symlinkSync('bounded.sparseimage.real', x.image); }, /alias|unsafe/],
  ['foreign backing device', x => {
    const lstat = x.disk.lstatSync;
    x.disk.lstatSync = path => { const st = lstat(path); if (path === x.image) st.dev += 1; return st; };
  }, /unsafe backing/],
]) {
  test(`portable injected topology refuses ${name} (not native proof)`, t => {
    const x = topology(t);
    mutate(x);
    assert.throws(() => x.count(x.root), refusal);
  });
}

// V67: disappearance is scoped to published device nodes, never ordinary files.
function deviceError(code = 'ENOENT') {
  return Object.assign(new Error(code + ': fixture device lookup'), {code});
}

for (const next of ['attach', 'disappear']) {
  test(`portable device disappearance: stale CREATE node then ${next} retains empty proof and high water`, t => {
    const x = topology(t), lstat = x.disk.lstatSync;
    const entities = structuredClone(x.entry['system-entities']);
    mounted(x, false);
    x.entry['system-entities'] = [{'dev-entry': '/dev/disk99s1'}];
    x.state.inventory.images = [x.entry];
    let misses = 0;
    x.disk.lstatSync = path => {
      if (path === '/dev/disk99s1' && x.state.calls === 1) { misses++; throw deviceError(); }
      const st = lstat(path);
      if (path === x.image && x.state.calls === 1) st.blocks += 64;
      return st;
    };
    x.state.onInventory = call => {
      if (call !== 2) return;
      if (next === 'attach') { x.entry['system-entities'] = entities; mounted(x, true); }
      else x.state.inventory.images = [];
    };
    assert.equal(x.count(x.root), x.expected() + 64 * 512 +
      (next === 'attach' ? fs.lstatSync(x.mount).blocks * 512 : 0));
    assert.equal(misses, 1);
    assert.deepEqual(x.state.waits, []);
    assert.equal(x.state.calls, 4);
    assert.equal((x.state.metadataCalls ?? 0) > 0, next === 'attach');
  });
}

for (const site of [1, 2]) {
  for (const lookup of ['zero-mount', 'mapped']) {
    for (const next of ['attach', 'detach']) {
      test(`portable device disappearance: ${lookup} at inventory ${site} settles by fresh ${next}`, t => {
        const x = topology(t), lstat = x.disk.lstatSync;
        const entities = structuredClone(x.entry['system-entities']);
        let misses = 0;
        x.state.onInventory = call => {
          if (call === site && lookup === 'zero-mount') x.entry['system-entities'] = [{'dev-entry': '/dev/disk99s1'}];
        };
        x.disk.lstatSync = path => {
          if (path === '/dev/disk100s1') return lstat('/dev/disk99s1');
          if (path === '/dev/disk99s1' && x.state.calls === site) {
            misses++;
            // Device removal and detach can precede the published snapshot.
            if (next === 'detach') mounted(x, false);
            throw deviceError();
          }
          return lstat(path);
        };
        x.state.onWait = () => {
          x.entry['system-entities'] = structuredClone(entities);
          if (next === 'attach') {
            // ATTACH publishes a fresh device instead of accepting cached rdev.
            x.entry['system-entities'][0]['dev-entry'] = '/dev/disk100s1';
          }
        };
        assert(x.count(x.root) >= x.expected());
        assert.equal(misses, 1);
        assert.deepEqual(x.state.waits, lookup === 'zero-mount' && next === 'detach' ? [] : [175]);
        assert.equal(x.state.now, x.state.waits.length * 175);
        assert(x.state.calls <= 5);
        if (lookup === 'mapped') assert(x.state.metadataCalls > 0);
      });
    }
  }
}

for (const lookup of ['zero-mount', 'mapped']) {
  for (const unsafe of ['persistent', 'unknown', 'populated', 'duplicate', 'non-block', 'malformed', 'EACCES', 'EIO']) {
    test(`portable device disappearance: ${lookup} refuses ${unsafe} without payload authority`, t => {
      const x = topology(t), lstat = x.disk.lstatSync;
      if (lookup === 'zero-mount') x.entry['system-entities'] = [{'dev-entry': '/dev/disk99s1'}];
      if (unsafe === 'populated') {
        mounted(x, false);
        fs.writeFileSync(join(x.mount, 'ordinary-child'), 'must not hide');
        x.state.inventory.images = [x.entry];
      }
      if (unsafe === 'duplicate') x.state.inventory.images.push({
        'image-path': '/foreign', 'system-entities': [{'dev-entry': '/dev/disk99s1'}],
      });
      if (unsafe === 'malformed') x.entry['system-entities'][0]['dev-entry'] = '/dev/disk99s1/../disk99';
      const error = deviceError(unsafe === 'EACCES' || unsafe === 'EIO' ? unsafe : 'ENOENT');
      x.disk.lstatSync = path => {
        if (path !== '/dev/disk99s1') return lstat(path);
        if (unsafe === 'non-block') return {isBlockDevice: () => false};
        throw error;
      };
      x.state.onWait = () => { if (unsafe === 'unknown') x.state.inventory.images = []; };
      const refusal = {
        persistent: /missing fixture mount/, unknown: /invalid detached fixture/,
        populated: /unsafe detached fixture payload|missing fixture mount/,
        duplicate: /ambiguous fixture device/, 'non-block': /invalid fixture device|device does not own/,
        malformed: /missing fixture device/,
      }[unsafe];
      if (refusal) assert.throws(() => x.count(x.root), refusal);
      else assert.throws(() => x.count(x.root), actual => actual === error);
      const waits = unsafe === 'persistent' || (unsafe === 'populated' && lookup === 'mapped') ? 2 : unsafe === 'unknown' ? 1 : 0;
      assert.deepEqual(x.state.waits, Array(waits).fill(175));
      assert.equal(x.state.calls, waits + 1);
    });
  }
}

for (const limit of ['exact deadline', 'before sample', 'after sample', 'sampling work', 'stalled clock', 'third census']) {
  test(`portable device disappearance: ${limit} uses the existing shared budget`, t => {
    const x = topology(t), lstat = x.disk.lstatSync;
    x.disk.lstatSync = path => {
      if (path === '/dev/disk99s1' && (limit === 'stalled clock' || [1, 4, 7].includes(x.state.calls))) throw deviceError();
      return lstat(path);
    };
    x.state.onWait = () => {
      if (limit === 'before sample') x.state.now = 401;
      if (limit === 'stalled clock') x.state.now = 0;
    };
    x.state.onInventory = call => {
      if (call === 2 && limit === 'exact deadline') x.state.now = 400;
      if (call === 2 && limit === 'after sample') x.state.now = 401;
      if (limit === 'third census') x.entry['system-entities'] = call === 4
        ? [{'dev-entry': '/dev/disk99s1'}]
        : [{'dev-entry': '/dev/disk99s1', 'mount-point': x.mount}];
      if (limit === 'third census' && [3, 6].includes(call)) fs.mkdirSync(join(x.root, 'census-' + call));
    };
    x.state.onImageInfo = () => { if (limit === 'sampling work') x.state.now = 226; };
    if (limit === 'exact deadline') {
      assert.equal(x.count(x.root), x.expected());
      assert.equal(x.state.calls, 3);
    } else {
      assert.throws(() => x.count(x.root), /missing fixture mount/);
      assert.equal(x.state.calls, {'before sample': 1, 'after sample': 2, 'sampling work': 1, 'stalled clock': 3, 'third census': 7}[limit]);
    }
    assert.deepEqual(x.state.waits, Array(['stalled clock', 'third census'].includes(limit) ? 2 : limit === 'sampling work' ? 0 : 1).fill(175));
  });
}

test('portable device disappearance: recovered mapping must authenticate new rdev', t => {
  const x = topology(t), lstat = x.disk.lstatSync;
  x.disk.lstatSync = path => {
    if (path !== '/dev/disk99s1') return lstat(path);
    if (x.state.calls === 1) throw deviceError();
    return {isBlockDevice: () => true, rdev: -1};
  };
  assert.throws(() => x.count(x.root), /device does not own/);
  assert.deepEqual(x.state.waits, [175]);
  assert.equal(x.state.calls, 2);
});

test('portable device disappearance: mapped lookup retains pre-disappearance backing maximum', t => {
  const x = topology(t), lstat = x.disk.lstatSync;
  let inflated = false;
  x.disk.lstatSync = path => {
    if (path === '/dev/disk99s1' && x.state.calls === 1) throw deviceError();
    const st = lstat(path);
    if (path === x.image && !inflated) { inflated = true; st.blocks += 64; }
    return st;
  };
  x.state.onWait = () => mounted(x, false);
  assert.equal(x.count(x.root), x.expected() + 64 * 512);
  assert.deepEqual(x.state.waits, [175]);
  assert(x.state.metadataCalls > 0);
});

for (const lookup of ['zero-mount', 'mapped']) {
  test(`portable device disappearance: ${lookup} retains previously authenticated metadata on detach`, t => {
    const x = topology(t), lstat = x.disk.lstatSync;
    x.state.onInventory = call => {
      if (call === 2 && lookup === 'zero-mount') x.entry['system-entities'] = [{'dev-entry': '/dev/disk99s1'}];
    };
    x.disk.lstatSync = path => {
      if (path === '/dev/disk99s1' && x.state.calls === 2) {
        mounted(x, false); x.state.imageBytes = 128 * MiB;
        throw deviceError();
      }
      return lstat(path);
    };
    assert.throws(() => x.count(x.root), /original 64 MiB/);
    assert.deepEqual(x.state.waits, []);
    assert.equal(x.state.calls, 2);
  });
}

for (const unsafe of ['none', 'backing hardlink', 'backing missing', 'mount alias']) {
  test(`portable device disappearance: persistent stale CREATE with ${unsafe} needs independent local proof`, t => {
    const x = topology(t), lstat = x.disk.lstatSync;
    mounted(x, false);
    x.entry['system-entities'] = [{'dev-entry': '/dev/disk99s1'}];
    x.state.inventory.images = [x.entry];
    x.disk.lstatSync = path => {
      if (path === '/dev/disk99s1') throw deviceError();
      return lstat(path);
    };
    if (unsafe === 'backing hardlink') fs.linkSync(x.image, join(temporary(t), 'foreign'));
    if (unsafe === 'backing missing') fs.unlinkSync(x.image);
    if (unsafe === 'mount alias') {
      fs.renameSync(x.mount, x.mount + '.old'); fs.symlinkSync('mount.old', x.mount);
    }
    if (unsafe === 'none') {
      assert.equal(x.count(x.root), x.expected());
      assert.equal(x.state.calls, 2);
      assert.equal(x.state.metadataCalls ?? 0, 0);
    } else {
      assert.throws(() => x.count(x.root), /unsafe backing|ENOENT|alias/);
      assert.equal(x.state.calls, 1);
    }
    assert.deepEqual(x.state.waits, []);
  });
}

test('portable device disappearance: incomplete authentication cannot skip a foreign entry', t => {
  const x = topology(t), lstat = x.disk.lstatSync;
  x.disk.lstatSync = path => {
    if (path === '/dev/disk99s1') throw deviceError();
    return lstat(path);
  };
  x.state.inventory.images.push({'image-path': join(x.base, 'foreign.sparseimage'),
    'system-entities': [{'dev-entry': '/dev/disk100s1', 'mount-point': '/Volumes/foreign'}]});
  assert.throws(() => x.count(x.root), /foreign fixture mount/);
  assert.equal(x.state.calls, 1);
  assert.deepEqual(x.state.waits, []);
});

test('portable device disappearance: final resample cannot tolerate ordinary file deletion', t => {
  const x = topology(t), lstat = x.disk.lstatSync;
  x.disk.lstatSync = path => {
    if (path === '/dev/disk99s1' && x.state.calls === 2) throw deviceError();
    return lstat(path);
  };
  x.state.onWait = () => fs.unlinkSync(join(x.root, 'stdout.tap'));
  assert.throws(() => x.count(x.root), /removal race|ENOENT/);
  assert.equal(x.state.calls, 3);
  assert.deepEqual(x.state.waits, [175]);
});
