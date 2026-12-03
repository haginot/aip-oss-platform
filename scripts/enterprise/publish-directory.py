"""No-clobber directory publication, supported by the owned macOS launcher."""
import os, sys, ctypes
if sys.platform != 'darwin':
    raise RuntimeError('exclusive directory publication requires macOS renamex_np')
source, target = sys.argv[1:]
libc = ctypes.CDLL(None, use_errno=True)
rename = libc.renamex_np
rename.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]
rename.restype = ctypes.c_int
# Darwin sys/stdio.h: RENAME_EXCL (0x4), atomically fail for any existing target.
if rename(os.fsencode(source), os.fsencode(target), 0x4):
    code = ctypes.get_errno()
    raise OSError(code, os.strerror(code), target)
fd = os.open(os.path.dirname(target), os.O_RDONLY)
try: os.fsync(fd)
finally: os.close(fd)
