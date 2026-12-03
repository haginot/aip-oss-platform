"""Private, pipe-held preparation writer. Never operates on enterprise state.

Unfinished validation remains fenced. A durably journaled successful validation
may finish result publication; an exact published seal is read-only.
"""
import base64, ctypes, fcntl, hashlib, json, os, stat, sys
from pathlib import Path


def encode(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'))+'\n').encode()


def sync(path):
    fd = os.open(path, os.O_RDONLY)
    try: os.fsync(fd)
    finally: os.close(fd)


def regular(path):
    st = path.lstat()
    if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1:
        raise RuntimeError('foreign preparation file inode: '+str(path))
    return path.read_bytes()


def logical(path):
    if not isinstance(path, str) or not path or any(p in ('', '.', '..') for p in path.split('/')) or path.startswith('/') or '\\' in path:
        raise RuntimeError('invalid preparation path')
    return path


def rename_exclusive(source, target):
    if sys.platform != 'darwin': raise RuntimeError('exclusive publication requires macOS')
    libc = ctypes.CDLL(None, use_errno=True)
    rename = libc.renamex_np
    rename.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]
    if rename(os.fsencode(source), os.fsencode(target), 4):
        error = ctypes.get_errno(); raise OSError(error, os.strerror(error))


def main():
    request = json.loads(sys.stdin.readline())
    if set(request) != {'destination', 'binding', 'files', 'links'}: raise RuntimeError('invalid preparation request')
    destination = Path(request['destination'])
    parent = destination.parent
    if str(destination) != os.path.abspath(destination) or parent.resolve(strict=True) != parent:
        raise RuntimeError('noncanonical preparation destination')
    fd = os.open(parent, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        parent_stat = os.fstat(fd)
        owner = os.getppid()
        stage = Path(str(destination)+'.preparing')
        seal_path = Path(str(destination)+'.preparation-seal.json')
        journal_path = Path(str(destination)+'.preparation-validation.json')
        if os.path.lexists(Path(str(journal_path)+'.partial')):
            raise RuntimeError('unfinished validation journal; completion unproven')
        published = os.path.lexists(destination)
        if published:
            if os.path.lexists(stage) or not os.path.lexists(seal_path):
                raise RuntimeError('existing destination is not an exact sealed preparation')
            stage = destination
        files = {}
        for e in request['files']:
            path = logical(e['path'])
            if path in files or path == 'node_modules' or path.startswith('node_modules/') or path.endswith('.preparing-partial'):
                raise RuntimeError('duplicate or reserved preparation path')
            files[path] = base64.b64decode(e['raw'], validate=True)
        links = {}
        for e in request['links']:
            name = logical(e['name'])
            if '/' in name or 'node_modules/'+name in links or not os.path.isabs(e['target']): raise RuntimeError('invalid dependency link')
            if os.path.realpath(e['target']) != e['target']: raise RuntimeError('noncanonical dependency target')
            if not os.path.exists(e['target']): raise RuntimeError('missing dependency target')
            links['node_modules/'+name] = e['target']
        intent_path = 'evidence/fresh-release/preparation-intent.json'
        validation_path = 'evidence/fresh-release/preparation-validation-started.json'
        outcome_path = 'evidence/fresh-release/preparation-validation-result.json'
        reserved = {intent_path, validation_path, outcome_path, 'evidence/fresh-release/prepared.json', 'work/enterprise/fresh/launch.json'}
        if reserved.intersection(files): raise RuntimeError('reserved preparation record')
        planned = set(files) | set(links) | reserved
        for p in planned:
            if any(str(q) in planned for q in Path(p).parents if str(q) != '.'):
                raise RuntimeError('preparation file/directory conflict')
        if sum(len(raw) for raw in files.values()) > 128*1024**2: raise RuntimeError('preparation file limit exceeded')
        expected = {'schemaVersion': 1, 'purpose': 'FRESH_PREPARATION_FILES', 'destination': str(destination),
                    'parent': {'dev': parent_stat.st_dev, 'ino': parent_stat.st_ino},
                    'binding': request['binding'],
                    'files': {p: hashlib.sha256(raw).hexdigest() for p, raw in files.items()}, 'links': links}
        existed = os.path.lexists(stage)
        validation = {}
        journal_raw = None
        restore_result = False
        if existed:
            if stage.is_symlink() or not stage.is_dir(): raise RuntimeError('foreign preparation directory')
            raw = regular(stage/intent_path)
            intent = json.loads(raw)
            st = stage.stat()
            if intent != dict(expected, stage={'dev': st.st_dev, 'ino': st.st_ino}):
                raise RuntimeError('changed preparation intent or directory identity')
            if os.path.lexists(stage/validation_path):
                marker = regular(stage/validation_path)
                if marker != encode({'purpose': 'PREPARATION_VALIDATION_STARTED_NOT_APPROVAL', 'binding': request['binding']}):
                    raise RuntimeError('changed validation start')
                result = regular(stage/outcome_path) if os.path.lexists(stage/outcome_path) else None
                if os.path.lexists(journal_path):
                    journal_raw = regular(journal_path)
                    journal = json.loads(journal_raw)
                    if set(journal) != {'purpose', 'intentSha256', 'result'} or journal['purpose'] != 'EXACT_PREPARATION_VALIDATION_RESULT':
                        raise RuntimeError('invalid validation journal')
                    if journal['intentSha256'] != hashlib.sha256(encode(intent)).hexdigest() or encode(journal) != journal_raw:
                        raise RuntimeError('changed validation journal intent')
                    recorded = base64.b64decode(journal['result'], validate=True)
                    if len(recorded) > 4*1024**2: raise RuntimeError('validation journal exceeds bounded capture')
                    if result is not None and result != recorded: raise RuntimeError('changed journaled validation result')
                    restore_result = result is None
                    result = recorded
                if result is None:
                    raise RuntimeError('validation already started; completion and cleanup unproven')
                validation = {validation_path: marker, outcome_path: result}
            elif os.path.lexists(journal_path):
                raise RuntimeError('validation journal without validation start')
        else:
            intent = None
            if os.path.lexists(seal_path): raise RuntimeError('sealed preparation directory missing')
            if os.path.lexists(journal_path): raise RuntimeError('journaled preparation directory missing')

        def passed(outcome):
            if outcome['status'] != 0 or outcome['signal'] is not None or outcome['error'] is not None:
                raise RuntimeError('preparation validation failed')
            if outcome.get('supervision', {}).get('cleanupConfirmed') is not True or outcome.get('capture', {}).get('complete') is not True:
                raise RuntimeError('validation cleanup or complete output unproven')

        if validation: passed(json.loads(validation[outcome_path]))
        extra = {}
        seal_raw = None
        if os.path.lexists(seal_path):
            if not validation: raise RuntimeError('seal without successful validation')
            seal_raw = regular(seal_path)
            seal = json.loads(seal_raw)
            if set(seal) != {'purpose', 'intentSha256', 'files'} or seal['purpose'] != 'EXACT_PREPARATION_SEAL':
                raise RuntimeError('invalid preparation seal')
            if seal['intentSha256'] != hashlib.sha256(encode(intent)).hexdigest(): raise RuntimeError('changed seal intent')
            if set(seal['files']) != {'evidence/fresh-release/prepared.json', 'work/enterprise/fresh/launch.json'}:
                raise RuntimeError('invalid preparation seal roles')
            extra = {p: base64.b64decode(r, validate=True) for p, r in seal['files'].items()}

        def check():
            st = parent.stat()
            if os.getppid() != owner or (st.st_dev, st.st_ino) != (parent_stat.st_dev, parent_stat.st_ino):
                raise RuntimeError('preparation writer ownership lost')
            if not published and os.path.lexists(destination): raise RuntimeError('destination appeared during preparation')
            if journal_raw is not None and regular(journal_path) != journal_raw:
                raise RuntimeError('validation journal changed')
            if intent is not None:
                st = stage.lstat()
                if not stat.S_ISDIR(st.st_mode) or intent['stage'] != {'dev': st.st_dev, 'ino': st.st_ino}:
                    raise RuntimeError('preparation directory identity changed')
                if regular(stage/intent_path) != encode(intent): raise RuntimeError('preparation intent changed')

        # Inspect the entire existing tree before completing even one file.
        def inspect(allowed, partial, complete=True, required=None):
            dirs = {'node_modules'}
            for p in list(allowed)+list(links)+list(partial):
                q = Path(p).parent
                while str(q) != '.': dirs.add(str(q)); q = q.parent
            found = set()
            def fail(error): raise error
            for root, children, names in os.walk(stage, followlinks=False, onerror=fail):
                for name in children+names:
                    path = Path(root)/name
                    p = str(path.relative_to(stage))
                    found.add(p)
                    st = path.lstat()
                    if p in links:
                        if not stat.S_ISLNK(st.st_mode) or os.readlink(path) != links[p]: raise RuntimeError('changed dependency link')
                    elif p in dirs:
                        if not stat.S_ISDIR(st.st_mode): raise RuntimeError('foreign preparation directory inode')
                    elif p in allowed:
                        if regular(path) != allowed[p]: raise RuntimeError('changed preparation file: '+p)
                    elif p in partial:
                        if not partial[p].startswith(regular(path)): raise RuntimeError('changed preparation partial: '+p)
                    else: raise RuntimeError('unknown preparation entry: '+p)
            if complete and not ((set(allowed) if required is None else required) | set(links) | {'node_modules'}).issubset(found):
                raise RuntimeError('missing preparation files or dependency links')

        if existed:
            base = dict(files, **{intent_path: encode(intent)}, **validation)
            if validation:
                partial = {p+'.preparing-partial': raw for p, raw in extra.items()}
                if restore_result: partial[outcome_path+'.preparing-partial'] = validation[outcome_path]
                inspect(dict(base, **extra), partial, required=set(base)-({outcome_path} if restore_result else set()))
            else: inspect(base, {p+'.preparing-partial': raw for p, raw in files.items()}, complete=False)
            if published: inspect(dict(base, **extra), {})
        check()
        if not existed:
            stage.mkdir(mode=0o700); sync(parent)
            st = stage.stat()
            intent = dict(expected, stage={'dev': st.st_dev, 'ino': st.st_ino})
            # A crash before this intent is durable leaves an unauthenticated
            # directory which is deliberately refused, never deleted or adopted.
            path = stage/intent_path
            path.parent.mkdir(parents=True)
            with path.open('xb') as out: out.write(encode(intent)); out.flush(); os.fsync(out.fileno())
            q = path.parent
            while q != parent: sync(q); q = q.parent

        def write(path, raw):
            check()
            if published: raise RuntimeError('published preparation is read-only')
            target = stage/path
            missing = []
            q = target.parent
            while not q.exists(): missing.append(q); q = q.parent
            for q in reversed(missing): q.mkdir(); sync(q.parent)
            temp = Path(str(target)+'.preparing-partial')
            if target.exists():
                if regular(target) != raw: raise RuntimeError('changed preparation file')
            else:
                if os.path.lexists(temp) and not raw.startswith(regular(temp)): raise RuntimeError('foreign preparation partial')
                available = os.statvfs(parent)
                if available.f_bavail*available.f_frsize < 128*1024**2 + len(raw):
                    raise RuntimeError('preparation lacks 128 MiB failure reserve')
                with temp.open('wb') as out: out.write(raw); out.flush(); os.fsync(out.fileno())
                check(); rename_exclusive(temp, target); sync(target.parent)
            if os.path.lexists(temp):
                if not raw.startswith(regular(temp)): raise RuntimeError('foreign completed partial')
                temp.unlink(); sync(target.parent)

        if restore_result:
            write(outcome_path, validation[outcome_path])
        if not validation:
            for path, raw in files.items(): write(path, raw)
            modules = stage/'node_modules'
            if not modules.exists(): modules.mkdir(); sync(stage)
            for path, target in links.items():
                check()
                if not os.path.lexists(stage/path): os.symlink(target, stage/path); sync(modules)
        allowed = dict(files, **{intent_path: encode(intent)}, **validation)
        def inspect_current():
            check()
            if seal_raw is not None and regular(seal_path) != seal_raw: raise RuntimeError('preparation seal changed')
            inspect(dict(allowed, **extra), {p+'.preparing-partial': raw for p, raw in extra.items()}, required=set(allowed))
            if published: inspect(dict(allowed, **extra), {})
        def state():
            return {'files': [{'path': p, 'bytes': len(r), 'sha256': hashlib.sha256(r).hexdigest()} for p, r in allowed.items()],
                    'validationResult': json.loads(allowed[outcome_path]) if outcome_path in allowed else None}
        inspect_current()
        print(json.dumps({'ready': True, 'stage': str(stage), 'recovered': existed, 'published': published, **state()}), flush=True)
        for line in sys.stdin:
            command = json.loads(line)
            check()
            op = command['operation']
            if op == 'check': inspect_current()
            elif op == 'validate':
                if validation_path in allowed: raise RuntimeError('validation already started')
                inspect(allowed, {})
                raw = encode({'purpose': 'PREPARATION_VALIDATION_STARTED_NOT_APPROVAL', 'binding': request['binding']})
                write(validation_path, raw); allowed[validation_path] = raw
            elif op == 'validation-result':
                if validation_path not in allowed or outcome_path in allowed: raise RuntimeError('unexpected validation result')
                inspect(allowed, {})
                raw = encode(command['result'])
                if len(raw) > 4*1024**2: raise RuntimeError('validation result exceeds bounded capture')
                # Journal the actual completed result before publishing its
                # projection. A missing/partial journal never proves completion.
                if os.path.lexists(journal_path): raise RuntimeError('unexpected validation journal')
                proposed = encode({'purpose': 'EXACT_PREPARATION_VALIDATION_RESULT',
                                   'intentSha256': hashlib.sha256(encode(intent)).hexdigest(),
                                   'result': base64.b64encode(raw).decode('ascii')})
                temporary = Path(str(journal_path)+'.partial')
                if os.path.lexists(temporary): raise RuntimeError('unfinished validation journal')
                check()
                available = os.statvfs(parent)
                if available.f_bavail*available.f_frsize < 128*1024**2 + len(proposed) + len(raw):
                    raise RuntimeError('validation journal lacks 128 MiB failure reserve')
                with temporary.open('xb') as out: out.write(proposed); out.flush(); os.fsync(out.fileno())
                check(); rename_exclusive(temporary, journal_path); sync(parent)
                journal_raw = proposed
                write(outcome_path, raw); allowed[outcome_path] = raw
            elif op == 'commit':
                if validation_path not in allowed: raise RuntimeError('preparation validation not started')
                outcome = json.loads(allowed[outcome_path])
                passed(outcome)
                inspect_current()
                proposed = command['files']
                if set(proposed) != {'evidence/fresh-release/prepared.json', 'work/enterprise/fresh/launch.json'}:
                    raise RuntimeError('invalid preparation commit roles')
                proposed_raw = encode({'purpose': 'EXACT_PREPARATION_SEAL', 'intentSha256': hashlib.sha256(encode(intent)).hexdigest(), 'files': proposed})
                if seal_raw is not None and proposed_raw != seal_raw: raise RuntimeError('different preparation seal retry')
                if published:
                    # Finish durability if the previous process died between
                    # the exclusive directory rename and the parent fsync.
                    sync(parent)
                    print(json.dumps({'ok': True, 'operation': op, **state()}), flush=True)
                    return
                if seal_raw is None:
                    temporary = Path(str(seal_path)+'.partial')
                    if os.path.lexists(temporary) and not proposed_raw.startswith(regular(temporary)):
                        raise RuntimeError('changed partial preparation seal')
                    check()
                    with temporary.open('wb') as out: out.write(proposed_raw); out.flush(); os.fsync(out.fileno())
                    check(); rename_exclusive(temporary, seal_path); sync(parent)
                    seal_raw = proposed_raw
                extra = {p: base64.b64decode(r, validate=True) for p, r in proposed.items()}
                for path, raw in extra.items():
                    if path in allowed: raise RuntimeError('preparation commit collision')
                    write(path, raw)
                inspect(dict(allowed, **extra), {})
                check()
                rename_exclusive(stage, destination)
                sync(parent)
                print(json.dumps({'ok': True, 'operation': op}), flush=True)
                return
            else: raise RuntimeError('unknown preparation operation')
            print(json.dumps({'ok': True, 'operation': op, **state()}), flush=True)
    finally: os.close(fd)


if __name__ == '__main__':
    main()
