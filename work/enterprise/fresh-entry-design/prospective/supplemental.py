"""Read-only full-byte verification of the v6 supplemental proofs. stdout only."""
import gzip
import hashlib
import json
from pathlib import Path
ROOT = Path(__file__).resolve().parents[4]
HOST = Path('/Users/haginota/.local/state/aip-takt-recovery/fresh-enterprise-engineering-20261113-v6')
sha = lambda b: hashlib.sha256(b).hexdigest()
index_raw = (HOST/'operator-review-index.json').read_bytes()
index = json.loads(index_raw)
for e in index['proofs']:
    raw = Path(e['path']).read_bytes()
    assert len(raw)==e['bytes'] and sha(raw)==e['sha256'],e['path']
cleanup_ref = index['cleanupObservation']
cleanup_raw = Path(cleanup_ref['path']).read_bytes()
assert sha(cleanup_raw)==cleanup_ref['sha256'], 'cleanup observation changed'
original=(ROOT/'tests/native-controls/http.test.mjs').read_text()
start=original.index("test('real 64 MiB filesystem capacity refusal through HTTP gate'")
body=original[start:]
harness=(HOST/'operator-volume-host/legacy-capacity.test.mjs').read_text()
relocated=harness[harness.index("test('real 64 MiB filesystem capacity refusal through HTTP gate'"):]
restored=relocated.replace('"'+str(ROOT/'tests/native-controls/http-fixture.mjs')+'"', "join(import.meta.dirname, 'http-fixture.mjs')")
assert restored==body,'host harness changed original test body beyond fixture pathname'
declared=json.loads((HOST/'operator-volume-host/legacy-capacity-harness.json').read_bytes())
assert sha(body.encode())==declared['originalTestBodySha256']
assert sha(original.encode())==declared['originalFileSha256']
assert sha(harness.encode())==declared['harnessSha256']
observations=[]
for name in ['operator-volume-r1','operator-legacy-capacity-r1']:
    result=json.loads((HOST/(name+'-result.json')).read_bytes())
    assert sha((HOST/(name+'.tap')).read_bytes())==result['tapSha256']
    source=json.loads((HOST/(name+'-input.json')).read_bytes())['files']
    changes=[n for n,h in source.items() if not (ROOT/n).is_file() or sha((ROOT/n).read_bytes())!=h]
    observations.append({'name':name,'result':result,'currentChanges':changes,
        'inputManifestSha256':sha((HOST/(name+'-input.json')).read_bytes())})
proofs=[]
for e in index['proofs']:
    if not e['path'].endswith('.json.gz'):continue
    raw=gzip.decompress(Path(e['path']).read_bytes())
    value=json.loads(raw)
    proofs.append({'path':e['path'],'rawSha256':sha(raw),'rawBytes':len(raw),'proof':value})
volume_source=json.loads((HOST/'operator-volume-host/input.json').read_bytes())
print(json.dumps({'purpose':'SUPPLEMENTAL_DESIGN_READBACK_NOT_APPROVAL',
    'indexSha256':sha(index_raw),'verifiedIndexEntries':len(index['proofs']),
    'cleanupObservation':{'reference':cleanup_ref,'observed':json.loads(cleanup_raw)},
    'exactLegacyBody':declared,'observations':observations,'proofs':proofs,
    'relocatedVolumeInputs':volume_source},indent=2))
