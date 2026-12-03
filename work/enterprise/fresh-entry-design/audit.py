"""Design artifacts only. Never initializes progress, approves evidence, or runs TAKT.

Run with --write to reproduce this proposal, or without arguments to check it.
All generated paths are confined to this directory; authoritative inputs are read-only.
"""
import hashlib
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[3]
OUT = Path(__file__).resolve().parent
SOURCE = ROOT / "work/enterprise/management-input-20261113"
MANAGEMENT = SOURCE / "work/enterprise"

def digest(raw):
    return hashlib.sha256(raw).hexdigest()

def read(path):
    return json.loads(path.read_bytes())

def encoded(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()

def record(path):
    raw = path.read_bytes()
    return {"path": str(path.relative_to(ROOT)), "sha256": digest(raw), "bytes": len(raw)}

manifest = read(SOURCE / "manifest.json")
assert (manifest["revision"], manifest["issues"], manifest["businessUseCases"]) == (7, 231, 133)
assert set(manifest["files"]) == {str(p.relative_to(MANAGEMENT)) for p in MANAGEMENT.rglob("*") if p.is_file()}
for name, expected in manifest["files"].items():
    raw = (MANAGEMENT / name).read_bytes()
    assert len(raw) == expected["bytes"] and digest(raw) == expected["sha256"], name

old = read(ROOT / "work/enterprise/backlog.json")
old_plan = read(ROOT / "work/enterprise/plan.json")
new = read(MANAGEMENT / "backlog.json")
github = read(ROOT / "work/enterprise/github-open-20261113.json")
publication = read(MANAGEMENT / "github-publication.json")
before = {i["id"]: i for i in old["items"]}
items = {i["id"]: i for i in new["items"]}
assert len(before) == 190 and len(items) == len(new["items"]) == 231
assert all(i["status"] == "OPEN" for i in items.values())
assert sum(i["kind"] == "use-case" for i in items.values()) == 133
changes = []
for key, previous in before.items():
    changed = [k for k in sorted(set(previous) | set(items[key])) if previous.get(k) != items[key].get(k)]
    if changed:
        changes.append({"id": key, "fields": changed})
assert changes == [{"id": "ENT-000", "fields": ["children"]}]

def descendants(key, stack=()):
    assert key not in stack, (stack, key)
    children = items[key]["children"]
    return [key] if not children else [leaf for c in children for leaf in descendants(c, (*stack, key))]

for key, item in items.items():
    assert sorted(item["children"]) == sorted(k for k, i in items.items() if i["parent"] == key)
    assert all(d in items for d in item["dependsOn"])
    descendants(key)

specs = []
for key in items:
    current = MANAGEMENT / "issues" / (key + ".md")
    row = {"id": key, "current": record(current)}
    if key in before:
        prior = ROOT / "work/enterprise/issues" / (key + ".md")
        row.update(historical=record(prior), identical=prior.read_bytes() == current.read_bytes())
    specs.append(row)

gh_rows = []
assert len(github["issues"]) == 22
assert github["repository"] == publication["repository"] == "haginot/aip-oss-platform"
for issue in github["issues"]:
    key = issue["id"]
    assert key in items and issue["status"] == "OPEN"
    assert issue["number"] == publication["issues"][key]["number"]
    assert issue["url"] == publication["issues"][key]["url"]
    body = issue["body"]
    assert f"<!-- aip-enterprise:{key} -->" in body
    spec = (MANAGEMENT / "issues" / (key + ".md")).read_text()
    # Exact acceptance lines must survive publication, not merely similar prose.
    ac = [line for line in spec.splitlines() if line.startswith("- [ ] ") and not line.startswith("- [ ] [ENT-")]
    assert all(line in body.splitlines() for line in ac), key
    gh_rows.append({"id": key, "number": issue["number"], "url": issue["url"],
                    "bodySha256": digest(body.encode()), "bodyBytes": len(body.encode()),
                    "exactAcceptanceLinesMatched": len(ac),
                    "publicationBodyHashMatches": publication.get("selectedScope", {}).get("bodySha256", {}).get(key) == digest(body.encode()) if key in publication.get("selectedScope", {}).get("bodySha256", {}) else None})
assert len({x["id"] for x in gh_rows}) == 22

added = [i for i in new["items"] if i["id"] not in before]
added_leaves = [i for i in added if not i["children"]]
assert len(added) == 41 and len(added_leaves) == 38
extra = {item["id"]: {"id": f"B{24+n:02}", "issueIds": [item["id"]],
         "stage": "build-foundation", "reviewStage": "review-foundation", "maxLeafIssues": 1}
         for n, item in enumerate(added_leaves)}
batches = []
for batch in old_plan["batches"]:
    if batch["id"] in ("B22", "B23"):
        continue
    batches.append({k: batch[k] for k in ("id", "issueIds", "stage", "reviewStage", "maxLeafIssues")})
    if batch["id"] == "B21E":
        batches.append(extra["ENT-2801"])
pending = [i for i in added_leaves if i["id"] not in {"ENT-2801", "ENT-2618", "ENT-2808", "ENT-2809", "ENT-2810", "ENT-2811"}]
done = {key for b in batches for key in b["issueIds"]}
while pending:
    ready = next((i for i in pending if all(d in done for dep in i["dependsOn"] for d in descendants(dep))), None)
    assert ready is not None, "No dependency-ready addition"
    batches.append(extra[ready["id"]])
    done.add(ready["id"])
    pending.remove(ready)
batches.append({"id": "B21F", "issueIds": ["ENT-701"], "stage": "build-foundation", "reviewStage": "review-foundation", "maxLeafIssues": 1})
batches.append(extra["ENT-2618"])
for key in ("ENT-2808", "ENT-2809", "ENT-2810", "ENT-2811"):
    batches.append({**extra[key], "activation": "Exact issue phase and AC start conditions; unmet means OPEN, never accepted or omitted"})
batches.extend([
    {"id": "B22", "issueIds": ["ENT-702", "ENT-703", "ENT-704"], "stage": "harden-release", "reviewStage": "final-audit", "maxLeafIssues": 3},
    {"id": "B23", "issueIds": ["ENT-705"], "stage": "final-audit", "reviewStage": "final-audit", "maxLeafIssues": 1},
])
assignment = {key: b["id"] for b in batches for key in b["issueIds"]}
ordered = [key for b in batches for key in b["issueIds"]]
leaves = [k for k, i in items.items() if not i["children"]]
assert len(batches) == 70 and len(ordered) == len(set(ordered)) == len(leaves) == 202
assert set(ordered) == set(leaves)
position = {key: n for n, key in enumerate(ordered)}
expanded = {k: sorted({x for d in i["dependsOn"] for x in descendants(d)}) for k, i in items.items()}
for key in leaves:
    assert all(position[d] < position[key] for d in expanded[key]), (key, expanded[key])
for n, batch in enumerate(batches):
    deps = {assignment[d] for key in batch["issueIds"] for d in expanded[key]} - {batch["id"]}
    # Mandatory core remains a full prefix. Only the four source-defined optional
    # branches use an authenticated frontier; this is not a generic DAG bypass.
    batch["dependsOnBatches"] = [b["id"] for b in batches[:n] if b["id"] in deps]
    conditional = {"B58", "B59", "B60", "B61"}
    batch["selectionPolicy"] = "CONDITIONAL_FRONTIER_V2" if batch["id"] in conditional else "FULL_PREFIX_V2"
    batch["requiredCorePrefix"] = [b["id"] for b in batches[:n] if b["id"] not in conditional]
    batch["entryRequires"] = ("current full core prefix + exact branch dependencies + independent activation decision + revalidation of all previously accepted branches"
                              if batch["id"] in conditional else "all earlier batch approvals against current inputs")
    if batch["id"] in {"B22", "B23"}:
        batch["selectionPolicy"] = "ALL_ISSUE_RELEASE_V2"
    if batch["id"] == "B61":
        batch["conditionalDependencies"] = {"UNTRAINED_PERMITTED_MODEL": [], "ADDITIONALLY_TRAINED_ARTIFACT": ["B59", "B60"]}

old_issues = {i["id"]: i for i in old_plan["issues"]}
proposal_issues = []
for item in new["items"]:
    key = item["id"]
    proposal_issues.append({"id": key, "original": item, "sourceSpec": next(x["current"] for x in specs if x["id"] == key),
        "batchId": assignment.get(key), "expandedLeafDependencies": expanded[key],
        "acceptanceIds": [f"{key}/AC-{n+1:02}" for n in range(len(item["acceptance"]))],
        "historicalTestContract": {k: old_issues[key][k] for k in ("suites", "acceptanceTests")} if key in old_issues else None,
        "testContractStatus": "RETAIN_AND_REVALIDATE" if key in old_issues else "REQUIRES_ISSUE_SPECIFIC_IMPLEMENTATION_AND_ASSERTIONS",
        "proposedTests": [] if item["children"] or key in old_issues else [
            {"path": f"tests/enterprise/{key}{suffix}.test.mjs",
             "command": ["mise", "exec", "--", "node", "--test", "--test-reporter=tap", f"tests/enterprise/{key}{suffix}.test.mjs"],
             "requiredAssertions": [f"{key} AC-{n+1:02}" for n in range(len(item["acceptance"]))],
             "status": "PLANNED_NOT_EXECUTED"}
            for suffix in ([""] if key == "ENT-2801" else ["", ".browser"])],
        "github": next((g for g in gh_rows if g["id"] == key), None),
        "currentAcceptance": "NONE"})
plan = {"schemaVersion": "fresh-entry-design/3", "status": "PROPOSED_NOT_EXECUTABLE_NOT_APPROVED",
        "authority": "ENTERPRISE_MISSION_ORDER.md", "entryMode": "fresh-project",
        "scopeRevision": 7, "counts": {"issues": 231, "leaves": 202, "parents": 29, "businessUseCases": 133},
        "githubRepository": github["repository"], "batches": batches, "issues": proposal_issues,
        "conditionalSelection": {"contract": "SELECTION_V2.md", "branchIds": ["B58", "B59", "B60", "B61"],
            "decisionPurpose": "FRESH_BRANCH_ACTIVATION", "deferredIssueStatus": "OPEN",
            "decisionGrantsProductApproval": False, "unknownDecision": "REFUSE",
            "staleDecisionOnNewSelection": "REFUSE",
            "staleDecisionOnSameBatchResume": "ENTRY_PROOF_AND_CURRENT_EXECUTION_RIGHTS_ONLY",
            "allPriorAcceptedBranchesMustBeRevalidated": True, "releaseRequiresAllBranchesAccepted": True},
        "resumption": {"contract": "RESUME_V2.md", "newSelectionPredicate": "SELECT_CURRENT",
            "sameBatchPredicate": "RESUME_REGENERATE", "completionPredicate": "ACCEPT_AND_ADVANCE",
            "entryProofImmutable": True, "closureSetImmutable": True,
            "currentExecutionRightsRequired": True, "sourceEditsInvalidateAcceptance": True,
            "rejectionRequiredForOrdinarySourceEdit": False,
            "decisionRefreshAndClosureImport": "ATOMIC_AFTER_EXACT_INDEPENDENT_REVIEW",
            "ordinaryRefreshUsesExistingBuildReviewPair": True,
            "finalCompoundImportHandoffReserve": 1,
            "newSelectionBeforeReview": "REFUSE"},
        "budget": {"architectureAndReview": 2, "implementationBatches": 68, "implementationAndReviewSteps": 136,
                   "releaseAndFinal": 2, "baseProductSteps": 140,
                   "reviewSessionBootstrapOccurrences": 3, "initializationPendingOccurrence": 1,
                   "branchDecisionPairs": 4, "branchDecisionSteps": 8,
                   "nominalSteps": 152, "repairPairs": 40, "repairSteps": 80,
                   "handoffReserve": 4, "proposedMaxSteps": 236,
                   "onExhaustion": "durable incomplete checkpoint, reviewed authenticated continuation; never reset or skip review"}}

historical_paths = ["work/enterprise/plan.json", "work/enterprise/backlog.json", "work/enterprise/coverage.json",
                    "work/enterprise/scope-revision.json", "work/enterprise/DELIVERY.md", "work/enterprise/BATCH_REVIEW.md",
                    "work/enterprise/FINALIZATION.md", "scripts/enterprise/check-design.mjs"]
historical = {"status": "HISTORICAL_PROPOSED_CONTRACTS_NOT_CURRENT_AUTHORITY", "entries": [record(ROOT / p) for p in historical_paths]}
checks = {"status": "DESIGN_INPUTS_AND_TOPOLOGY_VERIFIED_NOT_PRODUCT_ACCEPTANCE", "manifest": record(SOURCE / "manifest.json"),
          "snapshotFiles": len(manifest["files"]), "managementCatalog": record(MANAGEMENT / "backlog.json"),
          "historicalCatalog": record(ROOT / "work/enterprise/backlog.json"), "historicalPlan": record(ROOT / "work/enterprise/plan.json"),
          "githubCapture": record(ROOT / "work/enterprise/github-open-20261113.json"), "sharedCatalogChanges": changes,
          "addedIds": [i["id"] for i in added], "specifications": specs, "githubBodies": gh_rows,
          "exactIssueBodiesRead": 421, "exactGithubBodiesRead": 22,
          "identicalSharedIssueBodies": sum(s.get("identical", False) for s in specs),
          "nominalSteps": 152, "proposedMaxSteps": 236,
          "productTestsExecuted": False, "enterpriseInitializationAuthorized": False}
generated = {"scope-and-batches.json": encoded(plan), "source-audit.json": encoded(checks), "historical/manifest.json": encoded(historical)}
for entry in historical["entries"]:
    generated["historical/" + entry["path"]] = (ROOT / entry["path"]).read_bytes()
if sys.argv[1:] == ["--write"]:
    for relative, raw in generated.items():
        destination = OUT / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        if relative.startswith("historical/") and destination.exists():
            assert destination.read_bytes() == raw, "historical archive is immutable"
        else:
            destination.write_bytes(raw)
else:
    assert not sys.argv[1:], "only --write or no arguments"
    for relative, raw in generated.items():
        assert (OUT / relative).read_bytes() == raw, relative
print(json.dumps({"status": checks["status"], "snapshotFiles": checks["snapshotFiles"], "issues": len(items),
                  "leaves": len(leaves), "batches": len(batches), "nominalSteps": 152, "maxStepsProposal": 236,
                  "githubBodies": len(gh_rows), "sharedBodyChanges": [s["id"] for s in specs if s.get("identical") is False]}))
