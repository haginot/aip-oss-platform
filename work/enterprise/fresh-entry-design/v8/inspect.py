"""v8 design observations only. Reads exact files; stdout is not approval.

No archive extraction, no old archival commands, no central state mutation.
The separate prospective/audit.py reads every original issue/GitHub body.
"""
import gzip, hashlib, json, pathlib, re, subprocess, tarfile

ROOT = pathlib.Path(__file__).resolve().parents[4]
BASE = pathlib.Path('/Users/haginota/.local/state/aip-takt-recovery')
V6 = BASE/'fresh-enterprise-engineering-20261113-v6'
V7 = BASE/'fresh-enterprise-engineering-20261113-v7'
V8 = BASE/'fresh-enterprise-engineering-20261115-v8'
sha = lambda b: hashlib.sha256(b).hexdigest()
def load(p): return json.loads(p.read_bytes())
def record(p):
    b = p.read_bytes()
    return {'path': str(p), 'bytes': len(b), 'sha256': sha(b)}

index = load(V6/'operator-review-index.json')
for e in index['proofs']: assert record(pathlib.Path(e['path'])) == e, e['path']
cleanup = index['cleanupObservation']
assert sha(pathlib.Path(cleanup['path']).read_bytes()) == cleanup['sha256']
supplements = []
for name in ['operator-volume-r1', 'operator-legacy-capacity-r1']:
    result = load(V6/(name+'-result.json'))
    tap = (V6/(name+'.tap')).read_bytes()
    assert sha(tap) == result['tapSha256']
    supplements.append({'result': result, 'tap': record(V6/(name+'.tap')),
                        'summary': {k: re.findall(r'^# '+k+r' (\d+)$', tap.decode(), re.M)
                                    for k in ['tests','pass','fail','skipped']}})

terminals = []
for base in [V6, V7]:
    path = base/'run-evidence.tar.gz'
    rows = []
    with tarfile.open(path, 'r:gz') as archive:
        for m in archive:
            if not m.isfile() or pathlib.PurePosixPath(m.name).name.startswith('._'): continue
            if not (m.name.endswith('meta.json') or '/reports/' in m.name or m.name.endswith('.jsonl')): continue
            raw = archive.extractfile(m).read()
            e = {'path': m.name, 'bytes': len(raw), 'sha256': sha(raw)}
            if m.name.endswith('meta.json'):
                v=json.loads(raw); e['meta']={k:v.get(k) for k in ['workflow','runSlug','status','currentStep','currentIteration','phase']}
            elif m.name.endswith('.jsonl'):
                events=[json.loads(s) for s in raw.splitlines() if s.strip()]
                e['starts']=[{k:x.get(k) for k in ['step','iteration','timestamp']} for x in events if x.get('type')=='step_start']
                e['tail']=[{k:x.get(k) for k in ['type','step','iteration','status']} for x in events[-6:]]
            elif '/history/' not in m.name:
                e['report']=raw.decode()
            rows.append(e)
    result=load(base/'result.json')
    assert sha(path.read_bytes()) == result['evidenceSha256']
    terminals.append({'archive':record(path),'operatorResult':result,'records':rows})

compression=load(V7/'candidate-patch-compression.json')
packed=(V7/'candidate.patch.gz').read_bytes(); raw=gzip.decompress(packed)
assert (len(packed),sha(packed)) == (compression['compressedBytes'],compression['compressedSha256'])
assert (len(raw),sha(raw)) == (compression['rawBytes'],compression['rawSha256'])
admission=load(V8/'capacity-admission.json')
measurement=subprocess.run(['/usr/bin/du','-skx',*admission['counted']],capture_output=True,text=True,check=True)
roots=[]
for line in measurement.stdout.splitlines():
    count,path=line.split('\t',1); roots.append({'path':path,'allocatedBytes':int(count)*1024})
assert {r['path'] for r in roots} == set(admission['counted'])
retained=sum(r['allocatedBytes'] for r in roots)
total=retained+admission['liveCapacityReservation']+admission['exportReserve']
assert total<=admission['limit']

scope=load(ROOT/'work/enterprise/fresh-entry-design/v8/source-proof-audit.json')
out={'purpose':'V8_DESIGN_OBSERVATIONS_NOT_APPROVAL','v6Index':record(V6/'operator-review-index.json'),
     'v6VerifiedProofs':len(index['proofs']),'supplements':supplements,'terminals':terminals,
     'v7PatchReadback':compression,'startup':admission,
     'capacity':{'method':'du -skx; point-in-time, not a new reservation', 'roots':roots,
                 'retainedBytes':retained,'totalBytes':total,'headroomBytes':admission['limit']-total},
     'sourceRecords':[record(p) for p in [V8/'operator-resumption-readback.json',V8/'capacity-admission.json',
        V7/'operator-design-review-readback.json',V6/'operator-calibration-r10-result.json',
        V6/'operator-calibration-r10-storage.json',V6/'operator-read-r10-zstd.py',
        ROOT/'ENTERPRISE_MISSION_ORDER.md']],
     'scopeSummary':{k:scope['scope'][k] for k in ['snapshotFiles','issues','leaves','parents','businessUseCases','catalogACs','batches','budget','sharedChanges']},
     'limitations':['No retirement, launch, fixture execution or approval.',
                    'Historical host results require current frozen qualification.',
                    'Patch readback proves stored bytes, not implementation correctness.']}
print(json.dumps(out,ensure_ascii=False,indent=2))
