# v8 qualification and regular-launch handoff

This file is a design contract, **not a READY host request**. All previous I4,
V7_I3 and detached-mount requests are historical. No host test is requested by
this design step. The independent design reviewer must explicitly decide this
route before implementation.

## Rechecked observations and their limits

`source-proof-audit.json` re-executes the retained full-byte auditor: all 21 v5
index proofs match; all 26 r5 archive files are read back without extraction;
the complete r3 gzip decodes to its declared original bytes. Raw TAPs were read.
`evidence-checks.json` independently verifies the v6 supplemental index, v6/v7
terminal archives and v7 compressed/raw patch. No archived absolute link is
followed. Current source differences from the old test input manifests remain
explicit in the audit. These are historical observations, never current approval.

| Observation | Exact meaning |
|---|---|
| v5 full capacity r3 | 1 pass/0 fail/0 skip; real 67,067,904-byte filesystem, 45,088,768 filler bytes (>16MiB), ENOSPC, failed run and subsequent completed recovery |
| v5 full HTTP r2 | Failed original >16MiB assertion at12,582,912 filler bytes. Remains FAILED. |
| v5 isolated capacity | Separate success at56,623,104 bytes; did not repair or pass r2 |
| v5 all-native r4 | 26 pass/0 fail/3 skip, with four concurrent source changes; not frozen qualification |
| v5 real-provider r5 | 1 pass/0 fail/0 skip, then-current514 inputs unchanged; actual HTTP/central worker, two phases, exit0 tool, source/authority EPERM, no owner keys |
| r5 session settings | Session01a1d32e-bbb0-7cf1-b44f-3d863d69c6c5, Astra/high, allowlisted serviceTier ultrafast; not latency or server-selection guarantee |
| v6 external volume/legacy HTTP | 9/9 and1/1 respectively; supplemental original behavior, not replacement of r4 skips |
| v6 r10 calibration | Failed; stored large exact output is not a passing calibration |
| v7 terminal | Failed after provider usage-limit report in implement-entry iteration3; no independent implementation review or enterprise acceptance |

r3 raw SHA256: `fc0e17230cb3cdbd108cb4596150e50ea3fa06fcf54fd38b107e68f8ac04a238`.
r3 TAP: `7393deda6cf0217af8d0781d173c96ef9a217b7a630ded4f879025321d96ec79`.
r5 archive: `da0a17d77644020e61d7678c2d8f258e5e1993ed3ccdc91106f46f553cfdf0a0`.
r5 TAP: `472bb9b72d8238dcbccbca2b982aefaedbe2d979d29b7c31c8a3724f3ff4fedf`.
v7 raw patch: `bd1cda27863f177d69db9b8f188ac78252b5555f89508a9c3805819fe73536a3`.
v7 central archive: `8e55b6b904b74db4cfe7946deb6974fb4efdf331ee17334913d2369cb4623a30`.

The B3 native-control independent review was read as historical scope-limited
approval of its fixture repair, with its explicit unproven host conditions. It
does not approve current fresh entry, quota changes or 231 business Issues.

## Exact supplemental coverage rule

Retain the strict historical TAP parser. Current qualification may compose only
these exact mappings, retaining original SKIP and supplemental PASS separately:

| Original case | Permitted complementary proof |
|---|---|
| `fresh-runtime.test.mjs`: fresh runtime retains full HTTP crash history and exceeds16MiB filler in a real64MiB filesystem | The same full fresh fixture, current source/runtime, external small owned image |
| `http.test.mjs`: real64MiB filesystem capacity refusal through HTTP gate | The same original legacy body; only recorded import/fixture-path relocation, independently verified legacy runtime |
| `volume.test.mjs`: real owned image detaches even when the callback throws | The same exact volume test/helper on an external small owned image |

Use `COVERED_BY_EXACT_SUPPLEMENTAL_PROOF`, never rewrite SKIP as PASS. Require
exact original body/assertion set, import/dependency hash closure, argv, source
and target runtime before/after, real filesystem/process identities, actual
ENOSPC and >16MiB where applicable, plus final quiescence/detach. Any unknown
skip, assertion change, failed cleanup, missing raw proof or relevant source
change remains UNPROVEN and blocks qualification. r3/r5 show feasibility; they
do not qualify this changed candidate. New quota/admission tests are additional
named suites, not changes to the existing29-test native inventory.

## Required test matrix

1. Empty/new vs old project, all preexisting history kinds, wrong/missing or
   stale authority, source/runtime/SDK/executable swaps, actual phase/session
   mismatches. Assert no write on preflight refusal, including transient locks.
2. Initializer concurrency and every intent/component/commit/projection crash
   boundary; stale lock, PID reuse and live descendants. Same operation can
   recover only after positive quiescence; advanced B01 never resets to B00.
3. Gate one-producer concurrency, repeat manual/post-report read, changed input,
   partial output, failure, interrupted seal/index/claim and rollback of an entire
   quota ledger. Count real process starts and retained claim deltas.
4. Real direct writes, stdout/stderr, many small files/directories, incompressible
   large files, sparse files, rename/hardlink/symlink paths, child and setsid
   writes, inherited descriptors, provider retry/session logs, metadata growth.
   Demonstrate actual limit enforcement and reserved failure publication; a
   read-size check or a fixture throwing synthetic ENOSPC is insufficient.
5. Full B00 calibration, exact original definitions and new control regressions,
   per-suite and cumulative retained/peak measurements, lossless chunk readback,
   known dependency symlinks, unknown/retargeted link refusal and crash cleanup.
6. Real official HTTP admission races against ordinary registration/task/CLI
   writers; original nonce replay, lost response, server restart and unknown
   spawn outcome. Exactly one claimed task/worker; no old-project recovery write.
7. Actual target central worker/provider and command gate share HOME/.takt, no
   owner keys; readonly reviewers fail source/authority writes. Preserve the
   original upstream and separately verify all executing package files.
8. Isolated B00 -> distinct review -> B01 selection and source-edit invalidation;
   wrong review/conditional branch/latest failed receipt remains rejected.
   This is fixture evidence, not formal enterprise acceptance.
9. Capacity head CAS, stale/rolled-back complete ledger, export overlap,
   independently read-back settlement, exact relocation lookup and refusal on
   missing consumer/producer closure. Abnormal termination retains reservation.

Native/runtime-copy tests run serially with --test-concurrency=1 at both levels.
Do not overlap whole regression with runtime copies. Preserve original failing
attempts and diagnostics before deleting only owned completed disposable copies.
No live sealed runtime, authority, reviewer fixture or actual run evidence cleanup.

## Frozen host request

After V8-01..05 implementation and local serial regression, create a **new**
`V8_QUALIFICATION_REQUEST.json` and an external READY containing its raw SHA256
and source digest. The request must enumerate literal argv arrays, cwd, every
source file, review-engine and target-runtime identity, immutable upstream,
SDK/actual configured executable closure, assertion sets, exact output paths,
environment allowlist, capacity reservations/suballocations and peak forecasts.
Outputs must be outside authored inputs but within admitted storage. Use a unique
request ID. Bind this mission's appended bytes; no stale frozen source claim.

The operator takes a serial lease, checks READY and hashes, records start and
terminal manifests, runs, independently reads back, then releases the lease.
No source edit during the attempt. A changed source requires stop/quiescence,
retained failed observation and a new request. Diagnostic mode is not final
qualification. Current build must cover actual provider/compiler/native/browser
and calibration, not only an old operator status label.

Sequence: current complete non-native regression; exact original eight native
files plus new quota/admission files serially; actual0.71 compiler; necessary
three external-image complements; actual provider smoke and API/browser; full
B00 calibration with quota measurements; final readback/source verification.
Any runtime rebuilt between commands must independently match the same complete
target identity. Test fixtures may not replace production authority in the target
being qualified. Keep auth/raw sessions private; new model-smoke destination.

Existing entrypoints to resolve into the final literal request (not executed here):

```
NODE22 --test --test-concurrency=1 EXACT_TEST_FILES
NODE22 node_modules/takt/bin/takt workflow doctor work/enterprise/fresh/enterprise-lifecycle.yaml
NODE22 --test --test-concurrency=1 tests/native-controls/real-provider-smoke.mjs
NODE22 tests/native-controls/host-qualification.mjs SPEC_JSON NEW_HOST_OUTPUT
NODE22 tests/native-controls/calibration-qualification.mjs NEW_CALIBRATION_OUTPUT
```

NODE22 is `/Users/haginota/.local/share/mise/installs/node/22.23.3/bin/node`
in this domain. The actual request resolves every placeholder and hashes that
resolution. Future domains must observe their actual executable/path. An absent
capability/output path is a blocking guard, not a command to guess or bypass it.

## Production authority and reproducible regular transition

A test-only authority adapter proves HTTP serialization mechanics, not production
launch. Before engineering review, additionally exercise real production verifier
refusals and actual target worker/source/runtime/phase controls. A **successful
production preparation using this engineering review cannot precede that review's
terminal export**. It remains a mandatory deployment check after step4 below,
not a fabricated pre-review success and not formal B00 inside engineering.
The independent design reviewer must explicitly accept this temporal boundary.

1. Finish implementation, current frozen qualification and this run's distinct
   implementation review. Schema4 binds actual review engine separately from
   actual qualified target. Verify terminal success after the report exists.
2. Export exact source, target recipe/identity, qualification and central review
   records within128MiB including overlap. Perform live independent operator
   readback and anchor its exact digest before detachment. If a bounded export
   cannot fit, remain fenced; no omitted failure or oversized transient export.
3. Complete producer quiescence and verified detach; settle retained allocation.
   Execute the separately reviewed finite archival/reference operation and
   remeasure active/physical capacity. Provision the owner-only capacity head
   and distinct regular hard domain. No same-filesystem move is physical credit.
4. Resolve the new canonical directory, sealed target and reviewed source digest.
   Use `fresh-bootstrap.mjs prepare NEW_PROJECT SEALED_RUNTIME REVIEWED_SOURCE_SHA256`.
   The original production verifier must succeed from portable readback with the
   engineering mount absent; no authority adapter or caller approval override.
   It must run the actual compiler and publish only unregistered prepared source.
5. Start `run-bounded.mjs VOLUME SEALED_RUNTIME WRITE_ROOT NEW_PROJECT ui --port 0`
   with genuine owned HOME/.takt. Call `fresh-bootstrap.mjs launch NEW_PROJECT
   ACTUAL_UI_ORIGIN`. That one official atomic endpoint, not GET+ordinary POST,
   admits the new central task. Persist and verify its actual identity/response.
6. Lost response: `observe-admission NEW_PROJECT ACTUAL_UI_ORIGIN` reads only;
   `resume-admission` replays exact durable intent. UNKNOWN spawn does not permit
   a new nonce, second task or imported platform-lifecycle pending task.
7. That separate regular run performs its own architecture/review, authentic
   B00 initialization/suites/batch review, then all dependency-ordered work.

The final implementation handoff must emit resolved executable commands and
remaining deployment guards from actual artifacts, not copy these placeholders
as a claimed successful launch. Physical path/approval values that cannot exist
yet are deliberately not invented. All231 Issues remain unaccepted until their
actual current suites, independent reviews and exact synchronization complete.
