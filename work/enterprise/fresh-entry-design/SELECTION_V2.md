# Conditional frontier — proposed fresh selection v2

This corrects BF-02 and, with `RESUME_V2.md`, BF-03. Historical selection v1 remains
unchanged; its regression tests remain mandatory. The
fresh plan has the same 231 issues, 773 ACs and 70 unique batch assignments. Only
B58–B61 are branch nodes. Array order among those four is a deterministic display
and scheduling tie-breaker, **not an added prerequisite**. B00 through B41 in the
proposed array are the mandatory core; their full-prefix rule is unchanged.
B22/B23 are all-issue release nodes and retain all-prior acceptance requirements.

## Original dependencies and activation

| Branch | Mandatory original dependencies | Activation and optional extra gates |
|---|---|---|
| B58 / ENT-2808 | ENT-2807,105,108 | AC-01 records residual failure, target, candidate space, owner, budget and benefit/cost decision; no benefit means DEFERRED/OPEN |
| B59 / ENT-2809 | ENT-2807,2501,2502,2503 | Learning consideration and AC-01 rights/data/resources assessment; not dependent on B58 |
| B60 / ENT-2810 | ENT-2809,105,108 | Accepted B59 plus learning start gate, permitted model and resources; no B58/DSPy/Optuna prerequisite |
| B61 / ENT-2811 | ENT-2807 | Actual serving/portability need; mode UNTRAINED_PERMITTED_MODEL has no B59/B60 prerequisite. ADDITIONALLY_TRAINED_ARTIFACT additionally requires accepted B59 and B60 under AC-06 |

Activation is not AC completion. No GPU/model right, no need or an unmet dependency
leaves that issue OPEN; a refusal/UNAVAILABLE test does not establish actual training
or serving. Mode and exact model/artifact lineage are evidence, not caller flags.
An additionally trained artifact cannot be relabeled untrained to evade AC-06.
An untrained B61 acceptance asserts only that tested profile and preserves the
conditional trained-artifact gate for every future operation; it never claims
trained serving. All ACs, including correct conditional gate behavior, still
require genuine product tests and independent review.

## Decision proposal, independent review and publication

After the core, the builder prepares one immutable activation proposal per branch
under the fresh run's bounded `branch-decisions/` namespace. It is a control
proposal, not a receipt or approval, and does not advance activeBatchId. Its
report requests BRANCH_DECISION_ONLY and takes the explicit skip-gate transition
to review-foundation. Normally four such proposal/review pairs are required; each
proposal binds the previous complete decision-vector hash (or explicit absence)
so imports cannot silently lose a concurrent decision. Unassessed branches block
frontier selection until the initial four decisions have been reviewed/imported.
Subsequent changed decisions require another separately reviewed proposal.

The reviewer emits identical `enterprise-branch-attestation` blocks in both real
phases. Required fields: schemaVersion=1, purpose=FRESH_BRANCH_ACTIVATION,
verdict=APPROVE_DECISION or REQUEST_CHANGES, exact project/state/run/workflow,
bundle, reviewer step/iteration/sessionKey/providerSessionId, source/plan/runtime
digests, proposal path/hash, prior decision-vector hash, branch/issue ID,
condition inputs and hashes, mode, disposition, dependency receipt/approval
references, and unresolvedFindings. Only APPROVE_DECISION with no findings may be
imported by a later authenticated builder. This grants no issue approval and no
new authorization to spend money or use business data. Reviewer is read-only and
independent of proposer; the session bootstrap contract applies if necessary.

Disposition is READY, DEFERRED or DEPENDENCY_BLOCKED with exact reasons and
re-evaluation triggers. Unknown/unverifiable conditions are REFUSED, not DEFERRED.
READY requires accepted product dependencies. DEPENDENCY_BLOCKED records the
specific missing dependency without inventing its receipt; it is valid evidence
of non-readiness, never a substitute for that dependency when selecting the branch.
The builder verifies the latest real two-phase review and raw report, current
condition evidence, source/runtime/plan, dependencies and previous vector under
the shared product lock, then atomically appends the decision and updates its
projection. Older decisions remain readable. No decision is stored in
progress.approvals or grants VERIFIED. Changed facts/inputs, later rejection or
an unknown-scope review invalidate the decision for current acceptance and new
selection until renewed independently. Source-only staleness may permit the
narrow same-active-batch regeneration defined in RESUME_V2; it grants no approval.

## Exact new-selection and advancement predicate

For a new conditional target T the authenticated selector must:

1. Validate the exact approved fresh plan and its fixed branch allowlist. Require
   current receipts and independent approvals for **every mandatory core batch**
   before T, retaining original suite/AC checks and ordering. B00 cannot be skipped.
2. Recompute original expanded dependencies plus applicable mode-specific gates;
   require their actual current product approvals. DEFERRED never satisfies a
   dependency. The selected branch must have a current READY decision and valid
   condition evidence. All four branches need current independently reviewed
   dispositions, with no missing, unknown or superseded decision.
3. Revalidate **every previously accepted branch**, even if unrelated to T and
   even if later in display order: source edits cannot hide stale evidence by
   deselecting a branch. Completed acceptance history and all failed/running
   attempts remain in the frontier. A branch with a pending failure/rejection must
   receive an explicit current independent disposition after review of that
   failure; it cannot silently disappear under an older READY/DEFERRED decision.
4. Record each other unaccepted branch explicitly with its decision/report hash,
   OPEN status and reason (DEFERRED, DEPENDENCY_BLOCKED, or READY_NOT_SELECTED).
   READY_NOT_SELECTED is allowed only for branches outside T's required dependency
   closure. Thus even two READY siblings need not impose an invented dependency.
5. Publish a schemaVersion=2 selection binding exact plan text/hash, common-prefix
   topology, required dependency closure, accepted-branch set, complete disposition
   vector/hash, condition facts, artifact mode, current input digest, authentic
   receipt/approval references, and current run/architecture/runtime. Recompute the
   entire predicate for new selection and advancement. Same-active-batch resume
   instead authenticates the fixed entry and current execution rights under
   RESUME_V2 before generating fresh evidence; it does not require the very
   current approvals that generation and subsequent review must produce.

No caller-provided omitted set, optional marker or new branch ID is permitted.
All current input changes require revalidation of the entire required core and
previously accepted branches and independent closure review, as before. The
versioned execution/review closure is this authenticated set, not an accidental
slice through four unrelated conditional nodes. Fixed same-run entry proof grants
only same-batch regeneration under RESUME_V2, never current acceptance or
permission to select another batch. Existing typed rejected-evidence recovery
remains explicit; no catch-all stale-input bypass is added.

No source edit, decision-mode change or condition change may be hidden by input
cache exclusions. Mode changes invalidate B61 acceptance and require re-selection,
real profile-specific tests and independent review; prior evidence remains history.

## Scheduling, release and incomplete work

The same authenticated v2 closure resolver must be used by all affected consumers,
not just the selection entry check:

| Existing consumer | Required versioned change |
|---|---|
| `selection.mjs` create/validate | Separate SELECT_CURRENT from RESUME_REGENERATE; the latter authenticates entry-era evidence plus current execution rights, not current prerequisite approvals |
| `verify.mjs` earliest-pending choice and `runOwnedBatch` array slice | Choose eligible work from this frontier; execute/revalidate core, required dependencies, all previously accepted branches and active target, not every displayed optional sibling |
| `closure.mjs` create/validate/import | Bind the same fixed member set, entry/current inputs, decision-vector hash and explicit activeBatchId; require original AC decisions for every member; atomically import the typed closure plus decision refresh from RESUME_V2 |
| `approval.mjs` and closure supersession scan | Validate typed product, branch-decision and session-bootstrap occurrences separately; never parse a branch-only decision as a product approval |
| Rejected-evidence recovery and current-input revalidation | Preserve their typed authority and failure history; use the same v2 member set, with no extra omission or caller scope override |
| Finalization, all/seal, parent/GitHub closure | Continue to require all issue batches; never use the conditional working frontier as final scope |

Legacy schema1 consumers keep their exact prefix, positional and supersession
behavior. In v2, a branch-only occurrence is excluded from product supersession
only after authenticating its exact two phases, explicit branch scope, purpose,
session and completion. It grants no product approval; it does not supersede
unrelated core receipts. Rejection of its activation supersedes the earlier
activation of that branch and blocks its selection. A decision changing a mode
or condition invalidates affected current acceptance. An incomplete, malformed,
untyped mixed product/decision or unknown-scope occurrence fails closed. The
explicit FRESH_REGENERATION_REVIEW compound form in RESUME_V2 is accepted only
with exact cross-binding of all required blocks, phases and current evidence. A session
bootstrap is never approval and triggers the re-review rule in SESSION_BOOTSTRAP.
Thus the first branch review cannot accidentally invalidate every core approval
merely because the old scanner requires a batch block, nor can a forged decision
label hide a real product rejection. Test both boundaries explicitly.

Select the first eligible core batch normally. After the core, select the first
READY dependency-satisfied unaccepted branch (display order only breaks ties).
If B58–60 are deferred but B61 untrained is ready, select B61. If B58 is deferred
and B59 is accepted, B60 can be selected when its real start gate passes. Do not
reorder or weaken a genuine dependency to do this.

B22, B23, final sealing, parent completion and GitHub closure require the complete
accepted set, including all conditional issues and their applicable ACs. OPEN
branches therefore prevent all-complete, but not independent branch development.
When no authorized eligible work remains, the builder emits a durable INCOMPLETE
checkpoint listing all 231 states, exact decision vector, failures, remaining
conditions, budget/capacity, and verified continuation pointers. An explicit
workflow rule terminates ABORT/incomplete, never COMPLETE. Resumption uses a
reviewed authenticated continuation with fresh current review, not a reset or
approval import from another run. A condition becoming true must trigger a new
decision review and actual implementation; deferred work is not silently dropped.

## Required implementation acceptance cases

- Valid same-batch selection followed by an ordinary source edit may regenerate
  its exact closure without a fabricated rejection; it cannot advance until
  current closure plus decision refresh are independently approved and atomically
  imported. Apply all paired positive/negative cases in RESUME_V2.
- All core current, B58–60 OPEN/DEFERRED, B61 needed with a permitted untrained
  model: exact decision reviews permit B61; no other issue becomes VERIFIED.
- B58 OPEN/DEFERRED, B59 actually accepted, B60 READY: select B60 without B58.
- B61 trained mode with missing/stale B59 or B60: refuse with no selection write.
- Missing/forged decision, wrong session/phase, altered model lineage, changed
  condition input, expired permission, unknown branch, duplicate entry, forged
  prior vector or omitted mandatory core: refuse without mutation.
- Previously accepted B61 becomes stale while selecting B60: require current
  revalidation and independent closure, even though B61 is later in display order.
- Failed/running branch evidence survives deferral; a new review must inspect it.
- Deferred branches keep ENT-2800/ENT-000 OPEN; B22/seal/final/GitHub closure refuse.
- All branches truly accepted: normal release path works; historical v1 still
  rejects any skipped prefix member. Parallel decision/selection and crash
  boundaries preserve atomicity under the existing shared writer protocol.

`check-design-contracts.mjs` checks the finite design's sets and transitions only.
It does not implement the runtime selector or attest real approvals/conditions.
