# TAKT development distribution

The product declares TAKT 0.76.1. The lock selects `takt-0.76.1-aip-repack.1.tgz` for development installs. Its inner `package.json` is byte-identical to the upstream TAKT manifest. The filename and hashes in `provenance.json` identify this distribution.

The recipe replaces the bundled cross-spawn with 7.1.2 and tar with 8.0.5, removes five superseded tar dependencies, and updates Quint to pass the response body as the `input` argument to `tar.extract`.

To reproduce the archive, place `repack.py` and the three archives listed in `provenance.json` together in an empty writable directory. Use the recorded Python and zlib versions. From that directory run

```sh
/usr/bin/python3 repack.py first.tgz
/usr/bin/python3 repack.py
cmp first.tgz takt-0.76.1-aip-repack.1.tgz
shasum -a 256 takt-0.76.1-aip-repack.1.tgz
```

The script checks each input against its pinned SHA-512 before rebuilding. The expected output SHA-256 is `35993f9ce28b33310161fc385b147c7995d7dd1da191ec9f8da72ef973ee6b35`. From the product root run `node --test tests/release/dev-takt.test.mjs` to check the archive against the lock.
