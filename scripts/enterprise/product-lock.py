"""Private helper: stable directory flock lives for the parent's pipe lifetime.
The journal lock is retained on interruption. No time-based stale takeover.
"""
import os, sys, json, fcntl, subprocess, socket, hashlib, uuid, base64, gzip
from pathlib import Path

root = Path(sys.argv[1]).resolve(strict=True)
binding = json.loads(sys.stdin.readline())
owner_pid = os.getppid()
def ps(pid, field):
    return subprocess.check_output(['/bin/ps', '-p', str(pid), '-o', field+'='], text=True, env={**os.environ, 'LC_ALL':'C', 'TZ':'UTC'}).strip()
def absent(pid, group=False):
    try:
        (os.killpg if group else os.kill)(pid, 0)
    except ProcessLookupError:
        return True
    return False

directory_fd = os.open(root, os.O_RDONLY)
try:
    fcntl.flock(directory_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    target = root / 'evidence/enterprise/gate.lock'
    target.parent.mkdir(parents=True, exist_ok=True)
    boot = subprocess.check_output(['/usr/sbin/sysctl', '-n', 'kern.boottime'], text=True).strip() if sys.platform == 'darwin' else Path('/proc/sys/kernel/random/boot_id').read_text().strip()
    st = os.fstat(directory_fd)
    identity = {'pid':owner_pid, 'start':ps(owner_pid,'lstart'), 'group':int(ps(owner_pid,'pgid')), 'host':socket.gethostname(), 'boot':boot, 'dev':st.st_dev, 'ino':st.st_ino, 'nonce':str(uuid.uuid4())}
    if target.exists() or target.is_symlink():
        if target.is_symlink(): raise RuntimeError('foreign symlink lock')
        raw = target.read_bytes()
        old = json.loads(raw)
        if old.get('kind') != 'fresh-product-writer' or old.get('binding') != binding:
            raise RuntimeError('foreign or changed writer fence')
        o = old['identity']
        if o['host'] != identity['host'] or o.get('boot') != boot or (o.get('dev'),o.get('ino')) != (st.st_dev,st.st_ino) or not absent(o['pid']) or not absent(o['group'], True):
            raise RuntimeError('writer PID/group alive, reused or unknown')
        if target.read_bytes() != raw: raise RuntimeError('writer fence changed')
        # Preserve recovery evidence; never overwrite the original abandoned owner.
        history = target.parent / ('recovered-lock-'+hashlib.sha256(raw).hexdigest()+'.json')
        if not history.exists():
            with history.open('xb') as f: f.write(raw); f.flush(); os.fsync(f.fileno())
        elif history.read_bytes()!=raw:
            raise RuntimeError('recovered fence history changed')
        history_fd=os.open(target.parent,os.O_RDONLY)
        os.fsync(history_fd)
        target.unlink()
        os.fsync(history_fd); os.close(history_fd)
    payload = json.dumps({'kind':'fresh-product-writer','identity':identity,'binding':binding},sort_keys=True).encode()
    with target.open('xb') as f: f.write(payload); f.flush(); os.fsync(f.fileno())
    parent_fd=os.open(target.parent, os.O_RDONLY); os.fsync(parent_fd)
    print(json.dumps({'locked':True,'identity':identity}),flush=True)
    def checked_path(relative):
        p = Path(relative)
        if p.is_absolute() or '..' in p.parts or not p.parts: raise RuntimeError('invalid publication path')
        current = root
        for part in p.parts:
            current = current / part
            if current.is_symlink(): raise RuntimeError('publication symlink')
        return current
    def sync_dir(p):
        fd=os.open(p, os.O_RDONLY)
        try: os.fsync(fd)
        finally: os.close(fd)
    def check_owner():
        current_root=os.stat(root)
        if (current_root.st_dev,current_root.st_ino)!=(st.st_dev,st.st_ino) or target.is_symlink() or target.read_bytes()!=payload or os.getppid()!=owner_pid or ps(owner_pid,'lstart')!=identity['start']:
            raise RuntimeError('writer ownership lost')
    while True:
        command=sys.stdin.readline().strip()
        if not command or command=='retain': break
        check_owner()
        if command=='release':
            target.unlink(); os.fsync(parent_fd); break
        request=json.loads(command)
        try:
            if request['operation']=='check':
                if set(request)!=set(('id','operation')): raise RuntimeError('invalid owner check')
                print(json.dumps({'id':request['id'],'ok':True}),flush=True)
                continue
            if request['operation'] not in ('publish','replace'): raise RuntimeError('unsupported writer operation')
            path=checked_path(request['path']); raw=base64.b64decode(request['raw'],validate=True)
            missing=[]; parent=path.parent
            while not parent.exists(): missing.append(parent); parent=parent.parent
            for parent in reversed(missing): parent.mkdir(); sync_dir(parent.parent)
            if request['operation']=='replace':
                before=None if request['before'] is None else base64.b64decode(request['before'],validate=True)
                observed=path.read_bytes() if path.exists() else None
                if path.exists() and (not path.is_file() or path.stat().st_nlink!=1): raise RuntimeError('foreign projection inode')
                # Preserve both versions once by content hash; journals contain
                # exact references, never a rewritten account of prior authority.
                hashes=[None if value is None else hashlib.sha256(value).hexdigest() for value in (before,raw)]
                record_value={'path':request['path'],'before':hashes[0],'after':hashes[1],'binding':binding}
                object_values=[]
                if 'objectCodec' in request:
                    # Opt-in storage format: CAS still compares the raw projection.
                    # The journal authenticates both representations; legacy raw
                    # objects/journals are never removed or rewritten as a migration.
                    if request['objectCodec']!='gzip': raise RuntimeError('unsupported recovery object codec')
                    for value in (before,raw):
                        if value is not None:
                            if len(value)>16*1024*1024: raise RuntimeError('compressed recovery object exceeds raw bound')
                            packed=gzip.compress(value,mtime=0)
                            if len(packed)>16*1024*1024: raise RuntimeError('compressed recovery object exceeds stored bound')
                            raw_hash=hashlib.sha256(value).hexdigest()
                            object_values.append((raw_hash+'.gz',packed))
                    record_value['objects']=[{'path':name,'codec':'gzip','rawSha256':hashlib.sha256(value).hexdigest(),
                        'rawBytes':len(value),'sha256':hashlib.sha256(packed).hexdigest(),'bytes':len(packed)}
                        for value,(name,packed) in zip((v for v in (before,raw) if v is not None),object_values)]
                else:
                    object_values=[(hashlib.sha256(value).hexdigest(),value) for value in (before,raw) if value is not None]
                record=json.dumps(record_value,sort_keys=True).encode()
                digest=hashlib.sha256(record).hexdigest()
                journal=checked_path('evidence/enterprise/product-writes/'+digest+'.json')
                recorded=journal.exists() and journal.is_file() and journal.stat().st_nlink==1 and journal.read_bytes()==record
                # A lost acknowledgement may retry this exact committed operation.
                # Desired bytes alone are insufficient: its original journal must
                # bind the expected before/after pair and the same authority.
                if observed!=before and not (observed==raw and recorded):
                    raise RuntimeError('product projection compare-and-swap failed')
                def exact_file(file,value):
                    if file.exists():
                        if file.is_symlink() or not file.is_file() or file.stat().st_nlink!=1:
                            raise RuntimeError('foreign product recovery inode')
                        actual=file.read_bytes()
                        if not value.startswith(actual): raise RuntimeError('changed product recovery bytes')
                        if actual==value: return
                    # Complete only a verified prefix at the content-addressed
                    # location derived from this reauthorized operation.
                    check_owner()
                    with file.open('wb') as f: f.write(value); f.flush(); os.fsync(f.fileno())
                objects=checked_path('evidence/enterprise/product-objects')
                objects.mkdir(exist_ok=True); sync_dir(objects.parent)
                for name,value in object_values: exact_file(objects/name,value)
                sync_dir(objects)
                journal.parent.mkdir(exist_ok=True); sync_dir(journal.parent.parent)
                exact_file(journal,record)
                sync_dir(journal.parent)
                temp=checked_path(request['path']+'.write-'+digest)
                if observed==raw and recorded:
                    if temp.exists():
                        if not temp.is_file() or temp.stat().st_nlink!=1 or not raw.startswith(temp.read_bytes()):
                            raise RuntimeError('foreign product recovery staging')
                        check_owner(); temp.unlink(); sync_dir(path.parent)
                    print(json.dumps({'id':request['id'],'ok':True}),flush=True)
                    continue
                exact_file(temp,raw)
                check_owner()
                if (path.read_bytes() if path.exists() else None)!=before: raise RuntimeError('product projection changed before commit')
                os.replace(temp,path); sync_dir(path.parent)
                print(json.dumps({'id':request['id'],'ok':True}),flush=True)
                continue
            if path.exists():
                temp=checked_path(request['path']+'.staging')
                if path.stat().st_nlink==2 and temp.exists() and temp.stat().st_ino==path.stat().st_ino and path.read_bytes()==raw:
                    temp.unlink(); sync_dir(path.parent)
                if path.stat().st_nlink!=1 or path.read_bytes()!=raw: raise RuntimeError('foreign existing publication')
                if temp.exists():
                    if temp.stat().st_nlink!=1 or not raw.startswith(temp.read_bytes()): raise RuntimeError('foreign publication staging')
                    temp.unlink(); sync_dir(path.parent)
            else:
                temp=checked_path(request['path']+'.staging')
                if temp.exists() and (temp.stat().st_nlink!=1 or not raw.startswith(temp.read_bytes())):
                    raise RuntimeError('foreign publication staging')
                with temp.open('wb') as f: f.write(raw); f.flush(); os.fsync(f.fileno())
                check_owner()
                os.link(temp,path); sync_dir(path.parent)
                temp.unlink(); sync_dir(path.parent)
            print(json.dumps({'id':request['id'],'ok':True}),flush=True)
        except Exception as e:
            print(json.dumps({'id':request['id'],'ok':False,'error':str(e)}),flush=True)
            raise
    os.close(parent_fd)
finally:
    os.close(directory_fd)
