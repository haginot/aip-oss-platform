# Proposed contract delta and implementation handoff

These are proposed observable contracts for this run's independent design review.
They do not themselves install new acceptance predicates or confer approval.
Implement only after `review-entry-scope` approves the exact design inputs.

## Version and authority boundaries

Use explicit schema dispatch; retain the current schema-2 launch validator for
historical regression, without accepting it as the new milestone permission.
The new `fresh-launch-attestation` has schemaVersion 3, purpose
`FRESH_ENTRY_IMPLEMENTATION_REVIEW`, scope `ENTRY_RUNTIME_RETENTION_MILESTONE`.
It keeps exact stateId, project, runSlug, workflowRef, bundleDigest, stack, step,
iteration, sessionKey, providerSessionId, source/runtime/upstream/recipe digests,
verdict and unresolvedFindings. Add executionId, qualificationManifestSha256,
executableManifestSha256 and capacityPolicySha256. Both actual phase responses
must contain the same canonical attestation. A finding that blocks entry,
runtime, retention or evidence authentication prevents APPROVE. Explicitly
guarded downstream business implementation is listed separately, never counted
as completed or silently removed from scope.

The post-terminal `FRESH_ENGINEERING_AUTHORITY_EXPORT` schemaVersion 1 references
that attestation and stores exact raw files for registration, task/run, worker,
frozen workflow, step events, both phase records and responses, report and
terminal gate/transition evidence. Each entry has original logical identity,
raw length/hash, storage object/hash and codec. Validate state/run/execution,
session, chronological supersession and successful applicable transition against
those bytes. The independent readback record binds the export manifest digest
and the observed original central occurrence; it cannot be self-issued by an
arbitrary caller to the launch command. Readback origin and operator-controlled
anchor must have an explicit trusted path, ownership and write-denial policy.
No trust is derived merely from a SHA256 or an `approved` property.

This is an acyclic sequence: freeze source manifest → reviewer responses →
engine phase records and canonical report → terminal transition → export →
independent readback. Source inventory does not hash its own manifest or future
authority files. The final export includes their exact bytes. A reviewer cannot
assert its own not-yet-produced successful terminal gate; the subsequent launch
consumer checks that gate. Before terminal export, tests may validate the current
completed design-review occurrence or isolated actual engine occurrences; they
must not manufacture the future implementation-review occurrence.

`FRESH_NATIVE_QUALIFICATION` schemaVersion 1 contains the final source-manifest
digest, required-executable/runtime/upstream/SDK identities, and one record per
required case: stable case ID, original test path/body hash, exact command and
dependencies, original TAP/result digest, observed outcome and optional exact
supplemental proof digest. Each supplemental record names the original refused
case, relocated harness/body/import mapping, unchanged relevant input manifest,
actual process/filesystem evidence and PASS result. Preserve SKIP/FAIL/PASS as
separate observations. The coverage result is derived by the reader, never
accepted from a caller's boolean. Only the three mappings in QUALIFICATION.md
are eligible for this version. Unknown skips fail closed. A new mapping requires
new independent review. Strict historical parsers remain strict.

The regular project's architecture approval remains a different purpose and
its own schema. The engineering export is a launch prerequisite, not a regular
architecture or batch approval. Initialization rejects engineering workflow
identity even if presented with the new engineering attestation.

## Required source changes and meaningful verification

| Contract | Implementation surface | Required positive and adversarial checks |
|---|---|---|
| Exact current 231-scope, mandatory guarded future work | fresh-plan, fresh-selection, fresh-execution, fresh-closure, next regular workflow | Exact original body/AC/dependency projection; no 212 inventory; 22 overlapping GitHub issues; B60 without B58; untrained/trained B61; a missing implementation returns BLOCKED_NOT_IMPLEMENTED before selection writes; old all-scope ready remains false until complete |
| Fresh project admission and atomic B00 | fresh-entry, fresh-authority, initialization-store, product-transaction/lock | Actual empty registered fixture succeeds once; old progress/index/preparation/history/symlink/hardlink refused unchanged; missing/wrong/stale architecture/runtime/session/phase/worker refuses; concurrent initializers; crash before/after each publication boundary; reused PID/stale lock; recovery cannot reset advanced B01 |
| Authentic current acceptance | context, approval, evidence, fresh-review/closure | Separate actual reviewer session; changed source invalidates; bootstrap never approval; B00 → separate current review → B01; missing either compound block fails; no inherited status, synthetic session or unknown authority accepted |
| Portable bootstrap and review chain | fresh-bootstrap, release-source, evidence-read-port, prepared-*, launch-reconcile | Public prepare → installed 0.71.0 compiler → official HTTP new task → same registry; source mount unavailable; exact relocated source/runtime; forged readback/phase/execution/gate rejects; duplicate/lost HTTP response reconciles without second task; old pending task not used |
| Exact runtime and command closure | describe-runtime, execution-runtime, fresh-runtime, bootstrap-executables, product-lock, suite-process | Actual patched module matches worker; separately pinned unmodified upstream; tamper either fails; dynamic/configured dependency and executable swaps fail; owned HOME reaches provider/gates; owner keys absent; actual source/authority writes EPERM; unrelated host executable has no authority effect |
| Bounded retention and cleanup | retention, new ledger/export/archival adapters, native helper ownership | Stages and suballocations; concurrent reservation and lost ACK; 20 GiB ceiling; 128 MiB free reserve before next clone; actual original >16 MiB ENOSPC/recovery and callback cleanup; lossless raw readback; corruption/missing proof fails; no deletion without owned identity/quiescence; whole-run forecast includes retries/reviews/failure records |
| Frozen qualification and honest reporting | new host-qualification harness, source classification, launch attestation validator | Original and supplemental cases separately retained; exact three mappings; changed relevant input causes rerun; non-native changes cannot inherit whole-release success; unknown authored file invalidates; generated proof does not recursively reenter authored snapshots |

Do not delete or rewrite a failed historical test result to make these checks
pass. Runtime-copy tests run sequentially, including nested copies, and only
owned completed disposable fixtures are eligible for cleanup. Design-model
checks are not substitutes for these product and real-engine tests.

## Reproducible sequence for the next steps

Read this directory and its manifest, then the exact referenced current source.
The design reviewer should explicitly decide all five matters listed at the
end of ARCHITECTURE.md. A rejection returns to design; no inferred approval.

After approval, implementation first repairs PE-01–10 while retaining the old
validators. Wire these contracts into the next regular lifecycle and preparation
recipe, not the active frozen engineering workflow. Produce a runnable operator
runbook with fully resolved paths and argv for the final frozen candidate;
placeholder paths, non-existent harnesses or status-only JSON are not a launch
procedure. `inspect` must list remaining exact guards without altering state.

Run the lightweight scope/compiler checks, then meaningful product regressions,
then serial native/provider checks and the exact external host complements.
Keep stdout/stderr, exit and complete source/dependency manifests; no recursively
embedded previous proof. The implementation report must list original failures,
new results and untested conditions separately. Its independent reviewer checks
the actual code, execution and source bindings and emits the new attestation
only if the launch-blocking milestone is sound.

Only after a successful terminal engineering review and independently read-back
export may the operator detach the engineering domain, perform the approved
quiescent archival operation, admit the regular domain, prepare/register/launch
the separate enterprise-lifecycle. The regular run supplies its own architecture
and review before build-foundation can initialize. Live writer quiescence,
physical capacity, current executable identities and final export readback are
deployment guards that cannot be pre-asserted in this design.

Later actual B00/B01/B02/B03/B04 and B06 API/browser results, independent batch
reviews, conditional hardware/rights/training, all 231 implementations and exact
GitHub synchronization remain mandatory and outstanding. Engineering approval
does not grant those acceptances or permit paid resources/business-data use.
