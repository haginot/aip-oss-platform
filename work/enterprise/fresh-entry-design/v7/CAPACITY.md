# v7 capacity and retention contract proposal

## Reconciliation of inherited numbers

All values below are bytes or binary MiB/GiB. The hard active limit remains
21,474,836,480 bytes. `capacity-references.json` records the inherited authored
locations to dispatch/update in implementation. Historic evidence stays exact.

| Inherited statement / implementation | v7 disposition |
|---|---|
| Mission's initial 768 MiB engineering; v3/v5/prospective designs and observations | Historical reservation, replaced **only after** that domain's verified detach. This run is 640 MiB (671,088,640) hard reserved. Do not alter old observed capacities. |
| prospective/CAPACITY says THIS run exports 80 MiB; ledger schema 1; host-qualification caps 80 | Previous engineering contract. New schema 2 ledger policy binds 128 MiB (134,217,728) current export reservation. Schema 1 still verifies 768/80 historic operations. |
| Retired exports charged at their original full reservation by schema 1 | Retain until independently checked settlement; schema 2 may charge their measured retained allocation only after producer quiescence, immutable exact manifest/readback and external ledger-head commit. No automatic cold classification. Old 80 MiB records never disappear. |
| engineering-export limit 80 MiB; portable-source packed 80/raw128/file32; central artifact raw64 | Object/parser limits, **not** aggregate reservation. Keep bounded streaming/readers and publish versioned chunk manifests if these object limits are exceeded. Increasing an export reservation does not silently enlarge parsers. |
| calibration raw files64, JSON128, compressed16 MiB | Incompatible with observed r10. Preserve old parser; new format must stream exact chunks and bound total raw/stored bytes against admitted quotas. Do not simply relabel r10 as passed. |
| Runtime record raw64/packed16 MiB; native 64 MiB test image; >16 MiB filler | Retained, distinct limits. No change to original strict native ENOSPC assertions. |
| 128 MiB free reserve, one ~89 MiB runtime copy, 100 MiB copy admission | Retained. Require >=128 MiB + measured next copy/peak before start; >=128 MiB throughout. No nested parallel runtime clones. |
| historical<=10 GiB, regular hard domain<=8 GiB, exports<=128 MiB, hot high-water6 / working reserve2 GiB | Retained regular targets, only after actual archival and this run's detach; no concurrent engineering allowance. Other retained bytes still count. |
| 5,149 occurrences, 8 MiB/record, 44 GiB cold | 5,149 was a lower-bound estimate, never a lifetime upper bound; 8 MiB was unqualified. 44 GiB is maximum **additional physical cold growth**, not an expansion of active20. Replace arithmetic with enforced class budgets below. |
| Current stage3 record bound>=hot domain ×remaining occurrences×gates×receipts | Correctly conservative for current unenforced writers, but infeasible. It stays blocking until real finer quotas and matching class forecast are qualified. |
| Old archive's 30 GiB free admission | Historical procedure, not rerun. New transition must cover its measured overlap, remaining cold growth and >=4 GiB physical reserve; no paper free-space credit. |

The operator's exact startup admission (08:53:54Z) counts 16 retained roots,
including v5 and v6: retained 20,632,612,864 +640 MiB +128 MiB =21,437,919,232,
headroom **36,917,248 bytes**. This is a timestamped observation, not a permanent
lease or permission to allocate the difference. The actual mounted filesystem
observed in runtime-checks.json is 671,047,680 bytes. Keep reserved capacity at
671,088,640. Independently remeasure the same roots and any new retained paths
before each operator admission. Never remove v6's retained export from the sum.

## Ledger freshness, stages and peak accounting

Schema 2 uses a policy digest, immutable operation chain, exact previous head,
canonical dev/inode/mount identity and an owner-only monotonic head outside the
rewritable project/ledger projection. Model/gates read only. CAS the head under
the external owner lock; a valid but old copy of the **entire** ledger plus
objects must not roll reservations back. Same operation nonce/exact bytes is
idempotent; changed bytes conflict. Crash between object/journal/head/projection
keeps full outstanding reservation and is reconciled by exact operation proof.

Stages ENGINEERING → DETACHED_HANDOFF → REGULAR remain. Retirement requires
complete recorded producer/descendant quiescence, immutable export readback and
actual detach; a dead/reused PID alone is not a complete producer set. Retained
external bytes remain charged separately after domain retirement. Settlement
from reserved to retained is a new audited transaction, not a status flag.
Suballocations count inside their parent once, including temporary host images,
compression spools and failure reserve. Reject aliases, double-counted physical
domains, oversubscription and unclassified paths. An ordinary folder is no quota.

At every stage:

`active = retained allocated bytes outside live domains + full live hard
reservations + remaining bounded external export commitments <=20 GiB`.

Do not double count bytes already covered by a full export reservation. Upon
settlement replace it with verified retained allocation and any still-live
commitment. Also reserve physical **overlap** for copy/pack/readback/rollback,
live sparse capacity not yet allocated, all future retained growth and >=4 GiB
free. APFS rename on one filesystem yields zero physical gain. Keep both logical
and allocated byte measurements; report compression gains only after readback.

## Enforceable whole-run envelope to qualify

The implementation must provide real quotas for artifacts, central/provider
records and metadata, not only the existing combined stdout/stderr 4 MiB limit
or a periodic statfs poll. The following finite envelope is proposed for
independent review and **must pass full calibration before admission**:

| Class | Lifetime reservation | Enforcement |
|---|---|---|
| Newly retained execution payloads | <=128 MiB per occurrence ×236 =29.5 GiB | One producing gate transaction per occurrence, <=71 exact receipt claims within it; include all stdout, stderr, browser/raw artifacts, suite failures and per-attempt evidence. Atomic byte claims at the write/ingest boundary; immutable content references for identical prior bytes. |
| Unique authored source/runtime objects | <=8 GiB lifetime | Content-addressed immutable chunks, exact source manifests and dependency references; reserve new bytes before publication; no recursive prior evidence in source snapshots. |
| Engine/provider/phase/review evidence | <=4 GiB lifetime | Actual engine adapter bounds calls, output streams and durable append bytes, including retry/failure. Proposed <=8 provider calls/occurrence, <=16 MiB public evidence/occurrence, with the balance reserved for engine history. Actual session policy is recorded. |
| Index/ledger/manifest/exception overhead | <=1 GiB lifetime | Incremental event records and bounded canonical projections, no growing complete-history copy per change. Check operation-count and byte budgets together. |
| Overrun diagnosis and transfer overhead | <=1.5 GiB lifetime | Pre-reserved failure/checkpoint records and codec framing; never used as silent extra successful payload allowance. |

Sum <=44 GiB additional physical retained growth, with no assumed compression
ratio. This is a proposed enforced ceiling, **not a measured fit or claim every
future suite fits**. Compression can save bytes; its worst-case expansion must
fit framing reserve or choose raw codec. The 236 budget includes all failed
attempts. Read-only observations do not create unlimited durable logs outside
these classes. Repeated manual gates cannot bypass engine occurrence accounting.

The single producing gate claim is durable. An identical manual invocation and
post-report gate may read/validate the same completed result, but must not execute
it twice or consume a second unbudgeted receipt set. A changed request/input or
failed attempt needs the next charged repair occurrence; never reuse its prior
success. The original full-prefix suites still run in that one producing claim.

Raw live working copies can exceed retained new content due to known repeated
source/runtime blobs. A prospective regular adapter may use a <=512 MiB hard
scratch subdomain and <=512 MiB private provider/session subdomain within the
8 GiB aggregate reservation, plus bounded storage for current CAS/authority.
The engine/gate sandbox permits writes only to admitted scratch/output/private
paths; accepted outputs go through the quota-controlled store. Direct arbitrary
artifact writes outside that store are denied; many-small-file and incompressible
tests must prove the aggregate limit. All produced unique failure bytes count
too. Do not claim a smaller quota if uncontrolled descendants can still write
the whole 8 GiB domain. Unknown required containment capability blocks that path.

The larger scratch allowance covers only explicitly owned disposable execution
materializations and previously retained immutable bytes. It is not permission
to produce 512MiB of new proof and discard everything beyond128MiB. Every writable
path that can produce required new proof must be covered by the128MiB enforced
output allocation or an already charged content object; otherwise admission
refuses and the proposed44GiB arithmetic is invalid.

Retain partial output plus a typed incomplete failure on overflow; no truncated
receipt passes. Reject the next operation before it consumes the failure reserve.
Private credentials/raw provider sessions stay in the owned private domain and
are never exported; retain allowlisted proof and necessary session identity,
then cleanup only after actual producer quiescence. If the supported provider
cannot remain within the private lifetime reservation, require an authenticated
checkpoint/continuation before exhaustion. Never edit/reset a session as proof.

Full B00 calibration must measure complete retained unique bytes, raw bytes,
duplicate references, peak scratch, private/provider growth and compression
overlap; the current maximum of each suite's directory is insufficient. The
observed r10 peak total domain usage 666,030,080 already exceeds this run's
640 MiB hard domain before preserving a 128 MiB reserve. Reduce live duplication
and stream/settle completed owned fixtures; do not rerun that layout here.
Qualification and all runtime copies are serial. Later new business suite
classes must fit this envelope and be recalibrated before selection; otherwise
retain the issue as blocked and return for explicit architecture/budget repair.

## Calibration storage and known dependency links

r10 retains 280,145,920 exact TAR bytes and a reproducible original 65,455,713-byte
gzip, now losslessly stored in 34,874,181 zstd bytes. The original failure and
all original bindings remain. `operator-read-r10-zstd.py` was executed read-only:
both raw TAR and exact original gzip hashes matched; no extraction occurred.

New calibration format: bounded chunk objects plus an ordered manifest of
original relative path/type/mode/length/hash, chunk offsets, codec and stored
hash. Stream reads/writes with an admitted overlap peak. Keep per-suite execution
record/stdout/stderr **before** any inventory failure. Reconstruct original
bytes through a read-only port, not a giant base64 JSON document. Validate the
entire manifest, duplicate/traversal limits and decompression length before use.

Keep the strict general `snapshot` unchanged. For calibration-owned dependency
links only, use an explicit link manifest derived from the prepared dependency
recipe: exact logical path, literal target, canonical target and target runtime/
dependency digest. Nested test workspace node_modules links are permitted only
when generated by the known fixture recipe and matched to that exact target.
Record links without traversing, and include them in the no-mutation comparison.
Reject unknown links, retargeting, escape, target-content changes or special
files. Never follow r10's archived absolute links. Delete only the owned working
tree after complete lossless readback and identity-proven process quiescence;
failure to preserve leaves it fenced and charged.

## Concrete archival transition; deployment guard

The previous procedure at `20261110-protected.h32dnYws` was read in full and its
inventory/anchors checked. Do not run its one-shot selectors or even its
lock-writing locate command. New archival is not approved merely by that history.

After engineering export/detach, the operator holds admission exclusion for
the exact old project and its producer set. Enumerate exact immutable payload
files under old `evidence/enterprise/preparation/` and `runs/`, starting with
the observed preparation attempt7 source-provenance duplicates and old run
payloads. Emit a **new** finite candidate manifest: dev/inode/allocated+logical
bytes/raw hashes, producer closure, all transitive consumers, and exclusion
reason per ineligible file. No recursive copy of those trees.

Keep old progress, plan, index, receipts, selection/approval manifests, central
receipts and both protected originals at their original readable bytes/paths.
Referenced immutable bulk payloads can move only once every affected reader
has a verified exact lookup; otherwise leave them active. Unknown producer
coverage, notably historic attempt7, means that unit is ineligible. Do not
retrospectively claim complete containment. A process-name scan is insufficient.

Select only independently reviewed eligible files until measured historical
active<=10 GiB **and** the complete active sum permits the 8 GiB regular domain,
128 MiB export and other retained allocations. The original three-root baseline
alone needs 9,800,486,912 bytes to leave active; its 8,401,809,408-byte attempt7
subtree alone is insufficient even if eligible. Actual eligibility and enough
additional run payloads remain UNCONFIRMED; no launch credit is booked now.

Move exact units no-clobber on the same filesystem or bounded stream-copy when
required, recording intent/result with fsync and exact rollback identity.
Independently read back every raw hash, preserve the original-path lookup map
in the trusted external anchor, test consumers and remeasure before active
settlement. At an ambiguous boundary retain exclusion and count unresolved
source/destination reservation conservatively. A crash never authorizes bulk
rollback above20 or deletion by path alone. This is the narrow operation to
present for operator execution after review, not a command to mutate old state
in this design step. Insufficient eligible bytes keeps deployment blocked,
without making missing historical approval a prerequisite for development.
