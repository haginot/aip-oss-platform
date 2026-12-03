# Stage-aware capacity, retention and quiescent transition

Proposed engineering contract. No archival mutation is performed by this design.
The active aggregate ceiling is exactly 21,474,836,480 bytes (20 GiB).
Same-filesystem movement never creates physical free space.

## Measured starting point and reservations

The three legacy roots were remeasured with `/usr/bin/du -skx`:
`/Users/haginota/.takt` = 824,140 KiB; protected old project `.takt` = 596 KiB;
its `evidence/enterprise` = 19,231,812 KiB. Sum = 20,537,905,152 bytes.
The v6 operator's 04:53:11 admission includes more retained roots and reports
20,578,181,120 retained + 805,306,368 live engineering + 83,886,080 exports =
21,467,373,568 bytes, leaving 7,462,912 bytes unreserved. Its counted root list
is authoritative evidence of that measurement, not proof there can be no new
allocations. Reconcile every active domain/export before subsequent admission.

The export ceiling during THIS engineering run is 80 MiB, not the prospective
128 MiB regular-run policy. The v6 04:55:52 export observation is 483,328 allocated
bytes outside the active image and 83,402,752 export bytes remaining. It states
no external images remain. That reserve may temporarily lend 72 MiB to one host
test image only when all concurrent export allocations fit the same reserve.
Do not add a new reservation or concurrently provision another 768 MiB volume.

Regular target, after checked archival and engineering detachment: historical
active <=10 GiB, one hard-capped regular domain <=8 GiB, bounded export <=128 MiB,
plus all separately counted active overhead. Without engineering this target is
18.125 GiB; with a separately authorized 768 MiB reservation it would be 18.875
GiB, but overlap is not authorized here. Every byte outside those domains is
either explicitly counted active or an independently verified cold object.
Unknown classification fails admission. No guessed physical-reclamation credit.

## Ledger contract to implement

Replace the forced-three-mount descriptor with a versioned stage-aware descriptor:
ENGINEERING, DETACHED_HANDOFF or REGULAR. Each live physical domain has canonical
mount/device/volume identity, verified hard cap, owner operation and reserved
bytes. Suballocations (export spool/test image/scratch) have parent reservation
IDs and exclusive leases. Count the parent capacity once; reject duplicate,
overlapping or oversubscribed suballocations. A retired engineering reservation
requires proof of process quiescence, export readback and actual detached domain,
not simply setting its size to zero. The regular hot mount still requires real
statfs and matching project device; a normal directory is not a hard cap.

Maintain one external, owned, durably locked reservation ledger across the
operator transition, never in old project progress or central state. Its sole
writer validates current domain inventory and exact expected ledger generation,
then appends reservation/retirement records with fsync/no-clobber/CAS semantics.
On a lost acknowledgement, read and match the operation nonce before retry;
never double-admit. An unresolved reservation continues to count at full cap.
Unknown writer, stale/reused identity or a differing ledger generation refuses.
Model/gate readers receive read-only facts, never ledger-owner credentials.

For each operation use:

`active = allocated retained hot roots outside domains + sum(live hard capacities)
          + sum(external reserved exports not already inside those capacities)`.

Also validate available physical space against outstanding allocations, the
entire remaining cold-growth forecast, next copy/rollback peak and physical
failure reserve. Measure allocated blocks and logical sizes; avoid counting
symlink aliases twice. Conservative overcount is safe but must be explained.
Ledger admission applies before prepare, task launch, init, each suite/closure,
review/import, release, export and new archival operation. Read-only final
validation never takes a writer lock or alters this ledger.

## Whole-run forecast and safe storage

5,149 is a retained lower-bound workload estimate, not a valid universal maximum.
It came from 2,346 prefix executions +71 release +2,720 repair +12 control/pending
records. Release retries and additional in-phase gate calls need explicit
accounting; the current constant `remainingRecords=5149` is insufficient.
Derive future gate/suite/receipt counts from the actual remaining 236-occurrence
graph and recorded consumed attempts. Bound extra gate calls per occurrence
with a separately counted allowance; no invisible unlimited loop. Reserve
every applicable independent review and terminal checkpoint. Conservative
`remaining occurrences * maximum receipts per allowed gate * allowed gates`
is acceptable if it actually fits; it is not a reason to skip obligations.

The forecast uses classes of records (source/runtime blob, metadata, suite raw
output, browser artifacts, central provider/gate log, review and failure), not
a single mean. Current sample of 20 historical run directories had maximum
215,203,840 bytes and median 30,070,784; multiplying the old lower bound by that
median already exceeds available capacity. Lossless runtime compression and
one-copy fixtures help, but do not prove full 231-item feasibility.

Engineering calibration must run actual proposed B00 definitions in an isolated
non-enterprise calibration context. Save exact input/runtime/command/suite/exit
and raw file-completeness inventories; measure retained and peak allocation.
Derive conservative enforceable per-class caps including failure/retry and
browser outputs. A JSON `status:passed` plus an arbitrary file list cannot count
as calibration. Other not-yet-implemented suites receive explicit conservative
reservations, checked/recalibrated before their selection; no claim they ran.
No formal B00 acceptance is needed for these engineering measurements.

The prior additional-cold envelope (<=44 GiB, physical free reserve >=4 GiB) may
remain as a proposed physical feasibility limit; it does not increase 20 GiB
active capacity. Separate existing cold bytes from additional growth. Before
launch prove the calculated envelope fits actual physical storage and the next
operation; before each gate update remaining counts and peaks. The old 8 MiB per
record target is not a measured guarantee and must not be accepted without proof.

Store immutable blobs once by raw SHA256 with optional lossless compression,
compressed hash, raw length and independently checked readback. Occurrence
manifests remain distinct even when payload bytes deduplicate. Keep current
receipts, source references, decisions, failed attempts and central authority
readable. Never recursively copy old preparation or runs into a new project.
The inherited 33,473,579-byte raw patch already has a 5,755,724-byte lossless
representation; do not expand and embed it in each next proof. Use an explicit
historical-output registry with content hashes and no execution authority;
unknown added authored files still invalidate current source. Do not hide code
under a broad `evidence/` exclusion.

Preserve raw stdout and all required artifacts before owned-copy cleanup. Hard
capacity and stream limits must retain a failure diagnosis and mark incomplete
output as incomplete; truncated output is never a passing receipt. Reserve
failure/checkpoint space before work. At a high-water threshold, checkpoint and
perform the reviewed retention transition before exhaustion; never quietly stop
at reserve or discard failed attempts. A scope whose provable forecast does not
fit stays launch-blocked until the same mission has a reviewed feasible allocation.

## Quiescent archival operation

The old archive is read-only. Its `inventory.sha256` is
`4b8367b96c3f5a85886b063c7fc59fc848babdf6e61b382b0a8337b1ea00d747`.
This step checked that inventory hash and the old plan/progress/index/selection
anchor hashes. It did not rescan all cold payloads or authenticate missing history.
`archive.py` was read in full: even verify/locate opens `archive.lock`, so do NOT
invoke it or reuse its old selected()/one-shot operation for this transition.

Operator execution after independent review:

1. Hold new-admission exclusion outside the old project. Establish complete
   current worker/provider/gate/preparation-producer identity and group closure,
   including attempt 7; terminal metadata or a process-name grep is insufficient.
   Unknown producer means that unit remains ineligible. Retain exact observation
   and failures; no retroactive producer-containment claim.
2. Enumerate only exact immutable heavy files/units under the old
   `evidence/enterprise/preparation/` and `runs/`, with dev/inode/type/length/hash,
   allocation, consumer and transitive authority references. The observed attempt
   7 source-provenance subtree is 8,401,809,408 allocated bytes, including
   8,278,683,648 in nested project evidence. This identifies candidates, NOT
   eligibility. At least 9,800,486,912 old-baseline bytes must leave the active
   set to meet the <=10 GiB target; do not pretend attempt 7 alone suffices.
3. Exclude both protected originals and every old plan/progress/index/receipt,
   selection/approval manifest, central record and mutable writer target. Compute
   reference safety before movement. Referenced immutable payload can relocate
   only when its strict reader supports the exact read port; other units stay.
4. Publish a new durable operation manifest while exclusion is held. For each
   approved unit use no-clobber movement or bounded copy+verified removal as
   separately permitted; journal intent/result. Independent reader hashes every
   destination file and verifies original raw bytes, lengths and path mapping.
   Until readback/commit, count both source and destination allocation. Preserve
   full rollback/overlap peak; never recursively duplicate 8/6.4 GiB trees.
5. Publish one verified relocation map and retain the original authority anchors.
   The external read-only adapter takes original path + expected raw hash +
   authenticated map, rejects traversal/aliases/missing/duplicates/corruption,
   and returns exact bytes. Connect all affected historical consumers or leave
   their payload hot; do not edit old project config to activate the adapter.
   Strict historical validators retain their original failures as well as passes.
6. Remeasure active and physical space and check lookup from an independent
   session. Only then retire the active allocation credit. On crash keep
   admission excluded, identify exact source/destination inode and journal
   before finishing or rolling back that operation. No time-based stale cleanup.

Both protected originals and historical authority must remain independently
readable after detachment. The exact additional eligible file list, producer
quiescence and final physical forecast are not yet established; they are live
operator admission guards, not an excuse to require old missing approval forever.

## Required tests and transition outputs

Test same-device suballocation vs duplicate device, concurrent reservations,
retired-engineering proof, changed cap/mount identity, lost ledger acknowledgement,
insufficient rollback/failure space, unsupported suite cap and changed calibration.
Use real small filesystems for ENOSPC and cleanup as QUALIFICATION.md specifies.
Do not fill the active engineering volume. Test lost/partial copy, exact raw
readback, corrupt map and reader refusal; no simulated test may assert real
operator archival or actual training occurred.

Implementation must deliver: (a) executable inspect/calibration/ledger checks;
(b) a reviewed narrow archival operation generator and read-only lookup;
(c) bounded portable source/authority export with independent verification;
(d) prepare/launch that work after source detachment; and (e) a reproducible
operator runbook listing exact commands, required live guards and observed
results. No new live mount or old-state mutation is authorized by this document
alone. The separate reviewer decides the protocol before operator execution.
