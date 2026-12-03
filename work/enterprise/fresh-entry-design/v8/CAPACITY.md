# v8 capacity contract — implementation proposal, not admission

## Current reservation and reconciliation

The aggregate ceiling remains **21,474,836,480 bytes (20 GiB)**. Current live
engineering reservation is **671,088,640 bytes (640 MiB)** and external exports
are **134,217,728 bytes (128 MiB)**, including transient overlap. No second full
engineering image. The startup v8 admission counted 17 retained roots including
v7: 20,641,316,864 +671,088,640 +134,217,728 =21,446,623,232 bytes, only
28,213,248 bytes below the limit. This is a point-in-time fact, not spare capacity
available to spend. `evidence-checks.json` remeasures that same enumerated set.

| Inherited statement | Current interpretation and required dispatch |
|---|---|
| 768 MiB engineering / 80 MiB exports in mission history, prospective design, native observations | Previous detached domains only; never rewrite observations. Current policy v2 is 640/128. Prior exports remain charged at verified retained allocation or outstanding reservation. |
| `capacityPolicies[1]` | Strict historical 768/80 schema. Keep tests; a refusal of 128 MiB under v1 is correct, not a current v2 defect. |
| `capacityPolicies[2]` | Current reservation policy, already present. Verify all live callers select it and bind policy digest. |
| `retention.mjs:capacityPolicy.engineeringLimit=768MiB` | Legacy exported policy; retain for historical readers. Never use implicitly for a current engineering admission or hash it as the sole v8 policy. |
| 80 MiB packed source, raw128/file32, central raw64, runtime raw64/packed16 | Object/parser limits, not the current aggregate export reservation. Preserve old formats. Chunked version must bind total and per-object bounds rather than silently enlarge old parsers. |
| 64 MiB native image / >16 MiB ENOSPC filler | Unchanged real assertion. Not an engineering domain size. |
| >=128 MiB free reserve, one runtime copy, 100 MiB clone admission | Unchanged. Verify measured next peak plus reserve before cloning; serialized nested fixtures, finally cleanup only owned quiescent copies. CoW is an optimization, not a fictional free-space credit. |
| 10 GiB historical / 8 GiB regular / 128 MiB exports / hot6 +working2 GiB | Regular targets after real archival and engineering detach, not simultaneous extra reservations. All other records still count. |
| 5,149 records and 8 MiB per record | Historical estimate, not whole-run quota or proven upper bound. Current workload uses all 236 occurrences and actual original prefix/release paths. |
| 44 GiB cold envelope | Maximum additional physical retained growth, not permission to increase active20. No compression ratio assumed. |
| Existing stage3: record cap >= entire hot domain, multiplied by remaining receipts | Correctly fails for current uncontrolled writers. Keep strict schema3 path. Only a new qualified quota profile can use smaller class bounds. |
| `occurrenceEnvelope` | Proposed numbers, not enforcement. Its existence may never authorize a forecast. |
| v6 r10 ~272 MiB files / 280,145,920 TAR bytes, peak666,030,080 | Authentic failed calibration. Exceeds current available working budget. Do not rerun its old layout or call lossless storage a calibration pass. |

The accompanying capacity reference inventory records exact current locations.
After approval, reconcile every live call site; historical evidence gets no text
rewrite. A current version dispatcher must not fall back to a legacy allowance.

## Finite enforced envelope

The retained v7 envelope may be adopted **only after** enforcement and measured
calibration. Add a new capacity descriptor version (schema4 with explicit
`enforcementProfile`), leaving schema2/3 validators unchanged. It binds exact
quota implementation/runtime hash, OS capability proof, live domain identities,
external ledger head/generation, limits, full calibration and source digest.
Do not accept caller booleans such as `quotaEnforced:true`.

| Class | Lifetime upper bound | Writer and admission |
|---|---:|---|
| New required execution payload | 128 MiB ×236 =29.5 GiB | One producing gate per occurrence, <=71 receipt claims; full prefix/release suites preserved. Raw/stdout/stderr/browser/failure output included. |
| Unique source/runtime payload | 8 GiB | Owner content store, hash-addressed immutable objects; changed source consumes new bytes. Existing equal content uses an exact reference, never an omitted proof. |
| Engine/provider/session/review records | 4 GiB | Actual engine and SDK writer containment; <=8 actual provider attempts per occurrence, <=16 MiB public phase/evidence per occurrence, all within the shared 4 GiB pool. Neither limit permits extra bytes. |
| Metadata/ledger/manifests/indexes | 1 GiB | Bounded incremental records and projections, transactionally claimed before append. Include failed intents, filenames, directories, allocation overhead and read-only observation logs. |
| Diagnosis/codec/transfer framing | 1.5 GiB | Separate reserved failure/transfer class; cannot extend successful payload allowance. |

Sum **44 GiB**, 1,888 provider attempts maximum, <=16,756 receipt claims as a
conservative ceiling (236×71). These are maxima, not a guarantee that future
business work or provider output fits. Lower real usage does not enlarge another
class automatically. An actual future overrun requires a new reviewed budget/
continuation; no skipped reviews or unlimited retry. Current profile is not
admitted until its real B00 measurement fits.

Charge allocated stored bytes, not just logical file size. For packed records,
reserve encoded length, block rounding and measured format/filesystem overhead;
for small files include inode/directory/name costs. Before publication, charge
the larger measured allocation or reserved bound. A bounded object-count limit
is required alongside bytes; derive it from the selected packing format and the
1 GiB metadata pool and record the exact value in the qualified profile. Hard
domain capacity supplies the final protection if metadata allocation cannot be
predicted. Compression savings count only after exact readback; raw fallback
must fit the same claim. Codec expansion and temporary duplicate bytes count in
peak admission. Unknown required evidence cannot be reclassified as disposable.

## Concrete write boundary

Implement within the next sealed TAKT distribution plus existing product storage
ports. Add an owner-only run quota journal outside model-writable source, chained
to the external capacity head. The central engine obtains an occurrence lease
from actual state/task/execution/stack/step/iteration before invoking any provider
or producing gate. No child receives central writer ownership or quota mutator
credentials. A narrow inherited pipe can request a typed byte/call claim; the
owner checks actual occurrence and remaining budget. EOF/unknown owner fences it.

Claims follow `RESERVED -> WRITING -> SEALED|FAILED|UNKNOWN`. Reserve worst-case
bytes and counts before append, create or spawn. Persist intent and external
head CAS before granting work. Settle only exact immutable readback. Same nonce
and bytes returns its prior claim; different bytes conflict. A crash conservatively
retains outstanding reservation; no successful admission from rolled-back ledger,
missing event, full-store write error or stale PID. Reconciliation needs the
actual recorded producer identities and complete quiescence, not elapsed time.

At-write mediation must cover engine events, phase files, provider SDK/session
files, reports, suite output, product CAS/index and exported records. SDK code
that writes directly must have a real dedicated hard-capped private domain;
stdout limits, `ulimit -f`, polling, or Node monkeypatches alone are insufficient.
Call limits count Phase1, Phase2 and every SDK/model retry, including failures,
not just user turns. Pre-reserve both phases and terminal diagnosis so Phase1
cannot consume all Phase2 space. Raw sessions and credentials stay private and
are never exported. If their retention/resume requirement fills the private
budget, stop admission with preserved state; never trim a session to fabricate
continuity. Allowlisted identity/settings/phase proof remains public evidence.

On this macOS route use inherited Seatbelt restrictions plus actual hard-capped
output/private domains (or an equivalently tested kernel boundary), inside the
already reserved regular8GiB. Proposed simultaneous suballocations: output128MiB,
scratch<=512MiB, private provider<=512MiB, failure reserve>=1MiB, with all remaining
CAS/source/central allocation included in the parent8GiB. These are not new outer
reservations. Every path and inherited write descriptor must belong to a class.
No write access to unconstrained parent/global/cold/export paths. Direct model,
shell, child and setsid output must hit the same hard boundary, including aliases.

Scratch is only explicitly enumerated disposable working state (e.g. DB/temp
materialization) and already-retained source/runtime reconstruction. Required
proof goes to the bounded output domain **as it is produced**. A suite whose
evidence is an arbitrary scratch tree must run that tree in the output quota or
be changed to stream required proof to it; post-hoc selection of convenient
files is prohibited. Known duplicate immutable blobs may be referenced only
after exact content comparison, with original paths/hash/length reconstructible.
Unexpected proof in scratch makes the attempt incomplete and fenced; preserve
the bounded scratch until a separately charged exact export or reviewed repair.
No cleanup may erase unclassified failure evidence to make the forecast fit.

The hard-domain boundary must survive guardian/engine death and setsid. Process
group cleanup has documented escape limitations; capacity safety cannot depend
on all writers staying in the group. Detached writers keep their domain reserved;
unknown liveness prevents cleanup and reuse. The operator must prove complete
quiescence before detaching or retiring it. Do not claim general cgroup/process
containment unavailable on this host. Required unsupported paths fail closed.

An isolated small test image may borrow <=72MiB within the existing128MiB exports
only after all current export/overlap commitments fit. No simultaneous runtime
copy/image/whole regression allocation. The live640MiB engine itself is immutable;
test target quota code in a bounded fixture, never retrofit this engine's limits.

## One producing gate, then exact readonly reuse

Extend execution-budget storage with a versioned `GateResult` journal. Key the
single producer slot by actual state/task/execution/run/stack/step/iteration;
the slot additionally binds current source/runtime/plan/suite definitions,
selection/conditional decision vector and requested command. A changed input
cannot create another free slot in the same occurrence.

Under the existing product writer transaction, claim once, persist RUNNING,
execute all required suites, persist exact success/failure receipts and output
manifests, then publish the terminal result reference. Caller-supplied random
IDs never provide an extra occurrence. Concurrent manual/post-report calls share
the slot: a live producer returns BUSY; a completed identical call validates the
exact result **without mutation or execution**. Source changed after production,
missing/modified output, failed result or UNKNOWN crash must fail; a new attempt
needs the next charged repair occurrence. Never reuse an old pass after a failure.

First-use session semantics remain strict: a model-phase CLI call cannot grant
itself an engine occurrence/session. If both authentic builder response phases
are not yet available, it returns NOT_READY; the post-report engine gate can be
the producer. Storage-level reuse tests do not relax public phase validation.
Review and final validation only read. Release generation uses its own charged
occurrence and the same quota port, not a second unbudgeted batch gate.

The retained source currently uses a random new gate claim in reserveBatchGate,
unbounded artifact directories in executeFresh and only4MiB combined stdio
enforcement. It also writes complete growing receipt/index projections through
product CAS. Convert required fresh paths to incremental bounded records or
charge their actual cumulative bytes. Keep historical readers and exact receipt
meanings. The new forecast reads authentic quota state; it must not simply
replace the old full-domain multiplier with128MiB constants.

## Calibration and archival transition

Full B00 must measure every suite plus shared CAS/source/private/provider/metadata
growth, unique and duplicate bytes, raw and packed totals, peak overlapping live
allocations, and minimum free space. Maximum single suite size is insufficient.
Read the exact chunked archive back; preserve symlink literals and verified
dependency targets without traversal. Unknown/nested retargeted links refuse.
Keep original tests/assertions and >=128MiB free before and during clone/test
operations; cleanup only after result preservation and positive ownership/
quiescence. Failed record/inventory still publishes original execution outcome.

After successful terminal engineering review/export/readback, take official
admission exclusion and prove the complete old producer set quiescent. Produce
a **new finite manifest**, not another execution of old archive.py: exact files
under old preparation/runs with dev/inode/logical+allocated sizes/raw hash,
transitive consumers, validated readonly lookup and eligibility reason. Preserve
old progress/plan/index/receipts, central authority, selection/review manifests
and both protected originals at their readable byte identities. Unproven
attempt7 producer closure is ineligible; do not invent retrospective containment.

Review that exact manifest before execution. Stream/pack or no-clobber rename
only admitted units; journal intent/result, fsync, independently read back every
raw hash, test every affected reader and remeasure. Lossless content-addressed
storage avoids recursive proof snapshots; lookup remains authenticated by the
original referencing hash. Ambiguous crashes retain exclusion and reservations.
Same-filesystem move frees **zero physical bytes**. Compression frees physical
space only after readback and removal of the proven redundant owned copy.

No files have been selected for retirement in this design. Enough eligible
payload to reach historical<=10GiB remains unconfirmed. Regular launch requires
both active20GiB and physical remaining growth+overlap+4GiB reserve to fit at that
time. The ~8GiB preparation subtree alone is insufficient; do not book it as a
credit. Retained v5/v6/v7/80MiB exports stay counted. Unknown old authority remains
unauthenticated history, but does not block implementing a distinct fresh project.
