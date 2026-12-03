"""Design input inventory, not a release/approval manifest. stdout only.

Walks all authored files including unknown/untracked ones. Exact generated proof
objects are separately hash-bound; no proof bodies are recursively embedded.
Runtime/dependencies are bound independently by runtime-observation.json.
"""
import hashlib, json, pathlib, re
ROOT=pathlib.Path(__file__).resolve().parents[4]
own='work/enterprise/fresh-entry-design/v8/'
proofs={own+p for p in ['source-proof-audit.json','runtime-observation.json','evidence-checks.json',
                       'capacity-references.json','checks.json']}
skip={'.git','node_modules','.native-controls-runtime','evidence/enterprise','work/enterprise/progress.json',
      '.takt/runs','.takt/worktrees','.takt/quality-gates/logs','.takt/persona_sessions.json','.takt/project-execution-lock',
      own+'review-inventory.json'}|proofs
historical=json.loads((ROOT/'config/fresh-historical-outputs.json').read_bytes())['files']
skip|={e['path'] for e in historical}
skip|=set(json.loads((ROOT/'config/fresh-output-paths.json').read_bytes())['paths'])
skip|={'evidence/fresh-release/source.json','evidence/fresh-release/review.json','evidence/fresh-release/prepared.json',
       'evidence/fresh-launch-intent.json','evidence/fresh-launch-registration.json','evidence/fresh-launch-result.json'}
sha=lambda b:hashlib.sha256(b).hexdigest()
def record(p):
    b=p.read_bytes();return {'path':str(p.relative_to(ROOT)),'bytes':len(b),'sha256':sha(b)}
files=[];links=[]
def walk(base):
    for p in sorted(base.iterdir()):
        name=str(p.relative_to(ROOT))
        if name in skip or re.fullmatch(r'evidence/runs/[^/]+\.log',name):continue
        if p.is_symlink():links.append({'path':name,'target':str(p.readlink())})
        elif p.is_dir():walk(p)
        elif p.is_file():files.append(record(p))
        else:raise RuntimeError('unknown authored file type '+name)
walk(ROOT)
evidence=[record(ROOT/p) for p in sorted(proofs) if (ROOT/p).is_file()]
print(json.dumps({'schemaVersion':1,'purpose':'V8_DESIGN_INPUTS_NOT_RELEASE_OR_APPROVAL',
 'sourceFiles':files,'sourceLinks':links,'evidenceObjects':evidence,
 'sourceDigest':sha(json.dumps({'files':files,'links':links},sort_keys=True,separators=(',',':')).encode()),
 'exactExcludedPaths':sorted(skip),
 'limitations':['Runtime and managed SDK have independent full-tree bindings.',
 'Product final release-source inventory must bind approved v8 contracts; this file grants no authority.',
 'Unknown authored files are included. Prior proofs are referenced by hashes, never nested by content.']},indent=2))
