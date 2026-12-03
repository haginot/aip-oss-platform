"""Emit a source inventory, emit a review manifest, or verify both; never write.

python3 work/enterprise/fresh-entry-design/v5/manifest.py source > .../source-manifest.json
python3 work/enterprise/fresh-entry-design/v5/manifest.py review > .../review-manifest.json
python3 work/enterprise/fresh-entry-design/v5/manifest.py check
"""
import hashlib
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[4]
OUT = Path(__file__).resolve().parent
PREFIX = str(OUT.relative_to(ROOT)) + '/'
GENERATED = {PREFIX + 'source-manifest.json', PREFIX + 'review-manifest.json'}

def sha(raw):
    return hashlib.sha256(raw).hexdigest()

def record(path):
    assert not path.is_symlink(), str(path)
    raw = path.read_bytes()
    return {'path': str(path.relative_to(ROOT)), 'bytes': len(raw), 'sha256': sha(raw)}

def source():
    names = subprocess.check_output(['git', 'ls-files', '-c', '-o', '--exclude-standard', '-z'], cwd=ROOT).decode().split('\0')
    return {'schemaVersion': 1, 'purpose': 'V5_DESIGN_SOURCE_INVENTORY_NOT_RUNTIME_AUTHORITY',
            'excludedSelfReferentialFiles': sorted(GENERATED),
            'entries': [record(ROOT / p) for p in sorted(set(names) - GENERATED - {''}) if (ROOT / p).is_file()]}

def review():
    names = ['ARCHITECTURE.md', 'IMPLEMENTATION_HANDOFF.md', 'audit.py', 'manifest.py',
             'observe.mjs', 'check.mjs', 'source-audit.json', 'observations.json',
             'provider-observation.json', 'check-result.json', 'doctor.txt',
             'enterprise-lifecycle.proposed.yaml', 'source-manifest.json']
    retained = ['ARCHITECTURE.md', 'SESSION_BOOTSTRAP.md', 'SELECTION_V2.md', 'RESUME_V2.md',
                'scope-and-batches.json', 'runtime.proposed.yaml', 'historical/manifest.json']
    return {'schemaVersion': 1, 'purpose': 'V5_ENGINEERING_DESIGN_REVIEW_NOT_APPROVAL',
            'runSlug': '20261113024128-13ae3159', 'stateId': 'ae95ee46-ae12-4712-b188-d3115ab75d1c',
            'workflowRef': 'project:sha256:d02c189cf47e7a08de7f71092510f4805a092b265902f0dcc3d95673ad48c49f',
            'entries': [record(OUT / p) for p in names] + [record(OUT.parent / p) for p in retained],
            'reportBinding': 'Independent reviewer must bind actual completed design Phase 2/report bytes separately; no anticipated report hash',
            'enterpriseInitializationAuthorized': False}

mode = sys.argv[1]
if mode == 'check':
    assert json.loads((OUT / 'source-manifest.json').read_bytes()) == source(), 'source manifest changed'
    assert json.loads((OUT / 'review-manifest.json').read_bytes()) == review(), 'review manifest changed'
    observation = json.loads((OUT / 'observations.json').read_bytes())
    checked = []
    for r in observation['oldAuthority']:
        assert r['ok'], 'old authority was unreadable'
        checked.append(r['value'])
    for r in observation['protectedRecords']:
        checked.append(r['checkout']); assert r['original']['ok']; checked.append(r['original']['value'])
    checked += observation['archiveMetadata']
    for r in checked:
        raw = Path(r['path']).read_bytes()
        assert len(raw) == r['bytes'] and sha(raw) == r['sha256'], 'preserved file changed: ' + r['path']
    print(json.dumps({'status': 'V5_DESIGN_MANIFESTS_AND_PRESERVED_BYTES_VERIFIED',
                      'sourceFiles': len(source()['entries']), 'preservedFiles': len(checked),
                      'reviewManifestSha256': sha((OUT / 'review-manifest.json').read_bytes())}))
else:
    assert mode in ['source', 'review']
    print(json.dumps(source() if mode == 'source' else review(), ensure_ascii=False, indent=2))
