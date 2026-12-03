# Fresh entry contract — v5 engineering re-review

Status: READY FOR INDEPENDENT ENGINEERING REVIEW, NOT APPROVED, NOT ENABLED.
This proposal belongs to the actual `fresh-enterprise-entry-repair` run
`20261113024128-13ae3159`, state `ae95ee46-ae12-4712-b188-d3115ab75d1c`.
Only its subsequent separate `review-entry-scope` can approve implementation.
Neither this document, the inherited v3 review, nor engineering implementation
approval is an enterprise architecture approval. No formal enterprise progress
is initialized in this repair task. The frozen engineering workflow stays intact.

## Exact scope and precedence

The current order is `ENTERPRISE_MISSION_ORDER.md`, including its v5 continuation.
The immutable revision-7 snapshot remains the source of all original requirements.
`source-audit.json` in this directory records a new complete-byte read and comparison
of 246 snapshot files, 231 current bodies, 190 historical bodies and 22 captured
GitHub bodies. It checks every catalog AC against the source body, original test
contracts, parent relationships, expanded dependencies and all leaf assignments.
This is a mechanical scope audit, not 773 executed acceptance tests.

Scope is **231 issues, 202 leaves, 29 parents, 133 business use cases, 773 catalog
ACs, 70 batches**. Body-only common completion conditions, negative cases, API/UI
obligations and rollout conditions remain binding in addition to catalog ACs.
There are 41 additions: ENT-2600–2618, ENT-2700–2709 and ENT-2800–2811.
The latter 22 already correspond to captured GitHub #1–22 in
`haginot/aip-oss-platform`; they are not added again. All source statuses are OPEN.
Only ENT-000.children and its body differ among shared old/current issue records.
Specification reviews are requirement provenance, never implementation approval.

Normative retained contracts are `../ARCHITECTURE.md` (v3), `../SESSION_BOOTSTRAP.md`,
`../SELECTION_V2.md`, `../RESUME_V2.md`, and `../scope-and-batches.json`. This v5
document supersedes their obsolete current paths/status observations and adds the
implementation requirements below; all unmodified invariants remain mandatory.
The old files, old observations/reviews and `../historical/` remain byte-identical.
The next-run draft is `enterprise-lifecycle.proposed.yaml` in **this** directory;
its instructions explicitly load v5 before the retained contracts. It is not
installed over the live workflow. The old 190-item plan/catalog remain in place
in this engineering checkout; the 231-item `work/enterprise/fresh/` files are
candidates, not approved enterprise state.

The inherited audit's non-write mode currently fails on `historical/manifest.json`:
it rebuilds that expected manifest from the edited live checker. Fixing this must
never rebaseline historical bytes. `v5/audit.py` verifies that history against its
original manifest and verifies current sources separately. Old regression validators
retain their strict historical behavior; the current checker selects an explicit
fresh schema and rejects mixed/unknown schema rather than interpreting old run IDs,
null GitHub destination or old proposal statuses as current requirements.

## Product ownership and delivery topology

Retain the v3 Ontology/Object/Action/Event/Evidence ownership, transaction and
Port/Adapter contracts. Existing application, PostgreSQL and workers remain the
initial deployables. Extension packages call governed Actions, not direct SQL or
a second approval ledger. Revision, actor/delegator, current policy, purpose and
resource limits are checked inside the Action transaction. Stable operation keys
and payload hashes distinguish repeat from conflict. Durable outbox delivery uses
independent reconciliation for UNKNOWN outcomes, never blind resend. Revocation
blocks undispatched effects; completed effects require explicit compensation.

The exact per-issue allocation is the rechecked `../scope-and-batches.json`.
Keep B00 → independent review → B01 → B02 → B03 → B04 → B05 → B05A → B05B → B06.
B06/ENT-201 requires original AC-01–04 through actual persistent API and browser,
including budget/currency/SoD, changed approval, duplicate purchase and exact
current-input independent review. Existing synthetic local PoC is not acceptance.
Retain B07–B21E, then the expanded dependency order; ENT-701 is B21F after all
133 use cases, followed by ENT-2618/B41. ENT-2801/B51 records architecture
integration before feature batches, not permission to postpone whole-scope design.
Knowledge order is 2701 → 2706 → 2705 → 2702/2703/2704 → 2707 → 2708 → 2709.
B22/B23 retain complete release/final scope.

ENT-2601–2618 preserve accountable task generation/lease, source position/timezone,
typed task lifecycle, delegation, bounded coordination and actual outcome tracking.
CP-01–13 remain individually traced; CP-04/08 preserve REPORTED_DONE and must not
resend. Task/document production is distinct from accepted execution and outcomes.
Numerical oracles retain original denominator/period/currency, MRR versus one-time
amounts, prevent double counting and do not invent unspecified business facts.
ENT-2700 preserves original PF ownership, identity/ACL/content generations, coherent
publication, tombstones and current authorization before search and model input.
Allow A-only and A+B cases as well as denial; all-deny is not positive acceptance.
ENT-2800 preserves fixed dataset/eval/recipe/artifact identities, isolated scenarios,
append-only outcomes, MLflow reconciliation and governed adoption. Real model
quality needs a real model; mock scores or mutable aliases cannot establish it.
Adapter replacement requires same-contract failure/denial tests and side-effect-free
shadow comparison. Actual vendor API/version/scope/licensing must be checked when
implementing those adapters; this design makes no new vendor compatibility claim.

B58–B61 are the only conditional frontier nodes. Every core predecessor and every
previously accepted branch stays in the current closure. A reviewed DEFERRED or
DEPENDENCY_BLOCKED decision does not grant acceptance. B60 depends on B59, not B58;
untrained B61 does not depend on B59/B60; additionally trained B61 does. Rights,
model lineage, resources and need are current facts, not a caller-selected mode.
All conditional issues remain visible and OPEN until actually accepted. Missing
hardware/rights/authorization may block a branch but cannot close its parent or
justify all-complete. No paid resources or real business effects are authorized here.

## Authority, session and environment contracts

Use registered central state and the executing worker, never caller-provided
context/session values. Authorizing context includes project/state/location,
canonical path and runs-root dev/inode, single actual task/run, generation and
execution identity, alive worker start identity, frozen workflow digest/reference,
current step/iteration/full stack, effective compiled capability and actual
provider response/session provenance. Optional session inspection is a different
read-only result type and must never reach a writer. Missing/ambiguous authority
is refusal. Earlier run/engineering approvals never satisfy fresh architecture.

`currentContext` now handles a missing session-file hash, but does not itself prove
the session actually executing a phase. `actualSession` still relies on mutable
store contents. Implement and test exact session-key construction (including MCP
identity) plus engine-owned response/session binding. A later store entry must not
retroactively authenticate a different resumed/reset session. Bind both Phase 1
and Phase 2 to the same substantive occurrence, complete response, canonical raw
report and successful applicable gate/transition. Step completion alone precedes
command gates in 0.71.0 and is insufficient evidence of successful gate execution.

Implement the retained bootstrap protocol for architecture reviewer, batch reviewer
and final auditor: first missing session → typed NOT_REVIEWED bootstrap in both
phases → engine persists actual session → explicit self-transition → substantive
independent review in both phases. No fabricated session, stitched occurrences,
Phase-2-only approval or arbitrary missing-store bypass. A subsequent unexplained
missing/reset session refuses. The initial builder emits INITIALIZE_FRESH_PENDING;
the post-report ordinary batch gate resolves the persisted session, initializes
and runs B00, then the next builder inspects the actual result. Branch-only requests,
regeneration, normal execution and initialization are disjoint typed dispatches.

Current engineering observation resolves owned HOME/.takt to the genuine owned
global registry, Astra/high and fastMode=true, but has no persisted architect
session during first Phase 1. This is not an authorization or an error to repair
by writing session state. The effective private config requests Ultrafast;
server-selected tier remains UNKNOWN until actual session metadata proves it.
Preserve requested, metadata-reported and server-selected values separately.
`provider-observation.json` records one owned session file for this checkout:
its turn context says gpt-6-astra/high, but has no service-tier value. This metadata
is not treated as the persisted TAKT role session or as selected-Ultrafast proof.
Only allowlisted effective settings and provenance hashes may be exported; no
credential bytes, private session bodies or central owner tokens.

The next runtime must preserve owned HOME (and consistent CFFIXED_USER_HOME) in
provider and command-gate environments even when TAKT_CONFIG_DIR is omitted.
All TAKT_CENTRAL_* owner/generation/task/state writer variables and equivalent
writer credentials are filtered from arbitrary provider/gate children. Actual
provider and gate must read the same registered state via supported read-only
resolution. Verify with the actual 0.71.0 worker and real provider, not just mocks.
Reviewers require an enforced source/authority read-only boundary and separate
bounded scratch; edit:false is not an OS write barrier. Probe direct/symlink writes.

## Atomic fresh state and current acceptance

The initializer remains a distinct private operation behind
`verify.mjs batch --initialize-fresh-project`; inspection is read-only. No force,
reset, alternate root/session/context, imported approval or legacy-init fallback.
Fresh admission requires a new official registration/task, regular enterprise
workflow, editable build-foundation/enterprise-builder, actual Astra/high session,
latest independent regular architecture approval and exact current source, plan,
workflow, runtime/upstream, provider, envelope, native approval and capacity hashes.

Correct the inherited partial transaction, rather than weakening its refusal:

1. Read-only preflight classifies EMPTY, exact OWNED_INTERRUPTED_ATTEMPT,
   exact COMMITTED, or FOREIGN. Enumerate all progress/index/approval/preparation/
   selection/continuation paths, including empty, corrupt, symlink and hardlink
   cases. Existing current history or conflicting writer is FOREIGN. Unknown
   old authority stays unauthenticated history and is never initialization input.
2. Acquire one shared OS-held product lock on the canonical stable project inode.
   Initialization, selection, branch/compound import, batch and release all use
   it. An exclusive owner record binds random nonce, boot/host, PID/start/group,
   dev/inode, project/state/run, operation and expected hashes. Monitor lock-helper
   liveness; loss of its pipe/lock cannot leave an executing parent authorized.
   Recheck owner identity at every write boundary. PID absence/time alone is not
   recovery; positively prove relevant process/group quiescence and raw-record CAS.
3. Under the lock, repeat full authority/input/absence checks. Publish and fsync
   an immutable admission intent with operation ID before component staging. That
   intent is not B00 authority. Recovery derives the exact allowed file set from
   this intent, not directory name or caller input. Unknown extra history refuses.
4. Stage authority, selection, empty progress and empty run index under the same
   owned attempt. Fsync files and every newly created parent up to the existing
   durable anchor. Recheck source and central authority, then no-clobber publish
   one manifest binding **exactly** the four required component roles, raw hashes
   and run/input/review binding. This is the sole initialization commit point.
5. Progress/index are projections of that commit. Publish each without replacing
   foreign bytes; every reader checks the committed set. Before commit, a crash
   means uninitialized with a retained attempt. After commit, recover only missing
   exact projections under unchanged current authority and lock. Validate again
   immediately before/after recovery writes. An already advanced B00/B01 cannot
   be reset by reinitialization. Repeated completed init is read-only.

The inherited `empty()` rejects all interrupted precommit attempts, while its
postcommit recovery lacks the normal revalidation cycle. `readCommit` does not
require exact roles/cardinality. Product lock lacks nonce/boot binding, and normal
progress writes still truncate files; closure import still uses the old lock.
These are required implementation repairs with crash/concurrency tests. Preserve
preflight zero-write; distinguish post-admission durable failure recording. A
failed attempt is retained as failed, never converted to an invented success.

SELECT_CURRENT, RESUME_REGENERATE and ACCEPT_AND_ADVANCE retain distinct predicates.
Same-batch regeneration authenticates immutable entry I0, unchanged closure and
envelope, current rights/conditions/native/capacity and permitted changed paths
at I1. It creates evidence only. Next selection, validate-only, release and final
require complete current independently reviewed I1 evidence. Never pass a generic
`regenerate:true` privilege through validation/advancement paths. Changed mode,
rights, topology, control/runtime or unknown edits require their own review.

Use the same v2 closure resolver in scheduling, execution, candidates, supersession,
import, regeneration and release checks. Address active batch by ID, not `.at(-1)`.
Implement exact typed branch-only and compound FRESH_REGENERATION_REVIEW parsing:
every product/closure/decision-refresh block must have exact cardinality, match
both actual phases and cross-bind candidate, entry, I0/I1, member receipts and
old/new decision vectors. Rejection/unknown/incomplete review remains blocking.
The later real builder commits product approvals and decision refresh together;
neither half can be current alone. Preserve legacy schema1 validators unchanged.
The inherited verifier explicitly refuses conditional/release paths and its
closure/importer still uses full-prefix schema1; removing those guards before
complete wiring/tests is forbidden.

Final sealing requires all 202 leaves and 29 original parent decisions, current
API/browser/negative/original-store evidence, complete failures and actual independent
reviews. Keep raw receipt hashes distinct from parsed JSON hashes. Final remains
pure read-only on success/failure; no locks, regenerated receipts or status writes.
Fresh schema versions GitHub synchronization with exact repository/number/body and
accepted evidence references; legacy PENDING_DESTINATION remains historical only.
Administrative close/push is later and requires exact accepted evidence, current
GitHub relationships and reviewed source. Main and user original stay untouched.

## Independently bound runtime and authored inputs

Current execution is the sealed native-control package under
`/private/tmp/aip-fresh-OYeehg/v/sealed/takt`; it has a native receipt and no fresh
runtime receipt. Do not relabel it as the next candidate or modify its bytes.
Immutable original upstream is the checkpoint path in `config/native-upstream.json`.
Hash its complete tree independently and keep the existing pinned upstream checks.
Build a separate candidate from that upstream plus the reviewed recipe. Bind full
package tree, Node executable/version, dependency resolution/tree and actual worker
entry/module identity. node_modules/takt must resolve to this exact candidate,
with other dependencies read-only. Neither a link nor an environment string alone
proves execution. Unexpected package bytes and changed files outside the old
16-file list fail. Capture session/provider configuration independently.

The selected full manifest must include executable dependencies actually used by
model and gates (including any optional/dynamically loaded dependencies), or refuse
unbound resolution. The inherited runtime walk only traverses dependencies fields;
review real module resolution rather than claiming completeness from that alone.
Signed/authored inputs include all unknown authored files and nested runs/logs.
Only enumerated mutable state and disposable fixture/cache roots may be omitted
when runtime is independently bound. A broad `dist`, `build`, `coverage`, `.cache`
or `evidence` exclusion does not authorize executing unbound code from it. Enforce
read-only runtime resolution and an exact generated-output policy; unknown authored
code/changed test config must invalidate inputs. Materializations reproduce the same
logical input digest without recursively copying evidence or private state.

## Bounded execution and retention

Budget stays **152 nominal + 80 repair + 4 handoff = 236** actual occurrences:
2 design/review + 68 build/review pairs + 2 release/final + 3 reviewer bootstraps
+ 1 pending builder + 4 branch proposal/review pairs. Count every failed/repeated
occurrence. The final compound-import builder uses a handoff slot. Before admission
reserve remaining nominal work, matching independent reviews, recovery and durable
checkpoint; do not wait until step 236 to discover exhaustion. Continuation requires
a separately reviewed authenticated new-run boundary and fresh current approval,
not max_steps editing or copied old approvals. A stop is explicitly INCOMPLETE.

The 20 GiB aggregate active-record/live-reservation/export limit never increases.
Use measured current totals in `observations.json`, not the previous volume's free
space. Count every live image/candidate/temporary/export once by ownership, and
all external retained records. Until independently verified cold relocation is
committed, candidates remain active for accounting even if moved on the same disk.

Engineering: reserve the actual 768 MiB volume; before each clone/test require
available >= **128 MiB plus estimated peak additional allocation**, not just
128 MiB at entry followed by an 89 MiB clone. One runtime-copy fixture at a time,
including nested children. Never run full regressions concurrently with native
copy fixtures. Add an owned-fixture manager with operation nonce, canonical
path/dev/inode, retained compact result/log hashes and actual descendant identities.
In `finally`, wait for identity-proven process/group quiescence, preserve results,
then remove only this completed disposable clone. On uncertain cleanup retain it,
record failure and refuse another clone. Do not sweep `.native-controls-runtime`,
delete reviewer fixtures, the sealed package, authority or failed run evidence.
Keep the sealed next candidate needed for independent review reserved separately.
The present helper/default fixture and fresh runtime test lack this lifecycle.

Regular target remains historical active <=10 GiB, regular hard capacity <=8 GiB,
engineering <=768 MiB while live, exports <=128 MiB, total 18.875 GiB plus counted
other reservations within 20 GiB. At the historical 20,537,905,152-byte baseline,
at least 9,800,486,912 bytes need verified cold transition to meet the historical
target. This is a planning target, not proof of eligible bytes or current quiescence.
The historical 44 GiB additional cold/4 GiB physical-free envelope is only a separate
physical feasibility ceiling; it is not authority to grow active retention or to
exclude unverified moves from 20 GiB. Re-admit against actual physical availability.

Operator archival sequence, only after independent review: block new admission at
the external launcher boundary without editing/cancelling old central tasks or
run state; positively prove all old workers,
providers, gates, preparation producers and registered groups quiescent; hold
exclusion; enumerate exact immutable heavy units in preparation/runs and transitive
authority references; exclude progress/plan/index/receipts/selection/reports/central
records and both protected originals; publish a new operation manifest; move exact
units exclusively with durable per-unit journal; independent full raw-byte readback;
publish the verified relocation map; validate old strict readers; remeasure active
and physical space before admitting the new regular domain. Unknown producer or
reference blocks that unit. No blanket copy, no reuse of previous one-shot markers
or `archive.py apply/verify/locate` (even its lookup opens a lock). A same-disk move
does not free physical space. Crash recovery accounts for both source/destination
and retains exclusion until exact inode/bytes resolve the operation.

EvidenceReadPort resolves only (original path, expected SHA256, approved map);
reject traversal, symlink, missing/corrupt/ambiguous entries. Map provenance binds
independent readback and source references, not just a caller-provided map hash.
Connect it to actual historical/current receipt readers before relocating payloads.
Keep current authority/receipts readable and hot. Deduplicate immutable source/runtime
blobs by content, never occurrence identity; lossless compressed cold objects retain
raw hashes and independently tested readback. Retain all unique failures.

The 5,149-record forecast is a lower-bound workload envelope, not a lifetime proof.
Include every review/repair/release retry, gate rerun, manifest, temporary clone,
rollback overlap and bounded export. Before each occurrence compute whole remaining
forecast and next peak from measured upper bounds, not a mean or caller's arbitrary
`measurements` JSON. Cross-check recorded domain IDs/reservations with live statfs,
hot use and external allocation; reserve concurrently under one ledger transaction.
Hook capacity admission into batch/review/selection/import/release as well as init.
Hook blob storage and EvidenceReadPort into baseline/gate execution; standalone
compression/arithmetic tests do not deliver retention. The inherited baseline still
copies and exports a recursive evidence tree and must be repaired.

Break the B00-measurement bootstrap cycle explicitly: execute the exact proposed B00
suites in an isolated **engineering calibration fixture** with no formal enterprise
progress or approval. Its measured bytes and conservative per-suite/output caps
support launch forecasting only. Regular B00 reruns under its own real inputs and
authority. If a provable bound does not fit, leave regular launch blocked and revise
allocation through review; do not assume compression or truncate outputs. Reserve
emergency failure/checkpoint space before work and exercise real ENOSPC in a small
owned fixture, never by filling the live engineering domain.

## Concrete engineering-to-enterprise bootstrap

Fix the inherited `prepare/launch` cycle: a review may not depend on a future
destination that itself cannot be provisioned until that review. Implement a
portable immutable **release-source manifest** before engineering `review-entry`.
It binds exact source, 231 plan/catalog/coverage, v5 contracts/workflow, runtime and
upstream trees, effective provider policy, approved deterministic preparation recipe,
test evidence and capacity policy. Paths are logical source paths; no credentials
or fabricated enterprise IDs. `review-entry` examines this exact artifact plus native
proof and emits the same `fresh-launch-attestation` in both actual phases, purpose
FRESH_ENTRY_IMPLEMENTATION_REVIEW, schemaVersion=2, actual repair run/session/stack,
manifest hash, runtime/upstream hashes, native proof references, verdict and findings.
This grants scoped source/launcher readiness only. It must not claim enterprise ACs.

After that real review and reviewed operator capacity preparation:

1. `node scripts/enterprise/fresh-bootstrap.mjs inspect` is read-only and lists
   missing implementation review, native proof, measured forecast and domain facts.
2. `node scripts/enterprise/fresh-bootstrap.mjs prepare NEW_PROJECT SEALED_RUNTIME`
   validates release-source manifest/review and live domain admission before writes.
   Stage atomically in a genuinely empty new project on the admitted owned domain.
   Apply only the reviewed recipe: install 231 catalog/plan/coverage/specifications,
   revision 7 scope metadata and current contract entry docs; install this next-run
   workflow/runtime; omit all current progress, receipts, sessions, central state and
   pending platform-lifecycle queue; retain historical contract archive and protected
   originals. Never carry legacy scope-revision=4 into a revision-7 release seal.
   Link the exact sealed runtime and read-only dependencies. Prepare the provider,
   execution-envelope and capacity descriptors through reviewed schemas. They contain
   no approvals. Write a derived prepared manifest binding recipe, source manifest,
   destination dev/inode and installed bytes, with exact allowed deployment fields.
3. Keep dependency/config creation ahead of the final prepared hash. Do not include
   a manifest in its own input list. Later launch intent/result and engine runtime
   records live in exact mutable namespaces, not authored source. All other unexpected
   additions/changes fail verification of the complete set, not only listed files.
   The launch descriptor references both the source review and prepared manifest;
   it does not require an impossible pre-review hash of itself.
4. Validate the actual installed 0.71.0 compiler with
   `node SEALED_RUNTIME/bin/takt workflow doctor enterprise-lifecycle` in NEW_PROJECT.
   Start only the verified candidate with
   `node scripts/native-controls/run-bounded.mjs VOLUME SEALED_RUNTIME WRITE_ROOT NEW_PROJECT ui --port 0`.
   HOME/.takt is the actual owned central registry, not a fallback writer namespace.
5. `node scripts/enterprise/fresh-bootstrap.mjs launch NEW_PROJECT UI_ORIGIN` validates
   both manifests/review, runtime, native evidence and measured reservation, then
   uses official GET /api/session, POST /api/projects `{projectDirectory}` and
   POST /api/tasks `{projectId,workflow:"enterprise-lifecycle",prompt,worktree:false,
   autoPr:false,draftPr:false}` with the web token only in memory. Record an exclusive
   intent before HTTP. A lost response enters read-only official reconciliation;
   do not blind-resubmit, hand-edit central state or select the inherited queue.
6. The new regular run itself executes design-architecture and independent review,
   session bootstrap as needed, then actual build-foundation init/B00 and independent
   B00 review before B01. Engineering review is never accepted by architectureAuthority.

These are implementation targets. Present commands only after testing their exact
arguments against the final candidate. The inherited source currently provides the
CLI skeleton, not a successful reproduction of this complete launch path.

## Implementation and independent verification handoff

Repair in dependency order: fixture ownership/capacity; independent upstream/runtime
and HOME/session binding; current plan/prepare manifests; atomic product transaction;
initial gate/reviewer bootstrap; complete v2 frontier/regeneration/compound import;
versioned release/final/GitHub; integrated retention and launch/reconciliation.
Then run current regressions serially, preserve failures and submit exact source,
runtime, logs and manifests to real `review-entry`. Do not remove guards by replacing
them with success stubs. Do not spend the remaining repair occurrences on unbounded
clones; reserve independent review and a durable handoff within this frozen run.

Required tests extend all retained v3 named groups: genuine empty versus old/copied
state; exact actual architecture/session/phase/runtime including reset and MCP;
zero-write wrong/stale/missing authority; parallel init; process kill at each intent,
component/fsync/commit/projection boundary; stale lock/PID reuse/helper death; B00 →
real separate review → B01; ordinary source edit → fixed closure regeneration →
exact compound review → atomic import; conditional B61/B60 cases; no-half-import;
full legacy/pure-final regression; unknown input/cache execution refusal; complete
runtime tamper on each trust root; actual worker/provider/gate same-registry and
read-only probes; concurrency-aware live capacity; owned cleanup; real ENOSPC;
verified relocation readback and strict old validators; deterministic preparation,
lost HTTP response reconciliation and no accidental platform-lifecycle launch.

Mock fixtures may prove fault handling and actual worker routing, but cannot prove
actual Astra session, service-tier selection, provider filesystem enforcement,
business acceptance or native deployment capability. A scoped engineering smoke
must use a new destination and non-enterprise test state, preserve actual sessions
privately, and never create formal enterprise progress in this repair project.
Native tests requiring unavailable isolation/mount capability remain UNPROVEN until
the operator supplies zero-skip evidence for the exact candidate. This does not
prevent implementation, but blocks claiming deployable launch readiness.

Current results are design checks only: scope audit and 56 finite/compiler scenarios
pass. Retained legacy run has 513/524 failures; later partial run has 16/118 failures;
two saved TAP files have no terminal summary. The later 27-test evidence pass and
one mock runtime pass do not erase those failed/incomplete runs. Full current
regression, real fresh lifecycle smoke, archival eligibility, measured long-run
retention and implementation review remain to be established.
