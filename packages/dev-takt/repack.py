"""Rebuild the local TAKT dev tarball from the three integrity-pinned npm archives."""
import base64
import copy
import gzip
import hashlib
import io
import pathlib
import sys
import tarfile

root = pathlib.Path(__file__).resolve().parent
inputs = {
    "takt-0.76.1.tgz": "ACOB5WyBoWKjYnaCueFd/Ue+CpOAO34y4dGfqoKl4JC26ZhtHC0qQOeCkXJ+PIUuRljpZkskb6rYoQzVRkkVcg==",
    "cross-spawn-7.1.2.tgz": "8BPK2r+sKWC8sDinRwLwrFMq2lXTBBwzYYEB9LiCznfMurOi4FOvQflq3XOLGG+HPdMSVpe+k/s96+AtDEOgPg==",
    "tar-8.0.5.tgz": "iYroSHv/iVs5Bfy7uXCZVTye64oecqEETP3jvxksDcJlf8E3hreHYyhT+Qu7b+JgniditLaQbk4ZujNAnPEX9w==",
}
for filename, integrity in inputs.items():
    if base64.b64encode(hashlib.sha512((root / filename).read_bytes()).digest()).decode() != integrity:
        raise ValueError(filename)

bundle = "package/node_modules/"
cross = bundle + "cross-spawn/"
tar = bundle + "tar/"
quint = bundle + "@informalsystems/quint/package.json"
apalache = bundle + "@informalsystems/quint/dist/src/apalache.js"
obsolete = tuple(bundle + name + "/" for name in ("@isaacs/fs-minipass","chownr","minipass","minizlib","yallist"))
changed = set()
def write_file(src, out, member, path, data=None):
    member = copy.copy(member)
    member.name = path
    if data is None:
        stream = src.extractfile(member) if member.isfile() else None
    else:
        member.size = len(data)
        stream = io.BytesIO(data)
    out.addfile(member, stream)

output = root / (sys.argv[1] if len(sys.argv) > 1 else "takt-0.76.1-aip-repack.1.tgz")
with output.open("wb") as raw, gzip.GzipFile(filename="", fileobj=raw, mode="wb", mtime=0, compresslevel=6) as zipped, tarfile.open(mode="w|", fileobj=zipped) as out:
    with tarfile.open(root / "takt-0.76.1.tgz") as src:
        for member in src:
            path = member.name
            if path.startswith(obsolete) or path.startswith(tar) or (path.startswith(cross) and not path.startswith(cross + "node_modules/")):
                continue
            data = None
            if path in (quint,apalache):
                original = src.extractfile(member).read()
                if path == quint:
                    assert original.count(b'"tar": "^7.5.13"') == 1
                    data = original.replace(b'"tar": "^7.5.13"',b'"tar": "8.0.5"')
                else:
                    before = b'(0, promises_1.pipeline)(res.body, tar.extract({ cwd: (0, config_1.apalacheDistDir)(apalacheVersion), strict: true }))'
                    after = b'tar.extract({ input: res.body, cwd: (0, config_1.apalacheDistDir)(apalacheVersion), strict: true })'
                    assert original.count(before) == 1
                    data = original.replace(before, after)
                    data = data.replace(b'const promises_1 = require("stream/promises");', b'')
                changed.add(path)
            write_file(src,out,member,path,data)
    for filename,prefix in (("cross-spawn-7.1.2.tgz",cross),("tar-8.0.5.tgz",tar)):
        with tarfile.open(root / filename) as src:
            for member in src:
                assert member.isfile() and member.name.startswith("package/")
                newpath = prefix + member.name.removeprefix("package/")
                write_file(src,out,member,newpath)
assert changed == {quint,apalache}
print(hashlib.sha256(output.read_bytes()).hexdigest(),output.name)
