"""Read exact terminal archive metadata without extracting or following links."""
import hashlib,json,pathlib,tarfile
base=pathlib.Path('/Users/haginota/.local/state/aip-takt-recovery/fresh-enterprise-engineering-20261113-v6')
path=base/'run-evidence.tar.gz'
result={'purpose':'HISTORICAL_TERMINAL_OBSERVATION_NOT_APPROVAL','archiveSha256':hashlib.sha256(path.read_bytes()).hexdigest(),'files':[]}
with tarfile.open(path) as archive:
 for member in archive:
  if not member.isfile() or pathlib.PurePosixPath(member.name).name.startswith('._') or not (member.name.endswith('meta.json') or '/reports/' in member.name or member.name.endswith('.jsonl')):continue
  raw=archive.extractfile(member).read()
  item={'path':member.name,'bytes':len(raw),'sha256':hashlib.sha256(raw).hexdigest()}
  if member.name.endswith('meta.json'):
   meta=json.loads(raw)
   item['meta']={k:meta.get(k) for k in ['workflow','runSlug','status','currentStep','currentIteration','phase','startTime','updatedAt']}
  if member.name.endswith('.jsonl'):
   rows=[json.loads(line) for line in raw.splitlines() if line.strip()]
   item['starts']=[{k:r.get(k) for k in ['step','iteration','timestamp']} for r in rows if r.get('type')=='step_start']
   item['lastEvents']=[{k:r.get(k) for k in ['type','step','iteration','timestamp','status']} for r in rows[-6:]]
  if '/reports/' in member.name and '/history/' not in member.name and not pathlib.PurePosixPath(member.name).name.startswith('.'):
   item['report']=raw.decode()
  result['files'].append(item)
print(json.dumps(result,ensure_ascii=False,indent=2))
