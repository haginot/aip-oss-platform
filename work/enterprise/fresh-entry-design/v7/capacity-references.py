"""Complete textual scan of inherited capacity-contract locations; stdout only."""
import hashlib,json,pathlib,re
ROOT=pathlib.Path(__file__).resolve().parents[4]
pattern=re.compile(r'768|\b80\s?(?:MiB|\*)|5149|5,149|44\s?(?:GiB|\*)|64\s?\*\s?1024\s?\*\*\s?2|16\s?\*\s?1024\s?\*\*\s?2')
files=[]
for directory in ['scripts/enterprise','scripts/native-controls','tests/enterprise','tests/native-controls','work/enterprise/fresh-entry-design']:
 for p in sorted((ROOT/directory).rglob('*')):
  name=str(p.relative_to(ROOT))
  if not p.is_file() or p.suffix not in ['.mjs','.py','.md'] or '/v7/' in name:continue
  raw=p.read_bytes();rows=[{'line':n,'text':line} for n,line in enumerate(raw.decode().splitlines(),1) if pattern.search(line)]
  if rows:files.append({'path':name,'sha256':hashlib.sha256(raw).hexdigest(),'matches':rows,
   'disposition':'IMMUTABLE_HISTORICAL' if '/historical/' in name else 'REVIEW_DISPATCH_OR_EXPLICITLY_RETAIN_PER_V7_CAPACITY'})
print(json.dumps({'purpose':'CAPACITY_TEXT_REFERENCES_NOT_POLICY_OR_APPROVAL','files':files},indent=2))
