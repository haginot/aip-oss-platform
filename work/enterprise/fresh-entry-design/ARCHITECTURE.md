# Fresh enterprise entry — proposed contract v3

Status: **READY FOR INDEPENDENT ENGINEERING REVIEW; NOT APPROVED; NOT ENABLED**.
This is the design-entry-scope deliverable for `fresh-enterprise-entry-repair`.
It authorizes nothing by itself. The next separate-session review may authorize
implementation of this repair. Only the subsequent regular enterprise run's own
architecture review may authorize its build-foundation initializer.

Revision 3 adds the BF-03 same-batch regeneration correction to the BF-01
(first-session/bootstrap gating) and BF-02 (conditional dependency selection)
changes. `SESSION_BOOTSTRAP.md`, `SELECTION_V2.md` and `RESUME_V2.md` are normative
parts of this proposal. The prior rejection
remains a rejection; these changes require another independent engineering review.

## Authority and deliverables

`ENTERPRISE_MISSION_ORDER.md` is the current order. The exact revision-7 snapshot
at `../management-input-20261113/` is the requirements source, including expansion
documents, both requested scenarios, specification reviews and publication mapping.
`../github-open-20261113.json` supplies the exact 22 captured GitHub bodies.
There was no live GitHub query or issue mutation during this design step.

`source-audit.json` records raw-byte hashes, 246 verified snapshot files, all 421
historical/current issue bodies and 22 captured GitHub bodies. The management
catalog has 231 items: 202 leaves (133 use cases, 69 implementation items) and
29 parents. Compared with the historical 190-item catalog, only ENT-000.children
changes among shared catalog objects; ENT-000 is also the only changed shared
Markdown body. All 41 additions remain present. The GitHub 22 are ENT-2700–2709
and ENT-2800–2811, already included in 231, never another 22 leaves.

`scope-and-batches.json` is a **non-executable** design projection. It contains
each complete original catalog object, exact specification pointer/hash, original
AC identifiers, expanded dependencies, GitHub body hash, batch assignment, retained
historical test contracts and planned new test commands. It is deliberately not
installed at `work/enterprise/plan.json`. All current acceptances are NONE.
`audit.py` reproduces and checks the projection without writing enterprise state.
`enterprise-lifecycle.proposed.yaml` and `runtime.proposed.yaml` are reviewable
next-run drafts stored here, outside the active workflow directory. The installed
0.71.0 doctor accepted the proposed workflow path; no task executed that draft.
`check-design-contracts.mjs` checks conditional-selection and state-transition scenarios
and the actual installed compiler's bootstrap/pending rules and readonly profiles.
`revision-3-checks.json` records the current commands and preserved source/authority
checks; revision-2 observations remain historical. These are design checks,
not implementation acceptance or actual bootstrap execution.

`review-manifest.json` hashes the design artifacts only, excluding itself and
the engine-generated report. The independent reviewer must bind that manifest
hash together with the exact completed engine Phase 2/report hash. Do not embed
an anticipated report hash before TAKT generates the report, and never use the
first iteration's report hash for a later report. Prior reports/rejections remain
in the central history; this artifact manifest grants no approval by itself.

`historical/manifest.json` binds exact copies of the old plan, catalog, coverage,
scope revision, DELIVERY, BATCH_REVIEW, FINALIZATION and design validator. These
are historical proposed contracts, not authenticated past product acceptance.
Their bytes, original source snapshots, old validators and regression assertions
must remain available. Missing old B04 authority remains UNAUTHENTICATED_HISTORY;
neither searching for nonexistent backups nor repairing that history is a fresh
entry prerequisite. Do not edit the user original worktree.

## Observed implementation and required changes

| Existing boundary | Observed behavior | Scoped change after review |
|---|---|---|
| `scripts/enterprise/continuation.mjs` | Requires old progress, selection, actual old review and historical provenance; replaces old projection | Retain unchanged as historical continuation. Add a distinct fresh entry with no legacy fallback |
| `context.mjs` | Uses registered project/state, central running task, frozen bundle, phase log and session store | Extend with authenticated current architecture and actual executing runtime identity; never take a caller context/session |
| `selection.mjs` | Validates every earlier batch; B00 returns without checking selection | Preserve historical v1; fresh B00 validates initialization and selection; v2 retains full mandatory core prefix and authenticates the four conditional branches separately |
| `evidence.mjs` | Checks exact AC/parents/dependencies/spec hashes, TAP and complete inputs; runtime is a selected file list | Preserve these checks; fresh inputs add full independent runtime binding and a narrow cache policy |
| `approval.mjs`, `closure.mjs` | Separate actual reviewer, both phases, receipt/output hashes, current inputs and superseding reviews | Reuse full core plus previously accepted branch closure reapproval after source edits; no engineering or specification approval import |
| `verify.mjs` / `finalization.mjs` | Private authenticated writer, exact seal, pure final path; final requires PENDING_DESTINATION | Version current GitHub status contract; retain legacy status validation for historical records |
| `check-design.mjs` | Asserts null GitHub destination, old statuses/run identities and prior-runtime requirements | Split explicit historical and current schema routes, keeping historical assertions; current route validates live plan semantics |
| `runtime.mjs` | Hashes 16 selected TAKT files under node_modules | Add complete package/Node/dependency and actual worker binding, separate from immutable upstream |
| `run-bounded.mjs` / native test helpers | verifyCopy treats local node_modules/takt as original upstream | Resolve an independently pinned immutable upstream; verify executing candidate independently |
| `baseline.mjs` | Copies all non-enterprise evidence and later exports it; source snapshots repeated | Bound output and use shared immutable content storage; keep original ACs, failures and both protected originals |
| `.takt/tasks.yaml` | Contains pending platform-lifecycle store task | Do not run bare queue commands against this inherited task; register a new project and explicit enterprise workflow |

The installed 0.71.0 doctor accepts the existing enterprise YAML syntax. It does
not validate the new plan, prove runtime identity, or approve a workflow.
At the first design occurrence `currentContext(root)` refused with
`context provider session unavailable`; its optional-session call also refused
because persona_sessions.json was absent. The first independent reviewer likewise
recorded its own missing reviewer session. These are dated observations, not an
assertion that the store remains absent in all subsequent occurrences.
BATCH_REVIEW explicitly documents first-Phase-1 session absence. Do not fill the
store, use this tool conversation ID, or substitute an environment session string.

## Fresh initialization protocol

Public command, to implement: `verify.mjs batch --initialize-fresh-project`.
It is mutually exclusive with `--initialize-run`, batch selection, recovery and
approval imports. No root override, run/session/context argument, callback token,
environment authority, force/reset flag, or exported unauthenticated writer.
The checkout is resolved from the installed product entrypoint.

Authority is obtained through read-only TAKT APIs and immutable execution evidence:

1. The canonical project is genuinely new, officially registered with a new
   stateId/locationId and matching runs-root device/inode. No old project path,
   old stateId, alias/hardlinked authority store or imported state is admissible.
   The new project's central history contains only this explicit regular enterprise
   task/run and its design/review/repair occurrences. Engineering tasks and other
   tasks cannot share its fresh state. The actual task is running and its active
   execution, generation, worker identity and run mapping agree.
2. The frozen workflow is the reviewed next `enterprise-lifecycle`, not the repair
   workflow or platform-lifecycle. The latest matching occurrence is editable
   `build-foundation`, session key `enterprise-builder`, provider codex,
   model `gpt-6-astra`, reasoning high. Resolve the actual provider session from
   the genuine store. Missing/ambiguous session or runtime means no writes.
3. Require the latest completed `review-architecture` in this same regular run,
   distinct session from architect, builder and release roles, compiled readonly
   capability, no commit permission, Astra/high. Authenticate exactly one Phase 1,
   Phase 2 and subsequent successful step completion, full stack/workflow/iteration
   identity and canonical report bytes. The later builder occurrence must follow
   it. Any subsequent design change, newer rejected/incomplete review or unknown
   review scope invalidates permission. A report file alone proves nothing.
4. Recompute raw snapshot, source, current plan, coverage, contracts, workflow
   source and published bundle hashes; compare to the review. Bind Node, full
   executing TAKT package, immutable upstream, dependency manifest and effective
   provider configuration. Recheck mutable central records at publication boundaries.
5. Reject existing enterprise progress (including empty/corrupt/dangling symlink),
   run index, approval/review import, release, selection, continuation, preparation
   or fresh commit state. Only the exact interrupted fresh attempt described below
   is recoverable. Expected central architecture reports are not product approvals.
   Reject conflicting writers before mutation. A fresh source archive is allowed;
   an old enterprise evidence tree is not.
6. Verify current native-control approval for the exact runtime candidate, capacity
   reservation and launch manifest. A new runtime or source repair invalidates
   applicability of the old native review; rerun changed-path regressions and obtain
   independent approval. No current business acceptance follows from control approval.

Current architecture attestation schema (new fenced block
`enterprise-architecture-attestation`, purpose `FRESH_ENTERPRISE_ARCHITECTURE`):
schemaVersion, verdict, projectId, stateId, locationId, runSlug, workflowRef,
bundleDigest, step, iteration, sessionKey, actual providerSessionId,
sourceDigest, managementManifestSha256, githubCaptureSha256, planSha256,
coverageSha256, contractDigest, runtimeManifestSha256, upstreamManifestSha256,
providerConfigDigest, capacityPlanSha256, executionEnvelopeSha256, stepBudget,
unresolvedFindings. The execution envelope fixes the control boundary, original
obligations/topology and permitted implementation/test surfaces for ordinary
same-batch regeneration; it does not exclude their bytes from current inputs.
APPROVE requires an empty findings list. Both completed phases of the substantive
review contain the same object; raw report hash is computed by the reader, never
self-declared. The preceding non-authorizing bootstrap occurrence emits a distinct
SESSION_BOOTSTRAP_ONLY block and no attestation; it cannot satisfy either phase.
Engineering review uses a different purpose and cannot satisfy this schema.

**Transaction and crash behavior.** Use one product writer protocol shared by
fresh initialization, batch selection/import and release. The central worker's
native execution owner is a prerequisite, not a token to give the child. Read its
registered identity through the supported read-only route. The product lock uses
exclusive creation plus an OS-held lock on a stable parent inode. Bind its owner
nonce, process start identity, host/boot identity, project/state/run, attempt ID,
device/inode and expected authority/input hashes. PID absence alone is insufficient.
Foreign, unreadable, reused-PID and live-group locks are refused. Recovery of an
exact dead fresh attempt needs unchanged authority, positive process/group death,
parent lock and compare-and-swap of original lock bytes. No clock-based takeover.

After all preflight checks, stage under `evidence/enterprise/fresh-attempts/<id>/`:
exact authority manifest, B00 selection, empty run index and empty issue/approval
projection. Write exclusively, fsync each file and directories, then revalidate
all inputs, authority and absence predicates under the writer lock. Publish one
immutable commit manifest with a no-clobber link/rename; it is the sole commit
point for the set. The manifest binds every component by raw hash. All fresh
readers require this commit; independently visible component files grant no
authority. Materialize `work/enterprise/progress.json` and the conventional index
only as projections of that committed set, atomically and without replacing any
pre-existing foreign file. Projections are rejected unless they match the commit.

Commit projection fields: schemaVersion=2, entryMode=fresh-project, runBinding,
initializationCommit/hash, activeBatchId=B00, issues={}, approvals={},
entrySelection/hash, entryInputs, entryApprovals=hash(empty object).
Selection additionally binds entryMode, state/run/bundle/runtime/architecture
report and plan bytes, with predecessors=[]. No imported historical approval.

Before commit, crash leaves a recognizable incomplete attempt and no initialized
B00. After commit, a resumed authenticated builder may finish only missing exact
projections; changed projections refuse. Repeating a completed initialization is
read-only ALREADY_INITIALIZED and cannot reset progress. If B00 has since advanced,
the initializer refuses; normal execution resumes instead. Recovery appends a
separate recovered/aborted event and preserves partial/failed artifacts. Failed
publication or uncertain fsync retains its fence until inspection. Distinguish
preflight rejection (zero filesystem mutations) from an admitted attempt's durable
failure recording. Do not promise zero writes after transaction admission.

`SESSION_BOOTSTRAP.md` defines the exact non-authorizing reviewer self-transition,
then a separate substantive review with full real-session Phase 1/2 comparison.
It also defines the builder's INITIALIZE_FRESH_PENDING request and dedicated
gate-running rule, which returns to build-foundation without asserting success.
The private post-report dispatcher resolves the now-persisted actual session,
checks every condition above and runs initialization plus B00. The next builder
inspects that gate result before ordinary independent review. Repair and branch
proposal rules remain distinct. Prove the exact ordering, including command-gate
failure after step completion, with the compiler and an actual central worker.

## Product contracts and all-issue plan

Keep the Ontology, Object API, Action, authorization, Event/Evidence and publication
contracts. `src/enterprise/service.mjs` already owns authenticated transactions,
idempotency mismatch checks, journal intent/commit and outbox insertion;
`contracts.mjs` exposes enterprise contract 2.0.0 and versioned packages.
Extend these owners rather than giving packages SQL access or adding a second
approval system. Begin with existing application, PostgreSQL and workers; add
MLflow and a constrained Python evaluation worker only when its real adapter is
implemented. No extra scheduler or custom trainer is justified by this entry repair.

| Scope | Proposed semantic ownership and real acceptance |
|---|---|
| Existing 190 | Retain every original AC, parent, dependency and suite; fresh actual evidence, including Store AC-001–009 |
| ENT-2601–2604 | Versioned Goal/Meeting/Decision/Task/Outcome/Delegation links; one accountable task owner with generation/lease; completion requires accepted evidence. Task intake preserves source position/timezone and reported-done separately |
| ENT-2605–2608 | Bounded stakeholder exchanges, version-specific agreement, meeting decisions, resource reservations and persistent re-planning. No response/AI consensus is not authority. Ordinary delegated low-risk actions may run without a human click; reserved decisions retain human authorization |
| ENT-2609–2615 | Existing numerical planning contracts own denominator, period, currency, MRR versus one-time revenue and avoidable costs. Each specific workflow has its own API/browser oracle; no invented numeric values or common CRUD-only acceptance |
| ENT-2616–2618 | Typed existing Actions/connector ports, live UI, CP-01–13 integration. Preserve CP-04/08 reported-done and prove no resend; actual persistent API, independent HTTP effects, next-meeting outcome tracking |
| ENT-2701,2706,2705 | Original PF remains source of truth. Store tenant/PF/connection/document identity, content/ACL/identity observed generations, tombstones and lineage. Publish only coherent authorized generations; incomplete full scans do not prove deletion |
| ENT-2702–2704,2707–2709 | Read-only PF adapters, authorized search before retrieval and model input, explicit stale/revoked refusal, indexed derived data and operational UI. Test allowed A-only/A+B and denied documents; all-deny is not success. Record real official-API gates separately from synthetic acceptance |
| ENT-2801–2807 | Episode, append-only Outcome, isolated Scenario, fixed Dataset/EvalSuite/Recipe/Run/Artifact digests, MLflow logical-run reconciliation and existing publication owner. Search/cache/outbox/timer/job isolation applies throughout; model quality requires a real model. No mutable alias acceptance or self-adoption |
| ENT-2808–2811 | Conditional exploration, rights/lineage, real SFT/LoRA and serving/portability. Conditions remain exact; unavailable GPU/model/rights or no need leaves OPEN. DPO/GRPO and DSPy are not made compulsory dependencies of 2810; untrained 2811 does not require 2809/2810 |

Version incompatible public fields explicitly; do not reinterpret existing 2.0.0
records. Expected revision and current policy/delegation checks occur inside the
Action transaction. Outbox effects use a stable operation key and payload digest;
unknown response stays UNKNOWN pending independent reconciliation. Cancellation
and revocation prevent undispatched work; delivered effects require explicit
compensation, not pretending a rollback erased them. MLflow and PF writes are
separate transactions connected by durable logical IDs, reconciliation and orphan
quarantine. Expose unavailable/denied/conflict/stale/unknown distinctly without
leaking hidden-object existence. Adapter replacement needs conformance tests and
shadow comparisons under identical scope/data, including failures and denials;
shadow mode has no business write credentials.

For knowledge adapters, exact official API versions/scopes/licensing and numeric
freshness SLOs must be fixed at their implementation review; they are not verified
here. Source ACL, current purpose and model destination permission are intersections.
Do not claim instantaneous cross-system revocation or recoverability of sent inputs.

The proposal assigns every leaf exactly once. B00 → separate review → B01 → B02 →
B03 → B04 → B05 → B05A → B05B → B06 remains intact. B06 requires the actual
ENT-201 AC-01–04 API and browser suites under current inputs; isolated PoC is not
acceptance. B07–B21E retain original order and numerical/information tests.
B51 records ENT-2801 design integration against the regular run's already-reviewed
complete architecture before new feature batches; it is not permission to defer
integration of the 41 requirements until then.

New single-leaf batches B24–B61 follow expanded dependencies, not their lexical
IDs. Knowledge order is 2701 → 2706 → 2705 → 2702/3/4 → 2707 → 2708 → 2709.
Move ENT-701 to B21F after all 133 use cases, with separate batch review, then
ENT-2618/B41. This preserves the latter's explicit ENT-701 prerequisite without
creating a release cycle. B22 retains 702–704; B23 retains 705. Re-run ENT-701
at final sealing as part of the complete current evidence, including additions.

There are 70 batches: 68 build/review pairs plus release/final batches.
Base product execution is 2 architecture steps + 136 build/review steps + 2
release/final steps = 140. Add 3 first-reviewer bootstrap occurrences, 1 initial
builder pending occurrence and 4 branch-decision proposal/review pairs (8):
**152 nominal**. Proposed `max_steps: 236` = 152 + 40 repair/review pairs (80) +
4 checkpoint/handoff steps. Changes to branch facts, repeated bootstrap, failed
gates and renewed reviews consume repair budget; they are not uncounted extras.
Every actual occurrence counts, including failed and
repeated design steps. This is an explicit review proposal, not a silent change to
the frozen engineering workflow. At the remaining-budget threshold, preserve an
incomplete checkpoint and use a separately reviewed authenticated continuation;
do not spend the final step attempting an impossible batch or skip its review.
No guarantee that 40 repair pairs suffice. Continued work must retain current
approval rules; new-run approval cannot be copied from old runs.

Full-prefix rules for the mandatory core remain intentionally expensive. For the
four conditional branches, `SELECTION_V2.md` defines independently reviewed
activation, exact original/mode-dependent prerequisites and an authenticated
frontier that cannot omit mandatory core or any previously accepted branch.
Source edits rerun that complete required closure, then exact independent review. A single
closure review occurrence may inspect all members only with the existing exact
member/AC attestations. Changing inputs never turns older successful receipts into
current receipts. Conditional B58–61 stay OPEN until accepted and may block final all-issue
completion; initial 2801–2807 acceptance can be recorded without closing ENT-2800.

`RESUME_V2.md` separates SELECT_CURRENT from RESUME_REGENERATE and
ACCEPT_AND_ADVANCE. Same-batch generation authenticates the fixed entry at its
original inputs plus current execution rights; it does not require current
prerequisite approvals before creating the evidence to be reviewed. Source-only
staleness within the reviewed envelope grants no advancement. A complete current
closure and decision refresh require a cross-bound independent compound review
and atomic import before next selection. Changed conditions/control/topology,
unknown provenance and later rejection are not this ordinary path.

## Runtime, inputs and provider configuration

Two roots are independent trust objects:

* Original upstream: checkpoint `node_modules/takt`, version 0.71.0, immutable
  upstream manifest plus existing eight pinned upstream checks. Never patch it.
* Executing distribution: sealed candidate, complete file inventory (path/type,
  bytes/hash, symlink target rules), Node executable/version/hash and resolved
  dependency inventory. Compare patch outputs to the independently verified
  upstream and recipe; unchanged files must also agree, and unexpected files refuse.

`node_modules/takt` must resolve to the exact executing sealed distribution.
Do not derive execution identity solely from that link: bind real worker process
identity, entry/module URLs and full runtime manifest in engine-owned startup/run
evidence. Product readers compare this to imported module roots. Altering another
package file, worker entry, compiler, provider adapter or dependency invalidates it.
If adding this evidence requires a runtime patch, prepare a new candidate and
review it; never edit or relabel the current sealed live package.

The current link resolves to `/private/tmp/aip-fresh-mhefT6/v/sealed/takt`.
The independently checked original is
`/Users/haginota/Repositories/chatgpt-projects/aip-oss-platform-enterprise-checkpoint-20261112/node_modules/takt`.
Current verifyCopy fails because it verifies the former as the latter. Repair the
resolver and all fixture helpers, including prepare defaults, without bypassing
upstream checks. Tests must change each side independently and prove rejection.

Use the owned HOME/.takt as the actual registry; current HOME/.takt points to
`/private/tmp/aip-fresh-mhefT6/v/write/global`. Any TAKT_CONFIG_DIR used by the
central launcher must resolve to that same root. Gate/model subprocesses may omit
it and still find the correct registration via HOME. Filter **all** central owner,
generation, execution/task/state writer namespace variables from arbitrary children.
Read-only identity uses the supported registry route, not writer credentials.
Reviewers get read-only source/authority access and a separate bounded scratch
area; provider edit:false alone is not a filesystem write barrier. Test attempted
source, symlink and authority writes from actual provider/gate children.

Preserve Astra/high and `fast_mode: true`; request `service_tier="ultrafast"` in
the private effective provider config. Hash a canonical allowlisted config record
(provider/model/effort/tier request/routing/permissions), not credential bytes.
Bind actual session metadata separately. Requested tier, metadata-reported tier
and server-selected tier are separate fields; unreported selection is UNKNOWN.
Never infer it from latency or fast_mode. Credentials/session bodies stay in the
owned volume and are not exported. Fresh smoke writes a new unique evidence path,
never `evidence/model-smoke.json` or the protected adapter trace.

Fresh authored input manifest includes every unknown authored top-level path and
the exact management/plan/contract/workflow sources. Exclude only enumerated mutable
state and disposable caches after the selected runtime/dependencies are separately
hash-bound. The current recursive basename exclusions for runs/logs must not hide
an arbitrary authored `work/.../runs` directory. `.native-controls-runtime` alone
is not proof that content is harmless: reject executable resolution from caches,
or bind that content as runtime. Working copies materialized for tests must map to
the same input digest. No ignored file may silently alter acceptance code.

## Capacity and archival transition

Read-only du measured the same active historical total as the order:
20,537,905,152 bytes. It comprises /Users/haginota/.takt (824,140 KiB), old project
.takt (596 KiB), and old enterprise evidence (19,231,812 KiB). Preparation is
8,337,232 KiB and runs 6,727,880 KiB. The current APFS statfs capacity is
805,265,408 bytes; reserve conservatively the provisioned 805,306,368 bytes.
After that reservation, only 131,624,960 bytes remain below 20 GiB. Do not start
another 768 MiB volume or recursively copy these evidence trees.

Proposed operating allocation, requiring independent review and measured operator
admission before launch: historical active records <=10 GiB; regular enterprise
domain <=8 GiB hard capacity; current engineering domain <=768 MiB until dismantled;
all exports <=128 MiB reserved. Total <=18.875 GiB, leaving 1.125 GiB unallocated
headroom. Count each live backing/domain once by physical ownership, not both
reservation and files inside it; count external logs, candidates and concurrent
images separately. The immutable upstream is a dependency, not a second evidence
copy. Inventory sealed candidates and metadata in the allocation too.

This requires at least **9,800,486,912 bytes** to leave the active historical set
before an 8 GiB regular volume is admitted. Eligibility of that many bytes is
**not yet proved**. No automatic deletion/archival is authorized by this proposal.
The operator can execute the following narrowly bounded transition after review:

1. Disable admission to the old project using official controls; positively prove
   old workers, provider/gate descendants, preparation producers and registered
   groups quiescent. A terminal status or no gate.lock alone is insufficient.
   Hold the native exclusion through inventory, movement and readback. Unknown
   attempt-7 producers block archival of affected objects, not fresh development.
2. Inventory immutable heavy materialized-source/duplicate-output units under old
   preparation and runs only. Exclude progress, plan, index, receipts, selections,
   manifests, approval reports, central records, any active writer target and both
   protected originals. Compute the transitive reference graph from retained
   authority to every candidate. Record exact relative paths, device/inode/type,
   bytes/SHA-256 and expected consumer. Unknown references block the candidate.
3. Create a new archive manifest and new one-shot operation ID. Do not rerun the
   previous archive.py selected()/apply() or reuse its markers. That program's
   CLI even opens archive.lock for verify/locate; implement a genuinely read-only
   lookup adapter rather than calling it inside readonly acceptance readers.
4. Install and independently test a versioned EvidenceReadPort relocation map:
   lookup(original relative path, expected raw SHA-256) must return exact immutable
   bytes from one approved archive; reject escape/symlink/digest mismatch, ambiguous
   duplicates and missing files. Readback does not change authority status.
   Legacy validators consume exact original bytes through an explicit historical
   adapter, with their strict assertions intact. No latest-file search/fallback.
5. Use same-filesystem exclusive atomic moves for the enumerated heavy units where
   permitted, with per-unit durable journal. Independently hash/read back every
   moved file; keep receipts and anchors byte-identical at original paths. Publish
   a complete verified map only after successful readback and representative full
   historical validation. Crash recovery determines the one existing inode at
   source/destination and resumes/rolls back only this operation. It never drops a
   partial unit or marks unverified movement completed. Any uncertainty retains
   exclusion. The old progress/index/receipt/central bytes are never rewritten.
6. Recompute active allocation and physical free space. A move on the same APFS
   filesystem reduces the active-record set, **not physical occupancy**. Provision
   the new capped volume only after both checks pass. If verified eligible units
   do not reach the target, keep launch blocked and obtain a revised bounded
   allocation; no claim of reclaimed capacity based on this proposal alone.

Cold archives remain independently readable with exact manifests/readback receipts
and no credentials. Existing archive inventory hash is
`4b8367b96c3f5a85886b063c7fc59fc848babdf6e61b382b0a8337b1ea00d747`.
Its verified.json records 229 units/112,433 regular files, not a new readback in this
step. Neither a copied historical review nor a relocated byte proves missing
historical authority. No full cold-archive copy or missing-backup search was made.

Long-run storage is a protocol, not just launch-time du. Store unchanged source
blobs once by digest and manifests per input generation; preserve exact lookup
for tests/receipts. Unique failed stdout/artifacts remain distinct. Do not retain
recursive baseline copies. Deduplication of bytes never deduplicates occurrences.
Keep current receipt/index/selection/review and central authority hot; finalized
immutable artifact payloads may use the reviewed cold read port after scoped
writer quiescence and independent readback. Exports use a fixed bounded spool,
sanitized allowlisted artifacts only, <=128 MiB including in-flight copies.

Before each batch/review/release, the capacity ledger forecasts full affected
prefix, baseline, actual suite output growth, model logs, temporary materialization,
rollback and export overlap. Record measured B00 bytes and per-suite maxima from
real attempts; this design has not measured the new 231-item suite output sizes.
Worst-case ordinary source changes alone cause 68*69/2=2,346 batch executions,
plus up to 71 release executions; 40 repair pairs can add 2,720 more: **5,137**
receipt occurrences before release retries. Even 2 MiB each is >10 GiB; an 8 GiB
volume cannot retain this naively. The launcher must reject that forecast unless
verified cold retention and bounded materialization make the next work fit.

Revision 2 additionally reserves one B00 rerun for the pending-initialization
cycle and 11 control occurrences (three reviewer bootstraps and eight branch
decision proposal/review occurrences): **5,149 total reserved record occurrences**.
The 5,137 figure remains the original diagnostic baseline, not the revised total.
Control logs may have different sizes; all actual bytes enter the capacity ledger.
Renewed decisions, bootstrap retries and changed conditions consume the repair
reserve and trigger a new whole-run forecast before admission.

`capacity-sample.json` strengthens that lower-bound calculation with actual
historical sizes: the last 20 of 392 indexed run directories allocate between
10,711,040 and 215,203,840 bytes, median 30,070,784. At that measured median,
5,137 occurrences would allocate 154,473,617,408 bytes (143.86 GiB), excluding
extra source snapshots and release retries. This is a diagnostic extrapolation,
not a prediction that all future runs have identical sizes or valid old evidence.
The old filesystem currently reports only 67,045,367,808 available physical bytes.
**Moving more data to cold on the same disk cannot make that naive forecast fit.**

Consequently the proposed lifetime allocation also caps additional cold payloads
at 44 GiB, new hot capacity at 8 GiB, engineering at 768 MiB, exports at 128 MiB,
and maintains at least 4 GiB physical free reserve (56.875 GiB combined). Already
allocated historical cold bytes are not additional capacity but must stay present.
Recheck physical availability and all other outstanding reservations before launch.
Implement exact content deduplication plus lossless compressed cold objects, each
bound by uncompressed SHA-256 and independently checked decompression/readback.
Shared source/runtime blobs are stored once, not embedded in every baseline copy;
each distinct occurrence/receipt/failure remains separately indexed. A useful
admission envelope is <=8 MiB of additional unique compressed payload per projected
occurrence: 5,149 reserved occurrences consume 40.227 GiB, leaving 3.773 GiB of the cold
budget for unique source/manifests and forecasting error. This envelope is a
**target to prove with actual repaired B00**, not a measured compression result.
If B00, a new suite or release retry exceeds its reservation, recalculate the
remaining whole-run forecast and obtain a reviewed retention/allocation change
before continuing. Do not truncate evidence to meet the target. No paid or external
storage is assumed or provisioned by this design. Demonstrating a physically
feasible forecast is an explicit launch/continuation blocker.

Use 6 GiB hot-data high-water and 2 GiB reserved workspace/closure headroom inside
the 8 GiB domain as initial admission budgets; replace guesses with B00 measures
and independently reviewed per-suite reservations before advancing. Chunked export
or movement at a safe boundary preserves all receipts and failures. If a required
suite itself exceeds capacity, fail visibly and revise the allocation; truncating
assertions, dropping outputs, retries in new images or silently ending the run is
forbidden. Emergency preallocated failure space, cleanup and an ENOSPC fence must
be exercised; a fully full ledger cannot be claimed durably recorded without proof.

## Current acceptance and release

The current checker requires schema/purpose, exact 231 scope and 202-leaf coverage,
acyclic expanded dependencies, all original ACs, parent closure, 133 browser
journeys, CP-01–13 and DISC-01–10, named positive/negative assertions, 70-batch
topology, step/capacity budget, runtime and protected-file bindings. Planned tests
may be absent in design mode, but implementation/readiness/acceptance mode must
reject absent tests, empty suites and generic assertions that do not exercise the
specific AC. A catalog audit is never product acceptance.

Use the existing exact batch/closure importer and pure final checker. Fresh
versioned attestations bind current schema/runtime/architecture. Superseding
rejection and stale inputs remain blocking for acceptance/advancement; the only
ordinary same-batch regeneration predicate is RESUME_V2. No legacy entry exception
for B00 is introduced.
Final sealing retains raw receipt hashes and legacy parsed-receipt hashes as
different fields, actual subprocess exits, latest failed/running refusal, exact
output hashes and readonly post-report verification. No final gate regenerates
evidence or changes progress. All 202 leaves and 29 parent decisions are required
for full completion, plus explicit residual deployment limits.

The known GitHub destination is `haginot/aip-oss-platform`. Fresh final evidence
uses a synchronization record with repository, exact ENT↔number map, captured
body hashes, accepted receipt/report pointers and OPEN/PENDING/CONFIRMED statuses;
no unconditional PENDING_DESTINATION. Legacy records keep that old enum validation.
GitHub closure is a separately authenticated administrative action only after exact
accepted evidence and real parent/child verification. Distinguish product acceptance
from issue synchronization; incomplete publication or conditional leaves prevent
the user's all-complete claim. Only reviewed sound source may be pushed to the
codex branch; main and the user original are unchanged. This step performs no git
add/commit/push and no issue closure.

## Test obligations for the repair

Retain existing evidence, continuation v1–v4, rejected-regeneration, closure,
finalization, runtime and native-control regressions; do not change expected
legacy outcomes merely to pass a current schema. Add named tests below, with real
isolated registered state and actual compiler/central worker where indicated.

| Group | Positive and adversarial obligations |
|---|---|
| FRESH-01 | Empty new registered project succeeds only after its own genuine architecture review; old project, copied state, existing empty/corrupt progress/index/approval, wrong path/state and engineering review refuse without filesystem mutation |
| FRESH-02 | Exact actual builder/reviewer sessions and phases; absent store, same session, wrong provider/effort, wrong stack, changed bundle/runtime/config, stale/rejected/incomplete/later design review all refuse |
| FRESH-03 | Two real initializer processes: one commit only; kill before/after each file fsync, manifest commit, projection publication and directory fsync; resume exact transaction or retain fence, no partial B00 authority |
| FRESH-04 | Stale lock, PID reuse, unknown process inspection, changed lock inode/nonce, live registered group, old-writer collision; no time-only removal; old-state hashes/mtime unchanged |
| FRESH-05 | B00 actual suites → separate exact review → import → B01 selection. B00 has its own fresh selection verification. Source edit invalidates current evidence and triggers complete required-closure regeneration/review; no approval copied from prior run |
| BOOTSTRAP-01 | Actual central first-session absence → typed non-approval → persisted session → substantive two-phase review; pending builder rule actually runs init/B00 gate; Phase 2-only approval and gate failure after step completion refuse; all three reviewer roles covered |
| FRONTIER-01 | B61 untrained with B58–60 OPEN succeeds only with current core and exact independent branch decisions; B60 does not require B58; trained B61 requires B59/B60; stale accepted sibling/unknown branch/forged omission and incomplete release refuse |
| RESUME-01 | Valid selection → ordinary source edit → fixed same-batch regeneration allowed without rejection; no next selection until current closure and decision refresh independently approved and atomically imported; changed mode/rights/topology/control, forged entry, incomplete import and failed/running history refuse |
| RUNTIME-01 | 0.71.0 compiles next workflow to real readonly definitions and gates; official HTTP worker and provider/gate resolve identical owned HOME/.takt; no central owner env reaches model/gate |
| RUNTIME-02 | Changed original upstream fails; changed executing package outside the old 16-file list fails; mismatched imported and worker roots fail; valid independently pinned pair passes; sealed live runtime untouched |
| INPUT-01 | Known disposable cache does not change authored digest only with independent runtime binding; unknown authored file, nested runs/logs, symlink escape or executable from unbound cache invalidates/refuses |
| CAPACITY-01 | Real aggregate ENOSPC on owned fixture, crash cleanup, surviving descendant exclusion, bounded exports, reserve accounting and two concurrent image reservations; no skip counts as deployable proof |
| ARCHIVE-01 | Exact manifest/readback lookup, referenced immutable payload, missing/corrupt/ambiguous archive, live producer refusal, interrupted move and no physical-space-gain claim; strict old validators still fail unauthenticated history |
| REGRESSION-01 | All existing B00 suites including pure final success/failure zero-write monitoring and original Store ACs; protected model-smoke/adapter-trace hashes unchanged |

Provider mocks are allowed for isolated fault injection and explicitly labeled.
They cannot prove actual model session, service tier, official worker routing or
product acceptance. The regular enterprise B00 must rerun under its own current
inputs after repair approval. The repair review checks source/tests only.

## Engineering-to-enterprise bootstrap

Implementation must add reproducible `scripts/enterprise/fresh-bootstrap.mjs`
subcommands `inspect`, `prepare` and `launch`, plus a read-only inspection mode
for the fresh initializer. These are proposed interfaces, not existing commands.
inspect produces concrete hashes, capacity forecast, prerequisites and refusal
reasons without writes. prepare stages source/runtime/manifests in an admitted
new owned domain, never central state or approvals. launch consumes a separately
reviewed launch manifest and uses only official HTTP registration/task creation.

1. Complete review-entry-scope → implement-entry → independent review-entry in
   this frozen repair workflow. Preserve failures and export bounded source/test
   evidence. Do not initialize enterprise progress here.
2. After the operator's reviewed quiescent archival and volume preparation, seed
   the new regular project from reviewed source only. Exclude old progress/index,
   credentials, sessions, .git execution locks, all prior central state and the
   inherited pending tasks.yaml entry. Preserve historical contract archives and
   protected source evidence explicitly. Use a codex branch, no auto-PR.
3. Install owned node_modules links to the reviewed sealed TAKT and readonly
   checkpoint dependencies. Preserve the separately pinned upstream location.
   Set owned HOME/.takt to the genuine registry. Seed private provider config
   inside the domain. Generate fresh smoke into its new unique destination.
4. Before registration, run the actual candidate's
   `node <sealed-takt>/bin/takt workflow doctor enterprise-lifecycle` in the new
   project and verify the planned compiled gate/readonly/model definitions.
   Updated launcher command after implementation remains
   `node scripts/native-controls/run-bounded.mjs VOLUME SEALED_TAKT WRITE_ROOT PROJECT ui --port 0`.
5. Official UI: acquire its web session token in memory; POST `/api/projects`
   with `{projectDirectory: <absolute new project>}`; use its returned project ID
   in POST `/api/tasks` with `{projectId, workflow:"enterprise-lifecycle",
   prompt:<exact current order reference and bounded execution instruction>,
   worktree:false, autoPr:false, draftPr:false}` and `x-takt-web-token` header.
   These are verified 0.71.0 server/launcher fields. Do not call reconcile/state
   mutation manually, transplant a run, or enqueue platform-lifecycle. A lost HTTP
   response requires official list/inspect reconciliation, never blind resubmission.
6. The new regular run performs design-architecture and its own independent
   review-architecture, binding the exact prepared inputs. Only its genuine
   build-foundation/post-report gate initializes B00. It then follows the ordered
   70-batch plan with budget/capacity admission at every boundary.

Implementation must demonstrate the complete bootstrap with a real central worker,
actual provider session evidence and no writer credential propagation. The existing
and proposed workflow files passed the installed 0.71.0 doctor. This is compiler
validation only: bootstrap, 236-step execution and fresh initialization remain
unimplemented and have not run.
