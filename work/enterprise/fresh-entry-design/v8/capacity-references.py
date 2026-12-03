"""Enumerate inherited capacity statements, preserving exact source bytes."""
import hashlib,json,pathlib,re
ROOT=pathlib.Path(__file__).resolve().parents[4]
pattern=re.compile(r'\b(?:768|640|80|128|512|5149|5,149|236|44)\b|occurrenceEnvelope|gatesPerOccurrence|receiptsPerGate')
paths={ROOT/'ENTERPRISE_MISSION_ORDER.md'}
for directory in ['scripts/enterprise','scripts/native-controls','tests/enterprise','tests/native-controls','work/enterprise']:
    paths|={p for p in (ROOT/directory).rglob('*') if p.is_file() and p.suffix in ['.md','.mjs','.py']}
rows=[]
for p in sorted(paths):
    name=str(p.relative_to(ROOT))
    if '/v8/' in name or '/management-input-' in name or '/issues/' in name:continue
    raw=p.read_bytes();matches=[{'line':n,'text':s} for n,s in enumerate(raw.decode().splitlines(),1) if pattern.search(s)]
    if not matches:continue
    kind='HISTORICAL_RECORD_NO_REWRITE' if any(t in name for t in ['/historical/','fresh-entry-implementation/','fresh-entry-design/']) else 'REVIEW_LIVE_DISPATCH_OR_RETAIN_FORMAT_LIMIT'
    rows.append({'path':name,'sha256':hashlib.sha256(raw).hexdigest(),'disposition':kind,'matches':matches})
print(json.dumps({'purpose':'V8_CAPACITY_REFERENCE_AUDIT_NOT_POLICY','resolution':'v8/CAPACITY.md reconciliation table; current callers require policy2 and qualified new enforcement profile','files':rows},indent=2))
