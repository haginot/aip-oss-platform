"""Bounded hashes only: design review inventory, never a launch source manifest.

Run --write once for this proposal, then --check before review. Ignores only the
inventory's own output among Git-listed nonignored files. Git ignores are not
asserted to be a safe product authored-input policy (see PE-05). Runtime trees
are independently observed and are not recursively copied into this inventory.
"""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[4]
OUTPUT = ROOT/'work/enterprise/fresh-entry-design/prospective/review-inventory.json'
sha = lambda raw: hashlib.sha256(raw).hexdigest()

def inventory():
    listed = subprocess.check_output(['git','ls-files','-z','--cached','--others','--exclude-standard'],cwd=ROOT)
    names = set(listed.decode().strip('\0').split('\0'))
    names.update(['evidence/generated/release/adapter-trace.json','evidence/model-smoke.json'])
    names.discard(str(OUTPUT.relative_to(ROOT)))
    entries = []
    for name in sorted(names):
        path = ROOT/name
        if path.is_symlink():
            entries.append({'path':name,'type':'symlink','target':os.readlink(path)})
        elif path.is_file():
            raw = path.read_bytes()
            entries.append({'path':name,'type':'file','bytes':len(raw),'sha256':sha(raw)})
        else:
            entries.append({'path':name,'type':'missing'})
    return {'purpose':'DESIGN_REVIEW_INVENTORY_NOT_LAUNCH_AUTHORITY','schemaVersion':1,
        'runSlug':'20261113045321-0d46232f','files':entries,
        'limitations':['Git ignored files are not certified as safe authored-input exclusions.',
            'Historical/generated proof is hashed, never recursively embedded.',
            'Actual runtime is separately observed; complete command closure remains PE-06.']}

assert len(sys.argv)==2 and sys.argv[1] in ['--write','--check']
value = inventory()
if sys.argv[1]=='--write':
    assert not OUTPUT.exists(), 'review inventory already exists; do not silently replace it'
    OUTPUT.write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n')
else:
    assert value==json.loads(OUTPUT.read_bytes()), 'review inputs changed'
print(json.dumps({'status':'DESIGN_INVENTORY_MATCHES_NOT_APPROVAL','files':len(value['files']),
    'sha256':sha(OUTPUT.read_bytes())}))
