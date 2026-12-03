# Session bootstrap and post-report gates — proposed revision 2

This corrects BF-01 from the first independent engineering review. It is a
next-regular-workflow contract, not an authorization or a live runtime change.

## Observed ordering

In the selected 0.71.0 distribution, `StepExecutor.runNormalStep` executes Phase 1,
records its completed response, then calls `updatePersonaSession` (lines 1224–25).
`applyPostExecutionPhases` subsequently runs report Phase 2 and status evaluation.
`WorkflowRunLoop` emits step completion before `resolveCommandGateTransition`;
that function skips command gates only for `commandGates === 'skip'` and otherwise
runs them before accepting the transition. A step-complete event alone therefore
does not prove a successful command gate. `context.mjs` currently reads the real
session store and rejects a missing session; it also hashes the store file, which
can be absent. The present reader must not be used as if optional session lookup
already handled that absent-file case.

## Non-authorizing session occurrence

Implement a read-only bootstrap inspection result distinct from currentContext's
authorizing result. It validates registration, current central run, exact step,
frozen compiled capability, runtime and source bindings, then returns either
SESSION_PRESENT or SESSION_NOT_YET_PERSISTED. ENOENT is permissible only for that
specific session-store path in a genuinely first occurrence of the role in the
current fresh run. Corrupt stores, foreign keys, ambiguous registration, mismatched
runtime, permissions errors and unexplained session disappearance are refusals,
not bootstrap eligibility. No optional-context object may reach a writer/importer.
Use the installed session-key builder including provider/model and effective MCP
identity; do not construct a shorter lookup key when the actual session has one.

When `review-architecture`, `review-foundation` or `final-audit` first lacks its
persisted session, Phase 1 performs no approval. It emits a single typed
`enterprise-session-bootstrap` block: schemaVersion=1,
purpose=SESSION_BOOTSTRAP_ONLY, verdict=NOT_REVIEWED, actual project/state/run,
workflow/bundle, step/iteration/sessionKey, source/runtime digests and
reason=FIRST_SESSION_NOT_PERSISTED. It contains no providerSessionId and no
architecture/batch/branch/final attestation. Phase 2 repeats that same block and
explicitly states that a substantive review remains required. This is a normal
completed provider response, not a provider `blocked` error requiring user input.

The explicit workflow bootstrap rule returns to the **same reviewer step** with
`command_gates: skip`. TAKT alone persists the real session after Phase 1. The
next occurrence must resolve that session from the real store, verify its source
in the preceding bootstrap response/engine records, and carry out a fresh full
review of current bytes. A successful bootstrap is never imported as approval.
The substantive occurrence still requires identical complete attestation objects
in its own Phase 1 and Phase 2 and the exact real session in both. No comparison
is made by stitching Phase 1 of bootstrap to Phase 2 of substantive review.

If the next attempt still has no session, or the provider resumes a different
session, approval fails closed. An authenticated engine reset/fallback may require
a new non-authorizing bootstrap and substantive review, charged to repair budget;
it cannot be hidden by the model or excused from phase/session checks. A pending
bootstrap after any earlier approval invalidates its use until the subsequent
complete current review. Validators recognize the typed bootstrap only for this
transition; any unstructured or unknown-scope occurrence still invalidates prior
approval. Session fallback, compaction/reset and provider changes require exact
engine provenance; a stale store entry alone is not proof of the executing session.

## First builder and dispatch

The first `build-foundation` Phase 1 uses read-only inspection. For a truly empty
project with the current architecture review ready, it emits
`enterprise-build-request`, schemaVersion=1, operation=INITIALIZE_FRESH_PENDING,
project/state/run/step/iteration, exact input/bundle/runtime and architecture-review
references. It asserts **neither B00 success nor any accepted issue** and writes
no enterprise state. It can omit session ID only in this non-authorizing request.
Phase 2 repeats the request. The explicit initialization-pending workflow rule
returns to build-foundation, **without** command_gates: skip. The post-report
`verify.mjs batch` dispatcher is the only workflow entry for initial publication.

The dispatcher reads the actual current compiled rule, matching Phase 1/2 request,
completed provider response and newly persisted builder session. All normal fresh
preflight and architecture checks apply; the request is intent, never authority.
It privately calls the initializer only for the genuine empty state, then runs
all B00 suites. Any refusal before admission preserves zero-write guarantees;
failure after admission preserves the failed attempt and recoverable fence.
An existing project, even with a forged pending request, never enters fresh init.

After gate success, the next builder occurrence reads its actual B00 receipt and
logs. It may report a verified candidate and choose the ordinary review rule;
that rule also runs the normal gate. The independent reviewer selects the exact
latest completed gate candidate, including gates completed after the builder's
report, and verifies it directly. It never treats the builder's pending report as
a receipt. This extra builder occurrence is budgeted. After gate failure TAKT
keeps the builder step; distinguish exact interrupted-attempt recovery from fresh
initialization, preserving failed evidence. Never repeatedly send pending init
against an already committed B00. Repair/source-change and stale architecture
paths retain the existing refusal and re-review requirements.

Normal batch success, pending initialization, branch decision proposal and repair
are disjoint dispatch operations. A branch-only proposal uses skip and cannot run
the batch gate, move activeBatchId, initialize B00 or grant acceptance.

## Required executable verification after implementation

Using the candidate 0.71.0 compiler **and an actual officially registered central
worker**, start with no reviewer/builder session entries. Assert the event order:

1. Design completes; architecture-review bootstrap Phase 1 has no stored ID and
   grants no approval; TAKT persists its real ID; Phase 2 remains NOT_REVIEWED.
2. Self-transition; substantive architecture Phase 1/2 and completed occurrence
   bind the same real session and current inputs; only then may builder run.
3. Builder pending Phase 1/2 claim no tests; session persistence precedes gate;
   dispatcher publishes B00 once and runs suites before the next step proceeds.
4. Next builder inspects B00; first batch reviewer bootstraps similarly, then its
   substantive occurrence reviews exact B00/closure; import permits B01 only then.
5. First final auditor also bootstraps with its pure final gate skipped, then
   rechecks the immutable seal in a substantive occurrence before its normal gate.

Adversarial cases: crafted pending block in another step, session-store ENOENT on
an old occurrence, Phase 2-only approval, mixed occurrences, altered session after
Phase 1, source edits between occurrences, gate failure following step completion,
accidental skip on pending init, and init attempted from repair. All must refuse.
These are implementation obligations, not results of this design iteration.
