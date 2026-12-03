"""Read-only v5 scope audit. stdout is evidence, never an approval or state write.

Read every complete original body and compare immutable history against its own
manifest, not against the evolving implementation. No --write mode.
"""
import hashlib
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[4]
DESIGN = ROOT / 'work/enterprise/fresh-entry-design'
SOURCE = ROOT / 'work/enterprise/management-input-20261113'
MANAGEMENT = SOURCE / 'work/enterprise'

def sha(raw):
    return hashlib.sha256(raw).hexdigest()

def load(path):
    return json.loads(path.read_bytes())

def record(path):
    raw = path.read_bytes()
    return {'path': str(path.relative_to(ROOT)), 'bytes': len(raw), 'sha256': sha(raw)}

manifest = load(SOURCE / 'manifest.json')
assert (manifest['revision'], manifest['issues'], manifest['businessUseCases']) == (7, 231, 133)
assert set(manifest['files']) == {str(p.relative_to(MANAGEMENT)) for p in MANAGEMENT.rglob('*') if p.is_file()}
for name, expected in manifest['files'].items():
    raw = (MANAGEMENT / name).read_bytes()
    assert len(raw) == expected['bytes'] and sha(raw) == expected['sha256'], name

historical = load(DESIGN / 'historical/manifest.json')
for e in historical['entries']:
    raw = (DESIGN / 'historical' / e['path']).read_bytes()
    assert (len(raw), sha(raw)) == (e['bytes'], e['sha256']), e['path']

old = load(DESIGN / 'historical/work/enterprise/backlog.json')
old_plan = load(DESIGN / 'historical/work/enterprise/plan.json')
new = load(MANAGEMENT / 'backlog.json')
projection = load(DESIGN / 'scope-and-batches.json')
github = load(ROOT / 'work/enterprise/github-open-20261113.json')
publication = load(MANAGEMENT / 'github-publication.json')
before = {i['id']: i for i in old['items']}
items = {i['id']: i for i in new['items']}
assert len(before) == 190 and len(items) == len(new['items']) == 231
assert all(i['status'] == 'OPEN' for i in items.values())
assert [i['original'] for i in projection['issues']] == new['items']
assert sum(len(i['acceptance']) for i in items.values()) == 773
assert sum(i['kind'] == 'use-case' for i in items.values()) == 133
changes = [{'id': k, 'fields': sorted(f for f in set(v) | set(items[k]) if v.get(f) != items[k].get(f))}
           for k, v in before.items() if v != items[k]]
assert changes == [{'id': 'ENT-000', 'fields': ['children']}]

def descendants(key, stack=()):
    assert key not in stack
    children = items[key]['children']
    return [key] if not children else [x for child in children for x in descendants(child, (*stack, key))]

body_records = []
for key, item in items.items():
    assert sorted(item['children']) == sorted(k for k, i in items.items() if i['parent'] == key)
    assert all(d in items for d in item['dependsOn'])
    descendants(key)
    path = MANAGEMENT / 'issues' / (key + '.md')
    text = path.read_bytes().decode('utf-8')  # entire body, including non-AC sections
    assert all(ac in text for ac in item['acceptance']), key
    row = {'id': key, 'current': record(path), 'catalogACs': len(item['acceptance']),
           'bodyCheckboxes': len(re.findall(r'^- \[ \] ', text, re.M))}
    if key in before:
        prior = ROOT / 'work/enterprise/issues' / (key + '.md')
        prior_raw = prior.read_bytes()
        assert all(ac in prior_raw.decode('utf-8') for ac in before[key]['acceptance'])
        row.update(historical=record(prior), identical=prior_raw == path.read_bytes())
        old_issue = next(i for i in old_plan['issues'] if i['id'] == key)
        proposed = next(i for i in projection['issues'] if i['id'] == key)
        assert proposed['historicalTestContract'] == {k: old_issue[k] for k in ['suites', 'acceptanceTests']}
    body_records.append(row)
assert [r['id'] for r in body_records if r.get('identical') is False] == ['ENT-000']

gh_records = []
assert github['repository'] == publication['repository'] == 'haginot/aip-oss-platform'
assert len(github['issues']) == 22
for g in github['issues']:
    key = g['id']; raw = g['body'].encode('utf-8')
    assert key in items and g['status'] == 'OPEN'
    assert g['number'] == publication['issues'][key]['number']
    assert g['url'] == publication['issues'][key]['url']
    assert '<!-- aip-enterprise:' + key + ' -->' in g['body']
    spec = (MANAGEMENT / 'issues' / (key + '.md')).read_text()
    lines = [s for s in spec.splitlines() if s.startswith('- [ ] ') and not s.startswith('- [ ] [ENT-')]
    assert all(s in g['body'].splitlines() for s in lines), key
    gh_records.append({'id': key, 'number': g['number'], 'url': g['url'], 'bytes': len(raw),
                       'sha256': sha(raw), 'matchedCheckboxes': len(lines)})
assert len({g['id'] for g in gh_records}) == 22

batches = projection['batches']; ordered = [k for b in batches for k in b['issueIds']]
assert len(batches) == 70 and len(ordered) == len(set(ordered)) == 202
assert set(ordered) == {k for k, i in items.items() if not i['children']}
position = {k: n for n, k in enumerate(ordered)}
for k in ordered:
    assert all(position[d] < position[k] for dep in items[k]['dependsOn'] for d in descendants(dep)), k
budget = projection['budget']
assert budget['nominalSteps'] == 152 and budget['nominalSteps'] + budget['repairSteps'] + budget['handoffReserve'] == 236

retained = []
for p in sorted((ROOT / 'work/enterprise/fresh-entry-implementation').glob('*.tap')):
    text = p.read_bytes().decode('utf-8')
    retained.append({**record(p), 'status': 'HISTORICAL_NOT_CURRENT_ACCEPTANCE',
                     'summary': {k: [int(n) for n in re.findall(r'^# ' + k + r' (\d+)$', text, re.M)]
                                 for k in ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo']}})

result = {'status': 'DESIGN_SCOPE_AUDIT_ONLY_NOT_APPROVAL', 'snapshotFiles': len(manifest['files']),
          'issues': 231, 'leaves': 202, 'parents': 29, 'businessUseCases': 133, 'catalogACs': 773,
          'batches': 70, 'budget': budget, 'sharedChanges': changes,
          'addedIds': [k for k in items if k not in before], 'sources': [record(SOURCE / 'manifest.json'),
          record(MANAGEMENT / 'backlog.json'), record(ROOT / 'work/enterprise/backlog.json'),
          record(ROOT / 'work/enterprise/plan.json'), record(DESIGN / 'historical/manifest.json'),
          record(ROOT / 'work/enterprise/github-open-20261113.json')],
          'bodyReadMethod': 'complete raw-byte read, UTF-8 decode, every catalog AC checked against original body; no abridged source replacement',
          'bodyRecords': body_records, 'githubBodyRecords': gh_records, 'retainedAttempts': retained,
          'enterpriseInitialization': False, 'approvalImported': False}
print(json.dumps(result, ensure_ascii=False, indent=2))
