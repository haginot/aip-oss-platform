# v5 implementation contract and review checklist

This is the next-step work order after this run's independent design approval.
Every item is required before claiming engineering launch readiness. It is not
permission to initialize this repair project's enterprise state.

| ID | Observed candidate path / gap | Required observable result |
|---|---|---|
| V5-01 | `tests/native-controls/helpers.mjs` caches a default runtime and `fresh-runtime.test.mjs` retains fresh-takt-r3 with no finally cleanup | One serialized owned clone lease, 128 MiB plus forecast admission, child/group identity tracking, compact result preservation, cleanup only after quiescence; failure retains diagnostic/fence and refuses more copies |
| V5-02 | `fresh-runtime.mjs` adds HOME and runtime record, but only mock-worker success is retained | Actual candidate 0.71.0 worker, real model and gate use same HOME/.takt; zero leaked central-owner env; real reviewer source/authority write refusal; fresh smoke path |
| V5-03 | `describe-runtime.mjs` traverses declared dependencies; `context.mjs` uses selected runtime files; actual phase session is resolved from mutable store | Full executing Node/package/resolved executable dependency binding, independent full immutable upstream, engine response/session provenance including MCP/reset; independent tampering tests |
| V5-04 | `fresh-bootstrap.mjs` ties final review to a future prepared manifest; prepared copy leaves historical scope-revision/current entry docs; required envelope/provider/capacity descriptors have no complete preparation route | Reviewed portable release-source manifest/schema2 launch review, deterministic prepare and complete-set validation, revision-7 current metadata/docs, no hash self-reference, exact destination/runtime proof and reproducible commands |
| V5-05 | `verify.mjs dispatch` has explicit initializer but ordinary batch first calls currentContext then requires progress; no INITIALIZE_FRESH_PENDING dispatcher | Genuine first role bootstrap, ordinary post-report init gate, no Phase-2-only acceptance, real worker B00 → separate current review → B01 |
| V5-06 | `fresh-entry.mjs empty` refuses precommit crash leftovers; postcommit recovery does not repeat full preflight under lock; `readCommit` loops arbitrary components | Exact durable intent/recovery state machine, exact role cardinality and bytes, repeated source/authority/absence checks, no-write foreign-history refusal, parallel and every-boundary crash tests |
| V5-07 | `product-lock.py` lacks nonce/boot binding; `productTransaction` does not fence parent on helper death; verify progress uses save/truncate and legacy closure uses acquire | One authenticated product writer protocol with stable inode/kernel lock, owner liveness at publication, atomic commit/projections for every fresh mutation and identity-safe recovery |
| V5-08 | `selection.mjs` delegates every fresh validation with regenerate:true; `verify` still uses earliest index/prefix and explicitly blocks branches/release | Separate current/resume/advance predicates; envelope/current-rights checks before execution, fixed closure at entry, no bypass in validate-only or next selection |
| V5-09 | `closure.mjs` uses schema1 prefix and last member; `approval.mjs` expects batch block in every later review; no compound/decision importer | Full v2 shared resolver and typed scope supersession; active ID explicit; exact compound two-phase review and atomic approvals+decision refresh; accepted siblings never omitted |
| V5-10 | `finalization.mjs` only accepts PENDING_DESTINATION; fresh release is guarded off | Versioned current GitHub synchronization, all 231 per-issue decisions, existing pure-final and failed-tail guarantees; no conditional branch or B00 skip |
| V5-11 | `retention.mjs` arithmetic accepts supplied measurements; blob store/read port not used by baseline/receipt consumers; baseline recursively copies evidence | Authenticated live ledger and per-step forecast, exact content store/readback integrated into actual readers/execution, independently verified relocation map and bounded exports; no count-only success |
| V5-12 | Retained regressions include 513 failures and later 16 failures; partial TAP files lack summaries | New complete current regression outputs after fixes, old failures intact; no claimed zero-skip native proof from mocks or unavailable environment |

## Reviewable artifact schemas

Use exact version and purpose checks, canonical field definitions and raw byte
hashes. Unknown/missing fields affecting authority refuse; hashes alone do not
authenticate a caller-supplied statement. Every proof resolves to real central
occurrences or independently approved operator evidence.

`release-source-manifest` v1: purpose FRESH_ENTRY_RELEASE_SOURCE, complete logical
authored file inventory, 231-plan/catalog/coverage digests, source-snapshot manifest,
GitHub capture, v5 and retained contract digests, next workflow/runtime-config,
preparation recipe, execution envelope schema/policy, capacity policy/calibration
references, full candidate runtime+Node+dependency digest, full immutable upstream,
test receipt/output references, protected hashes. Do not hash itself or a future
review report. It contains no formal product approval.

`fresh-launch-attestation` v2: purpose FRESH_ENTRY_IMPLEMENTATION_REVIEW,
APPROVE|REQUEST_CHANGES, actual repair project/state/location/run/workflowRef/bundle,
review-entry step/iteration/full stack, reviewer session key and actual provider
session, releaseSourceManifestSha256, runtimeManifestSha256,
upstreamManifestSha256, preparationRecipeSha256, nativeProof references with
measured failed/skipped counts and required cases, unresolvedFindings. APPROVE
requires none. Match exact object in both phases and the canonical raw report;
recheck completion and later supersession. Raw report hash is computed externally.
This block must be requested in the implementer's handoff to the existing frozen
review-entry step; no live workflow rewrite is needed or permitted.

`prepared-manifest` v2: purpose FRESH_PREPARED_NOT_REGISTERED, source-manifest and
its real review reference/hash, preparation recipe hash, runtime identity,
destination canonical path/dev/inode and domain reservation, deterministic complete
installed file inventory, required provider/envelope/capacity schemas and exact
allowed deployment-field deltas. Hash itself only from the external launch record.
Unknown files invalidate it; allow only explicitly separate generated launch and
central records. Creation is staged with durable commit/recovery, not partial copy
followed by arbitrary retry against an existing destination.

`launch-descriptor` v2: purpose FRESH_REGULAR_ENTERPRISE_LAUNCH, source-manifest,
prepared-manifest, exact real engineering review reference/hash, current native
proof, measured domain/retention admission and private-provider allowlist digest.
The private operator config must already match. No caller-provided context/session
override becomes authority. Token is obtained from official UI and never stored.
Interrupted POST means RECONCILIATION_REQUIRED, never reinitialize or duplicate task.

Regular `enterprise-architecture-attestation` v1 retains all v3 required fields
including source/plan/coverage/contract/bundle, full runtime/upstream, provider,
capacity and execution-envelope hashes. `contractDigest` now binds the exact v5
manifest plus retained normative contracts, not a hard-coded four-file list that
omits v5. The real regular review is distinct from engineering launch permission.

## Test execution boundaries

First repair ownership/cleanup without starting runtime-copy regression in parallel.
Before each serial test group independently measure at least 128 MiB + its peak
new allocation and reserve result/failure space. Use:

```sh
node --test --test-concurrency=1 tests/enterprise/fresh-entry.test.mjs
node --test --test-concurrency=1 tests/native-controls/fresh-runtime.test.mjs
node --test --test-concurrency=1 tests/native-controls/*.test.mjs
```

These are sequential groups, never simultaneous commands. Native wildcard reruns
fresh-runtime too; omit that earlier isolated command after it passes unless a
new relevant change warrants it. Apply concurrency=1 to nested runtime fixtures
and repository-wide regression orchestration too; package.json currently defaults
to 2 and is not a sufficient safe invocation. Current environment limits may need
operator native proof; preserve the actual skipped/failed result rather than remove
its assertion. Do not fill the live domain to fabricate an ENOSPC proof.

For each required FRESH/BOOTSTRAP/FRONTIER/RESUME/RUNTIME/INPUT/CAPACITY/ARCHIVE/
REGRESSION group in the retained architecture, distinguish isolated model checks,
real worker with mock provider, real provider control smoke and formal enterprise
acceptance. Only the separate regular run can supply the last category. Test
fixtures cannot create approvals in the actual engineering or old enterprise state.

## Reviewer navigation and current limitations

Read `ARCHITECTURE.md`, this file, new `source-audit.json`, `observations.json`, the
v5 workflow draft, then the retained four contracts and exact source references.
`review-manifest.json` binds the artifacts, full source inventory and historical
hashes; it is not an approval. Bind it and the actual completed design report in
this run's independent review. Later source edits require a new implementation
manifest and review; do not make the design manifest a permanent source digest.

The old active measurement is 20,537,905,152 bytes; adding the provisioned current
805,306,368-byte capacity leaves 131,624,960 bytes under 20 GiB for all other active
reservations/exports. Thus a fresh 128 MiB export reservation does not yet fit,
even before any unmeasured other active artifacts. This is an inventory of the
named paths, not proof that every external candidate/export has been accounted
for. Reconcile the complete operator ledger before export/regular launch.
The current measured engineering free space was 588,271,616 bytes at observation;
remeasure before work. No archival eligibility/quiescence or new cold readback
was established in design; archived historical readback metadata is historical.

The source itself contains the entry skeleton and unit checks, but not all paths
above. The architecture step must not report it implemented or accepted. The next
step is this run's actual independent review, then implementation and independent
implementation review under the unchanged four-step workflow.
