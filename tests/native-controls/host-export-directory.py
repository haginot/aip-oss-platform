"""Owned FD-only directory reader. Protocol on stdin/stdout; directory on fd 3."""
import base64
import json
import os
import stat
import sys

FIELDS = ('dev', 'ino', 'mode', 'uid', 'gid')


def sample(fd):
    st = os.fstat(fd)
    return {key: getattr(st, 'st_' + key) for key in (*FIELDS, 'blocks')}


def main():
    try:
        expected = json.loads(sys.stdin.buffer.read(4097))
        before = sample(3)
        if not stat.S_ISDIR(before['mode']) or any(before[k] != expected[k] for k in FIELDS):
            raise ValueError('inherited directory identity/device/ownership mismatch')
        # scandir(fd) owns its duplicate. fsencode reverses surrogateescape.
        names = []
        size = 0
        with os.scandir(3) as entries:
            for entry in entries:
                encoded = base64.b64encode(os.fsencode(entry.name)).decode('ascii')
                size += len(encoded) + 4
                if len(names) >= 65536 or size > 2 * 1024 * 1024:
                    raise ValueError('directory output bound')
                names.append(encoded)
        after = sample(3)
        if any(after[k] != expected[k] for k in FIELDS):
            raise ValueError('inherited directory changed')
        print(json.dumps({'names': names, 'samples': [before, after]}, separators=(',', ':')))
    finally:
        os.close(3)


if __name__ == '__main__':
    main()
