# v8 fresh entry — proposed current engineering boundary

Status: READY_FOR_INDEPENDENT_DESIGN_REVIEW, NOT APPROVED. This proposal belongs
to the actual `fresh-enterprise-entry-repair` execution observed in
`runtime-observation.json` (state `9025ecf1-3e38-47f6-8411-c0ef41553aae`, run
`20261115025316-5b9611ac`). Those IDs are evidence, not constants to install in
future validators. v7 is an inherited unreviewed implementation, not permission.
This step changes design/evidence only. It neither enables the initializer nor
modifies the running sealed package, central records, original contracts or Issues.

## Decision, sequence and acceptance

Complete one vertical entry/runtime/retention milestone. Preserve the existing
PostgreSQL, governed Action, authorization, Outbox and Audit implementation and
its original regressions. Keep one product deployment and the existing TAKT
central runner; an owner storage adapter is a local boundary, not a new scheduler.

1. This run's separate `review-entry-scope` decides these exact contracts.
2. `implement-entry` first implements the whole-run write quotas and one-producing
   gate protocol in CAPACITY.md, then completes launch/runtime/storage integration.
   Run serial regression; freeze the exact target and issue a new v8 host request.
3. Qualify the target with real filesystem/process/provider/compiler/browser
   tests and a complete **engineering** B00 calibration. Preserve every failure.
4. This run's separate `review-entry` judges the exact candidate and qualification.
   Bind its two engine response phases, distinct session and canonical report.
   The export consumer checks successful terminal transition after it exists.
5. Export and independently read back the terminal package while the mount is
   live. Establish complete producer quiescence, settle exports, detach. Execute
   only the separately reviewed finite archival manifest and physical admission.
6. Use the official prepared-project / atomic central admission path for a
   genuinely new regular `enterprise-lifecycle`. That run performs its own
   architecture and independent architecture review. Only its actual approved
   `build-foundation` initializes B00. B00 suites and separate batch review then
   precede B01, B02, B03, B04, B05/B05A/B05B, B06 and all remaining dependencies.

**Engineering acceptance does not require formal B00 acceptance.** It does require
the working initializer/launch/retention controls, actual prospective engine
phase provenance, full isolated calibration, and truthful deployment guards.
Formal enterprise initialization is forbidden in this engineering run. An
engineering review or fixture report cannot substitute for regular architecture
or batch approval. Missing physical archival eligibility is an explicit deployment
guard; missing quota implementation or failed current calibration is an engineering
blocker. This distinction prevents the circular B00-before-engineering requirement.

## Exact mandatory scope

The executed `../prospective/audit.py` read all 246 snapshot files, complete bodies
of 231 current and 190 historical specifications, and all 22 captured GitHub bodies.
It verified hashes, original AC text, original suite projection, parent/child
relations, expanded dependencies and batch order. See `source-proof-audit.json`.
This is a mechanical specification audit, not business acceptance. Shared item
changes are ENT-000's child list only; 189 other shared bodies are identical.

Keep revision 7, 231 Issues, 202 leaves, 29 parents, 133 use cases, 773 catalog ACs,
all non-AC prose/common completion conditions, API/browser requirements, scenarios
and GitHub mappings. The 22 GitHub Issues are included in the 231. All 41 additions,
including ENT-2600–2618, remain in `../scope-and-batches.json`; no 212-item scope.
Do not recreate `../historical/`: its manifest already preserves the old 190 plan,
catalog and contract bytes. Historical status, IDs, unavailable old B04 authority,
null GitHub destination and earlier reviews never become current approval.

Preserve 70 dependency-ordered batches and 152 nominal +80 repair +4 handoff =236
charged occurrences. Bootstrap, review, failures, condition evaluation and release
consume this budget; manual gate calls cannot create free occurrences. If the
remaining full review/implementation path no longer fits, require reviewed,
authenticated continuation before exhaustion. Never silently restart at 60.

B06/ENT-201 retains real API AC-01..04 and browser procurement/approval/order/
receipt/recovery with current hashes and actual independent review. Historical
synthetic smoke is not AC-04. ENT-2600/2618 retain all 13 scenarios, delegated
authority, human escalation, two completed tasks' non-reexecution, independent
reference effects and staged rollout. B60 depends on B59, not B58; B61's untrained
permitted-model route differs from trained-artifact requirements. An inactive
condition remains visible with reason and reevaluation trigger. No invented
training/deployment, paid resources or real business effects.

`operation-readiness.mjs` currently guards missing suites and conditional/release
routes. Preserve those guards until actual implementation and independent review.
Guarded downstream obligations do not block this scoped engineering milestone;
they do block their own selection/acceptance/finalization and GitHub closure.

## Public records and Port/Adapter ownership

| Record / port | Meaning and authority | Version/transaction/failure contract |
|---|---|---|
| RequirementRevision | Exact original meaning, not implementation status | Immutable revision/body hash; retain 773 AC and full prose; change requires reviewed projection |
| EngineOccurrence / AuthorityReadPort | Engine-owned actual execution | state/task/generation/execution/run/stack/step/iteration + both response hashes and sessions; model supplied context is never authority |
| LaunchIntent / AdmissionPort | One new central execution | schema 3 intent, server API schema 1, exact nonce/payload hash; journal before registration/task/spawn; unknown outcome remains fenced |
| InitializationCommit / ProductWritePort | Empty B00 origin, not accepted batch | immutable authority/selection/progress/index, fsync then commit then projections; identical interrupted operation only |
| OccurrenceLease / QuotaPort | Authority to spend finite storage/calls | new versioned enforcement profile, durable owner-side claims and at-write/hard controls; no caller usage estimate |
| GateResult / EvidenceReadPort | One original attempt, successful or failed | new versioned result reference; exact source/plan/suites/runtime/selection/branch and occurrence; repeat reads never rerun |
| Review / ReviewReadPort | Exact independent judgment | actual readonly Astra/high session, both phases, canonical report, successful transition; current and historical schemas dispatched separately |
| Relocation / RetentionPort | Same bytes at a verified address | raw length/hash, ordered chunks/codecs/stored hashes, complete consumers and quiescence; no approval through relocation |

Business Actions continue to check object/definition revisions, actor/delegator,
purpose, policy and reservation; commit domain state, audit and outbox together.
Bind idempotency keys to payload digests. Unknown external delivery reconciles by
stable logical ID; cancellation and compensation remain distinct. This repair
does not add direct business SQL or a parallel approval store. Replacement adapters
must pass identical contract tests and readonly shadow comparison of raw bytes and
decisions. Shadow execution must never launch, approve or resend effects.

## Retained entry and launch invariants

`fresh-entry.mjs`, `fresh-authority.mjs`, `initialization-store.mjs` and product
transactions already express the intended entry boundary. Preserve actual fresh
registration, one running task/run, live worker identity, matching imported and
executing runtime, current regular architecture, editable enterprise-builder and
Astra/high. Reject old progress/index/approval/history, foreign locks, aliasing,
stale hashes and ambiguous authority before writes. No root/session override.
Commit empty issues/approvals and exact durable selection together. Test every
publication cut; never overwrite an advanced B01 projection on retry. Recovery
requires exact owned intent plus positive owner/group quiescence, not timeout/PID.

The public `launchBootstrap` now calls `/api/fresh-project-launches`. Its server
adapter journals intent, registration/task identity and spawn intent under the
registry lock; ordinary registration and task writes have exclusion hooks.
The older private `publishFreshLaunch` GET/ordinary-POST path still exists for
historical tests. It must remain unreachable from current launch. A GET snapshot
is observation only. Preserve origin/token checks and verify anchored prepared
source, target runtime and live capacity before effects. Verify no recovery-mutating
open occurs on a refused old project. Lock order remains registry admission,
project repository, execution claim; capacity reservation follows a documented
non-inverting owner transaction (no callbacks acquiring registry while holding it).

Same nonce and exact bytes observes/resumes one operation; changed bytes or another
nonce for the location refuses. A durable spawn intent without result remains
`SPAWN_OUTCOME_UNKNOWN_RECONCILE`, never a second spawn. Reconcile actual task,
execution identity and journal; a failed task remains failure. Exercise crash cuts,
competing ordinary writers and two clients through actual HTTP. Existing tests'
test-only authority adapter is **not** proof of production admission authority.
QUALIFICATION.md states the non-circular positive production proof sequence.

## Runtime, source and independent review

Retain schema 4's separate `reviewExecution` and `targetExecution`. The former
is this actual sealed engine and SDK, authenticating the current reviewer. The
latter is the complete new distribution, immutable upstream, patch recipe,
provider SDK, configured commands and actual target qualification. Do not equate
their hashes after a runtime repair. Keep schema 2/3 historical validation strict.
Do not retrofit this live runtime or derive phase records from mutable sessionStore.
First-session NOT_REVIEWED bootstrap must still be followed by real completed
phases; `step_complete` alone precedes the command gate and is not terminal success.

Use owned HOME/.takt for real registry resolution. Providers and gates receive
HOME but no central-owner token/namespace. Bind Node 22.23.3, actual TAKT 0.71.0
compiler, selected SDK/Codex executable, Python and loaded library closure,
configured shell/mise/Postgres/browser and required libraries/host primitives.
Bind the **executed** closure, not unrelated host programs or the whole OS.
Unknown required executables/loader injections fail closed. Test the actual host
policy; document process-group escape limitations rather than claiming cgroups
on this macOS host. Hard filesystem quotas must hold even for setsid descendants.

Keep Astra/high, private service_tier=ultrafast and fast_mode. Current step_start
proves Astra/high/fastMode; the initial runtime observation has no completed
phase pair or stored session yet. r5 actual settings show Ultrafast historically.
Do not infer this run's server selection or latency. Collect the allowlisted
current session settings when available; never export raw sessions or credentials.

## Implementation sequence and review decisions

| ID | Required implementation boundary | Completion evidence |
|---|---|---|
| V8-01 | Whole-run engine/provider/artifact/metadata write quotas and immutable claims | real quota violations including descendants, small files, incompressible and retry/kill; truthful forecast |
| V8-02 | One-producing-gate result protocol and prefix reuse | manual/post-report race, identical no-write replay, stale source/result rejection, failure preservation |
| V8-03 | Lossless bounded B00 calibration and whole-run fit | full exact B00 suite set, cumulative bytes/peaks/links, 128 MiB reserve, portable readback |
| V8-04 | Production atomic admission + source/runtime/review integration | actual HTTP exclusion/recovery, target worker/phase proof, production authority negatives and later positive deployment check |
| V8-05 | Terminal export, capacity head, reference-safe archival and regular bootstrap | tests of crash/rollback/readback/lookup, exact operator runbook and explicit unresolved physical guards |
| V8-06 | Frozen qualification + distinct current implementation review | new v8 request/READY, exact commands/sources/outcomes, canonical completed current review |

Scope includes the named modules and their actual caller/test/runtime recipe
closure, source inventory, next regular workflow and versioned contracts. After
this design is approved, add these v8 contracts to currentContractPaths and the
next workflow; update current dispatch/status diagnostics. Do not edit frozen
live workflow or historical records. Reviewer must decide evidence order,
quota feasibility/enforcement, receipt reuse, capacity reconciliation, two-runtime
review, supplemental coverage and guarded downstream/deployment boundaries.
