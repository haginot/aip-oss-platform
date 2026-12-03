"""Design evidence inspection. Read-only inputs, bounded JSON on stdout only."""
import gzip,hashlib,json,pathlib,re,subprocess
ROOT=pathlib.Path(__file__).resolve().parents[4]
V6=pathlib.Path('/Users/haginota/.local/state/aip-takt-recovery/fresh-enterprise-engineering-20261113-v6')
V7=V6.with_name('fresh-enterprise-engineering-20261113-v7')
sha=lambda b:hashlib.sha256(b).hexdigest()
def load(p):return json.loads(p.read_bytes())
def record(p):
 b=p.read_bytes();return {'path':str(p),'bytes':len(b),'sha256':sha(b)}
index=load(V6/'operator-review-index.json')
for e in index['proofs']:
 assert record(pathlib.Path(e['path']))==e,e['path']
cleanup=index['cleanupObservation'];assert sha(pathlib.Path(cleanup['path']).read_bytes())==cleanup['sha256']
declaration=load(V6/'operator-volume-host/legacy-capacity-harness.json')
original=(ROOT/'tests/native-controls/http.test.mjs').read_text()
harness=(V6/'operator-volume-host/legacy-capacity.test.mjs').read_text()
marker="test('real 64 MiB filesystem capacity refusal through HTTP gate'"
body=original[original.index(marker):]
relocated=harness[harness.index(marker):]
exact_old='"/private/tmp/aip-fresh-WknXrH/v/write/repo/tests/native-controls/http-fixture.mjs"'
assert relocated.count(exact_old)==1
assert relocated.replace(exact_old,"join(import.meta.dirname, 'http-fixture.mjs')")==body
assert sha(original.encode())==declaration['originalFileSha256']
assert sha(body.encode())==declaration['originalTestBodySha256']
assert sha(harness.encode())==declaration['harnessSha256']
proofs=[]
for name in ['operator-volume-r1','operator-legacy-capacity-r1']:
 value=load(V6/(name+'-result.json'));tap=(V6/(name+'.tap')).read_bytes()
 assert sha(tap)==value['tapSha256']
 inputs=load(V6/(name+'-input.json'))['files']
 changed=[p for p,h in inputs.items() if not (ROOT/p).is_file() or sha((ROOT/p).read_bytes())!=h]
 proofs.append({'result':value,'inputManifest':record(V6/(name+'-input.json')),'changedSinceObservation':changed,
  'tapSummary':{k:re.findall(r'^# '+k+r' (\d+)$',tap.decode(),re.M) for k in ['tests','pass','fail','skipped']}})
admission=load(V7/'capacity-admission.json')
measure=subprocess.run(['/usr/bin/du','-skx',*admission['counted']],capture_output=True,text=True)
assert measure.returncode==0,measure.stderr
rows=[]
for line in measure.stdout.splitlines():
 size,path=line.split('\t',1);rows.append({'path':path,'allocatedBytes':int(size)*1024})
assert {r['path'] for r in rows}==set(admission['counted'])
active=sum(r['allocatedBytes'] for r in rows)+admission['liveCapacityReservation']+admission['exportReserve']
assert active<=admission['limit'],'current measured aggregate exceeds capacity'
calibration=load(V6/'operator-calibration-r10-result.json')
source=load(ROOT/'work/enterprise/fresh-entry-design/v7/source-proof-audit.json')
paths=[V6/'result.json',V6/'operator-calibration-r10-result.json',V6/'operator-calibration-r10-storage.json',
 V6/'operator-read-r10-zstd.py',V6/'operator-v7-transition-readback.json',V7/'capacity-admission.json',
 V7/'operator-protected-integrity-startup.json',ROOT/'ENTERPRISE_MISSION_ORDER.md',
 ROOT/'work/enterprise/DELIVERY.md',ROOT/'work/enterprise/BATCH_REVIEW.md',ROOT/'work/enterprise/FINALIZATION.md']
print(json.dumps({'purpose':'V7_SUPPLEMENTAL_AND_CAPACITY_OBSERVATION_NOT_APPROVAL',
 'v6Index':record(V6/'operator-review-index.json'),'verifiedIndexedProofs':len(index['proofs']),
 'legacyBody':declaration,'supplemental':proofs,'sourceRecords':[record(p) for p in paths],
 'v6Terminal':load(V6/'result.json'),
 'r10':{k:v for k,v in calibration.items() if k!='samples'},'r10SampleCount':len(calibration['samples']),
 'startupAdmission':admission,'currentCapacity':{'measurement':'du -skx; read-only point-in-time, not reservation acquisition','roots':rows,
 'retainedBytes':sum(r['allocatedBytes'] for r in rows),'liveReservation':admission['liveCapacityReservation'],
 'exportReservation':admission['exportReserve'],'totalBytes':active,'headroomBytes':admission['limit']-active},
 'scope':{k:v for k,v in source['scope'].items() if k in ['issues','leaves','parents','catalogACs','businessUseCases','batches','budget','snapshotFiles','sharedChanges']},
 'operatorObservationsAreApprovals':False},ensure_ascii=False,indent=2))
