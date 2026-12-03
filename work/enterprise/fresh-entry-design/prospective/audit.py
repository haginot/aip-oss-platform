"""Read-only source/proof audit; stdout only. No authority or approval writes.

Run from this checkout with python3. The retained v5 auditor reads every original
body, including non-AC text; this wrapper verifies raw operator proof separately.
It never expands an archive onto disk or reads credentials/provider transcripts.
"""
import gzip
import hashlib
import io
import json
from pathlib import Path
import runpy
import contextlib
import tarfile

ROOT = Path(__file__).resolve().parents[4]
HOST = Path('/Users/haginota/.local/state/aip-takt-recovery/fresh-enterprise-engineering-20261113-v5')
sha = lambda raw: hashlib.sha256(raw).hexdigest()
def record(p):
    raw = p.read_bytes()
    return {'path': str(p), 'bytes': len(raw), 'sha256': sha(raw)}

buffer = io.StringIO()
with contextlib.redirect_stdout(buffer):
    runpy.run_path(str(ROOT/'work/enterprise/fresh-entry-design/v5/audit.py'))
scope = json.loads(buffer.getvalue())
index = json.loads((HOST/'operator-review-index.json').read_bytes())
for e in index['proofs']:
    assert record(Path(e['path'])) == e, e['path']

manifest_path = HOST/'operator-provider-r5-evidence-manifest.json'
manifest = json.loads(manifest_path.read_bytes())
with tarfile.open(manifest['archive'], 'r:gz') as archive:
    members = {m.name.removeprefix('./'): m for m in archive.getmembers() if m.isfile()}
    assert set(members) == {e['path'] for e in manifest['files']}
    for e in manifest['files']:
        raw = archive.extractfile(members[e['path']]).read()
        assert len(raw) == e['bytes'] and sha(raw) == e['sha256'], e['path']
    runtime_name = next(n for n in members if '/events/runtime-' in n)
    provider_runtime = json.loads(archive.extractfile(members[runtime_name]).read())
    # Inspect engine-written raw proof; do not infer phases from a session store.
    phases = [json.loads(archive.extractfile(m).read()) for n,m in members.items() if '/events/phase-' in n]
    assert sorted(p['phase'] for p in phases) == [1,2]
    assert len({p['providerSessionId'] for p in phases}) == 1
    assert all(p['executionId'] == provider_runtime['executionId'] for p in phases)

raw = gzip.decompress((HOST/'operator-volume-host/capacity-http-proof-r3.json.gz').read_bytes())
compression = json.loads((HOST/'operator-volume-host/capacity-http-proof-r3-compression.json').read_bytes())
assert len(raw) == compression['rawBytes'] and sha(raw) == compression['rawSha256']
capacity = json.loads(raw)
assert capacity['exit']['code'] == 0 and capacity['result']['ok']
assert capacity['result']['capacity']['code'] == 'ENOSPC'
assert capacity['result']['capacity']['bytes'] > 16*1024**2
assert any(c['name']=='recovery-control' and c['status']=='completed' for c in capacity['result']['checks'])

observations = []
for name in ['operator-capacity-http-r3','operator-native-r4','operator-provider-r5']:
    path = HOST/(name+'-input.json')
    inputs = json.loads(path.read_bytes())['files']
    changed = []
    for name_, expected in inputs.items():
        p = ROOT/name_
        actual = sha(p.read_bytes()) if p.is_file() else None
        if actual != expected:
            changed.append({'path': name_, 'observed': expected, 'current': actual})
    native = {n:h for n,h in inputs.items() if n.startswith(('scripts/native-controls/','tests/native-controls/'))}
    result = json.loads((HOST/(name+'-result.json')).read_bytes())
    tap = (HOST/(name+'.tap')).read_bytes()
    assert sha(tap) == result['tapSha256']
    observations.append({'name':name,'inputManifest':record(path),'boundFiles':len(inputs),
        'changedSinceObservation':changed,'nativeFiles':len(native),
        'changedNativeFiles':[e for e in changed if e['path'] in native],
        'result':result,'tap':record(HOST/(name+'.tap'))})

volume = json.loads((HOST/'operator-volume-host/result.json').read_bytes())
volume_changes = [n for n,h in volume['sourceFiles'].items() if sha((ROOT/n).read_bytes()) != h]
old = Path('/Users/haginota/.local/state/aip-takt-recovery/20261110-protected.h32dnYws')
inventory = (old/'inventory.json').read_bytes()
assert sha(inventory) == (old/'inventory.sha256').read_text().strip()
historical = json.loads(inventory)
anchors = []
for name,expected in historical['anchors'].items():
    p = Path(historical['root'])/name
    anchors.append({**record(p),'originalSha256':expected,'matches':sha(p.read_bytes())==expected})
assert all(e['matches'] for e in anchors), 'historical authority anchor changed'
protected = []
for e in json.loads((ROOT/'work/enterprise/plan.json').read_bytes())['protectedFiles']:
    for base in [ROOT, Path(historical['root'])]:
        actual = record(base/e['path'])
        assert actual['sha256'] == e['sha256'], 'protected original changed'
        protected.append(actual)

print(json.dumps({'purpose':'PROSPECTIVE_DESIGN_AUDIT_NOT_APPROVAL',
    'scope':scope, 'operatorIndex':record(HOST/'operator-review-index.json'),
    'verifiedIndexedProofs':len(index['proofs']), 'providerArchiveReadbackFiles':len(manifest['files']),
    'providerPhases':phases,'providerRuntimeRecord':{'schemaVersion':provider_runtime['schemaVersion'],
        'stateId':provider_runtime['stateId'],'executionId':provider_runtime['executionId']},
    'capacityProof':{'compressed':record(HOST/'operator-volume-host/capacity-http-proof-r3.json.gz'),
        'rawSha256':sha(raw),'capacityBytes':capacity['capacityBytes'],'result':capacity['result'],
        'runtimeDigest':capacity['runtimeIdentity']['digest']},
    'observations':observations,'volumeSourceChanges':volume_changes,
    'historicalArchiveInventory':record(old/'inventory.json'),'historicalAnchors':anchors,
    'protectedOriginals':protected,
    'limitations':['Operator observations are not approvals.','No old cold payload scan or archival mutation.',
        'Scope comparison is not business acceptance.','Changed non-native inputs require new qualification.']},
    ensure_ascii=False,indent=2))
