# Same-batch regeneration — proposed fresh contract, revision 3

This is the BF-03 correction. New selection and current acceptance still require
current reviewed evidence. Resuming an already selected batch has a different,
strictly narrower purpose: regenerate evidence for that exact batch and its fixed
closure. It grants no current approval, branch activation change or advancement.
No product code or active workflow is enabled by this design document.

## Three distinct predicates

| Operation | Required proof | Result |
|---|---|---|
| SELECT_CURRENT | Current complete core/dependency/accepted-branch evidence, current independently approved decision vector, actual current writer and architecture envelope | Immutable entry E and one selected active batch |
| RESUME_REGENERATE | Authentic unchanged entry E, intact entry-era proofs, fixed closure, same semantics/mode/conditions, currently permitted execution, and only permitted implementation/test edits | Machine evidence candidate at new inputs I1; no approvals or advancement |
| ACCEPT_AND_ADVANCE | Complete latest I1 machine evidence plus actual current independent closure and decision-refresh review, atomically imported | Current acceptance; next selection may evaluate SELECT_CURRENT again |

The ordinary gate must never call SELECT_CURRENT as a prerequisite of
RESUME_REGENERATE. `--validate-only`, next-batch selection, release, final and
GitHub closure do not receive the regeneration capability. Stale evidence is
rejected there exactly as before. The scope covers mandatory-core batches as well
as B58–B61; fresh B00 authenticates its initialization commit as the empty entry.

## Entry E: immutable historical permission inside this fresh run

At a valid new selection, record exact project/state/run, selection occurrence,
architecture review and execution-envelope hash, plan bytes, semantic topology,
original issue/AC obligations, input manifest I0, runtime/upstream/bundle identities,
activeBatchId, ordered closure member IDs, branch mode and condition facts,
decision vector with reports, and all prerequisite receipt/approval references.
The closure is core prefix + original/mode-dependent prerequisites + every
previously accepted branch + active target. It may not shrink on resume. The
active target is addressed by ID, not assumed to be the last array member.

Authenticate E against the actual successful selection/initialization transaction
and real independent review occurrences. Verify its raw bytes, archived I0 plan,
original suite definitions, receipt/output hashes and original two-phase/session
bindings. Evaluate those proofs at I0; do not demand that I0 equals I1. This is
the distinction already embodied by historical `validateReviewedRun` versus
`validateLatest`, not permission to skip either proof's integrity checks.

Also inspect the complete later history in the current run. A later relevant
rejection, unknown-scope review, lost/changed output, unauthorized replacement,
failed/running attempt or another active selection cannot be hidden by E.
Authenticated ordinary refresh attempts form an append-only chain back to E;
their successful, unreviewed candidates do not erase E, and can themselves be
superseded by a further ordinary edit without manufacturing a rejection. Known
branch-only reviews use the typed scope rules in SELECTION_V2; arbitrary later
text cannot be ignored. This route never imports approvals from an old project
or previous run and never clears/recreates E or activeBatchId.

## Current execution authority and classification of changes

Before any product write or test process, the private gate re-resolves actual
central writer/session/phase, the same registered run, lock ownership, native
control approval, independently bound runtime and full current input manifest I1.
It checks current resource/cost reservation and current actor, data, model,
artifact, destination and purpose permissions. These are current checks, not
facts inferred from historical entry approval. Recheck at execution/publication
boundaries; revocation during execution stops further effects and retains failure.

The regular architecture review must bind an explicit execution envelope:
unchanged original requirements and topology, fixed control/validator/runner
boundary hashes, permitted implementation/test surfaces and runner capabilities,
and independently current runtime/provider/capacity policies. Ordinary edits to
implementation and tests within that envelope change the authored input digest,
make old receipts/decisions non-current, and are eligible for regeneration.
Current plan test definitions may evolve for the same issues if the strict
validator proves every original AC/required assertion remains represented and
the commands stay inside the approved runner capabilities. Validate old receipts
with their archived plan and new runs with the exact I1 plan; never relabel either.

The full changed-path list is recorded and checked. Changes to original ACs,
topology, closure membership, branch mode, condition facts, permissions, runtime,
control machinery or envelope are not ordinary stale evidence. Missing or unknown
classification is refusal, not permission. New authored files are still hashed;
only paths covered by the reviewed editable surface can qualify as ordinary
implementation changes. Nothing is hidden by a source/cache exclusion. A new
architecture/condition review is required for a changed envelope or decision;
it does not use this route to widen the fixed selection. No caller selects the
classification, historical cutoff, closure set or execution context.

The complete condition-fact vector must still agree with E at the semantic level:
need/no-need, model/artifact mode, rights, scope, resource requirements and budget
must be current and unchanged. A source digest change alone makes its old review
stale for acceptance, but does not itself change these facts. Decision predicates
depending on product results are remeasured in the new candidate; they are not
assumed true from I0. If current authorization or a start condition cannot be
established before executing an effectful suite, that suite cannot run. A changed
or unavailable condition routes to independent reassessment, never to synthetic
success, unauthorized training or a fabricated rejected-evidence recovery.

## Regeneration and review sequence

1. The builder calls the ordinary batch gate for the same active batch. If it
   requests post-report execution, both phases emit a REGENERATE_ACTIVE build
   request binding E and I1; the explicit pending-regeneration rule runs the gate
   and reaches review-foundation only on gate success, without claiming prior
   verification. A gate failure keeps build-foundation. The gate
   validates E and the current execution envelope/permissions above. No current
   I1 prerequisite approval is required yet. No later rejection may be present.
   Unchanged input retains the existing normal evidence-validation behavior.
2. Under the shared writer protocol, append a regeneration attempt that binds E,
   I0, I1, current plan/suites, fixed closure, old decision vector and current
   condition observations. Revalidate unchanged current member receipts and
   execute all stale members plus the active target. An I0→I1 source edit normally
   makes the whole closure stale. Preserve all old and failed attempts. Publish
   only a complete candidate; partial output cannot grant acceptance. Immutable E,
   activeBatchId and approval history remain intact, and old statuses are exposed
   as historical/stale, not current VERIFIED.
3. Build a typed `FRESH_REGENERATION_REVIEW` candidate containing the exact latest
   I1 receipts and proposed decision refresh for all four branches when present.
   Refresh preserves dispositions/mode and binds new source/receipt hashes; it is
   not permission to activate a previously deferred branch. Any needed semantic
   decision change leaves this candidate unaccepted and requires the normal
   separately scoped branch decision process.
4. In the ordinary independent review-foundation occurrence, examine every member
   and original AC at I1 and the entire refresh chain. Re-evaluate each branch
   decision against the new candidate receipts and current facts. This one
   occurrence may carry a precisely typed compound review: the existing exact
   product/closure attestations plus `enterprise-decision-refresh-attestation`,
   all cross-bound to the same candidate and each identical in its own Phase 1/2.
   This is the sole allowed compound product/decision form; an arbitrary mixture
   of branch-only and product blocks remains invalid.
5. A later actual builder imports the compound result atomically after checking
   latest inputs, outputs, facts, runtime, reviewer independence and no superseding
   rejection. Product approvals and the refreshed decision vector become current
   together, or neither does. The importer does not require the refreshed vector
   or new prerequisite approvals to be already imported: the independent review
   of those exact member receipts is their authority. It may then clear the active
   batch as the normal successful closure import does. Until this commit,
   next-batch selection remains blocked. Re-run SELECT_CURRENT afterward.

The refresh attestation has schemaVersion=1, purpose=FRESH_DECISION_REFRESH,
verdict, actual run/workflow/bundle/step/iteration/session, candidate hash, entry
hash, I0/I1 digests, old/new exact plan hashes, old vector hash, proposed new
vector hash, every branch ID/disposition/mode/condition-observation hash,
new dependency receipt hashes and unresolvedFindings. APPROVE requires unchanged
semantic decisions, no unresolved findings and the matching approved closure
for the complete fixed member set. For core-only regeneration with no established
branch vector, record the explicit empty vector and no invented branch decisions.
For a deferred/dependency-blocked branch whose dependencies remain unaccepted,
retain explicit missing-dependency markers rather than inventing receipts or
requiring those absent dependencies to complete the independent active branch.
The compound parser checks exact block cardinality and scope, not merely a label.

After source change but before review, a second resume is allowed only along the
same authenticated ordinary-refresh chain; it still cannot advance. A failed or
running attempt, tampered chain, changed conditions, new runtime or later rejection
fails this normal predicate. Existing typed rejected-evidence/crash recovery may
apply only on its own authenticated conditions. Never create a rejection to gain
access to that separate route. A crash during compound import uses the shared
atomic commit/projection recovery; neither half can become independently current.

## Wiring and budget

`selection.mjs` needs separately named internal validators for current entry and
same-batch regeneration. `verify.mjs` must invoke the latter before its stale-run
execution loop, without first invoking the former. Closure creation uses the
fixed E member set and current I1 definitions. Approval/closure validators and
supersession scans recognize the compound form and preserve individual AC checks;
the importer commits both projections in one transaction. Sealing/final checks
continue to use only complete current acceptance. Do not change historical v1.

This is the existing build→review pair, not a new mandatory occurrence. Initial
four branch-decision pairs remain in the 152-step nominal plan. Repeated edits,
rejected refreshes or semantic reassessments consume the 80-step repair reserve;
no unbudgeted retry. A compound review always returns to the builder for atomic
import. If it is the last build batch, one of the four reserved handoff occurrences
imports it and takes the explicit all-build-batches-accepted transition to release;
it does not rerun an already completed batch or create a false pending selection.
The 236-step cap and 5,149-record forecast are retained as
reviewed proposals, not guarantees: record the extra refresh manifest bytes in
the per-attempt whole-run capacity forecast and refuse inadequate reservations.

## Required paired tests

The design model and later actual-authority tests must exercise a full transition:
valid B61 selection at I0 → ordinary authored edit to I1 → same-batch regeneration
allowed → I1 complete candidate, still no advancement → exact compound independent
review and atomic import → current acceptance/next eligible selection allowed.
Also test a second ordinary edit before review, core-only and fresh-B00 cases.

Negative cases: next selection before review; forged/changed E; altered closure,
plan topology or required AC; changed mode/permission/facts/runtime; unknown edit;
superseding rejection; latest failed/running output; source change during execution
or import; missing member; stale/mixed-phase refresh; closure-only/decision-only
half import. Each refuses the disallowed operation, with preflight no-write and
post-admission failure retention. Source remains in the input digest throughout.
