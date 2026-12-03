"""Hash this design's actual review inputs without nesting previous evidence.

Writes stdout only. Run after inspect-evidence/observe. The manifest does not
include itself, future reports, credentials, sessions, node_modules or caches.
Generated proof objects are individually hashed, not embedded.
"""
import hashlib,json,pathlib,re,subprocess
ROOT=pathlib.Path(__file__).resolve().parents[4]
sha=lambda b:hashlib.sha256(b).hexdigest()
excluded=ROOT/'config/fresh-historical-outputs.json'
historical={e['path'] for e in json.loads(excluded.read_bytes())['files']}
own='work/enterprise/fresh-entry-design/v7/'
proofs={own+p for p in ['source-proof-audit.json','runtime-checks.json','v6-terminal.json','evidence-checks.json','capacity-references.json','checks.json']}
skip=proofs|{own+'review-inventory.json'}
files=[];links=[]
generated=set(json.loads((ROOT/'config/fresh-output-paths.json').read_bytes())['paths'])
# git enumerates tracked and nonignored untracked inputs without traversing the
# externally linked dependencies. It does not stage any files.
names=subprocess.check_output(['git','ls-files','-co','--exclude-standard','-z'],cwd=ROOT).decode().split('\0')
for name in sorted(set(names)-{''}):
 if name in skip or name in historical or name in generated or name.startswith(('evidence/enterprise/','.native-controls-runtime/','.git/','node_modules/')):continue
 if re.fullmatch(r'evidence/runs/[^/]+\.log',name):continue
 if name=='work/enterprise/progress.json':continue
 path=ROOT/name
 if path.is_symlink():links.append({'path':name,'target':str(path.readlink())});continue
 if not path.is_file():continue
 raw=path.read_bytes();files.append({'path':name,'bytes':len(raw),'sha256':sha(raw)})
# Existing protected evidence remains a source authority boundary.
for name in ['evidence/FAILURES.md','evidence/ACCEPTANCE_MATRIX.md','evidence/model-smoke.json','evidence/generated/release/adapter-trace.json']:
 if not any(e['path']==name for e in files):
  p=ROOT/name;raw=p.read_bytes();files.append({'path':name,'bytes':len(raw),'sha256':sha(raw)})
evidence=[]
for name in sorted(proofs):
 p=ROOT/name
 if p.is_file():
  b=p.read_bytes();evidence.append({'path':name,'bytes':len(b),'sha256':sha(b)})
print(json.dumps({'schemaVersion':1,'purpose':'V7_ENGINEERING_DESIGN_INPUTS_NOT_APPROVAL',
 'root':str(ROOT),'sourceFiles':sorted(files,key=lambda e:e['path']),'sourceLinks':links,
 'evidenceObjects':evidence,'historicalOutputRegistrySha256':sha(excluded.read_bytes()),
 'limitations':['Engineering design inventory, not product release-source authority.',
 'Generated evidence is separately hash-bound; unknown nonignored authored files are included.',
 'Actual executing runtime is independently bound by runtime-checks.json; no cache supplies authored code.']},ensure_ascii=False,indent=2))
