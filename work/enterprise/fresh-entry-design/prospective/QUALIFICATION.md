# Exact host qualification and evidence admission

Proposed current engineering contract; requires this run's separate design review.
This does not change `parseTap`, legacy tests, native assertions or any saved TAP.
Evidence paths below are read-only observations, not approvals.

## Observed results and relevance

The private v5 directory is
`/Users/haginota/.local/state/aip-takt-recovery/fresh-enterprise-engineering-20261113-v5`.
`audit.py` independently checked all 21 entries of its operator-review-index,
decompressed the full r3 proof and read back every file in the r5 tar without
extracting it or exporting credentials. It compared each source manifest to
this checkout: the 36 previously bound native files still match; non-native
inputs changed (13 for r3/r4 and 12 for r5 in this checkout). These observations
therefore do not qualify the whole current release-source manifest.

| Exact observation | Actual result | What it can establish |
|---|---|---|
| v5 `operator-native-current-result.json` | 25 passed, 1 failed, 2 skipped | Historical failed reserve admission; retain, never rewrite |
| v5 `operator-volume-host/capacity-http-result.json` | FAILED original full fixture, 12,582,912 filler bytes, recovery assertion not reached | Historical failure of the unchanged >16 MiB assertion |
| v5 `operator-volume-host/capacity-isolated-result.json` | Separate isolated pass, 56,623,104 filler bytes | Isolated capacity/recovery only, not a pass for the failed full fixture |
| v5 `operator-capacity-http-r3-result.json` + TAP + raw gzip proof | 1/1 pass; full original HTTP fixture, 67,067,904-byte filesystem, 45,088,768 filler bytes, workflow_failed then recovery completed | Fresh compressed-runtime full HTTP/capacity, crash/exclusion/recovery |
| v5 `operator-native-r4-result.json` + TAP | 29 tests: 26 passed, 0 failed, 3 skipped; four files changed during observation | Actual patch fixture success, controls that ran, and three unproved cases in that environment; not a frozen release pass |
| v5 `operator-provider-r5-result.json` + raw archive | 1/1 pass, both engine response phases, actual Astra/high session, tool exit 0, source/authority EPERM, no owner keys | Actual provider/registry/read-only behavior for its exact input/runtime scope |
| v6 `operator-volume-r1-result.json` + TAP | 9/9 pass, 517 declared inputs unchanged | Actual external-image callback-failure cleanup and volume helper behavior |
| v6 `operator-legacy-capacity-r1-result.json` + TAP + gzip proof | 1/1 pass, original legacy test body with relocated imports/path, 517 inputs unchanged | Legacy native HTTP aggregate capacity/recovery, separate from fresh r3 |

r3 TAP SHA256: `7393deda6cf0217af8d0781d173c96ef9a217b7a630ded4f879025321d96ec79`.
r3 compressed proof: `53dba3d7803d0e890157920b0ab6ef1760df3dd6932e5fc49029743f85bdac9e`;
raw proof: `fc0e17230cb3cdbd108cb4596150e50ea3fa06fcf54fd38b107e68f8ac04a238`.
r5 archive: `da0a17d77644020e61d7678c2d8f258e5e1993ed3ccdc91106f46f553cfdf0a0`;
26-file manifest: `181cbcba9f7bada566c2f4162064c2d3e3bc5853cc9c50b61fbeaf41a5503ed2`.
r5 TAP: `472bb9b72d8238dcbccbca2b982aefaedbe2d979d29b7c31c8a3724f3ff4fedf`.
r5 actual session: `01a1d32e-bbb0-7cf1-b44f-3d863d69c6c5`, execution
`49ea6e6b-e5c5-458c-ac44-1c8d86195d84`. Its separate performance observation
records serviceTier ultrafast as actual session settings; server-selection parser
remains UNKNOWN. No latency guarantee or new-run session claim follows.

The v6 directory is the same path prefix with suffix `-v6`. Its independent
index/readback verification is in `supplemental.json`. Its original test-body
hash is `07ed77f5a952b37730f7ce09d4f2226e50f7886f922653555bc6e0a414900514`.
Original file hash is `42c3a8c60b725b0b29efeafee674cbea95b060bc7ef669271518634861c24779`.
The host harness changes only imported locations and the fixture pathname;
it does not weaken the test body. The corresponding TAP hashes are
`617323af1bd8fe2dac2eb3feed1b01689ffa495a6a8e97cb25164557b2a14be6`
(legacy) and `4ca7bf0acfc71418d2e06bc12e3571a6254d01720b82eeafa7263858292033f9`
(volume). Full source/runtime applicability still needs final qualification.
The latest index additionally references the 04:56:10 cleanup observation;
its digest was independently checked too. The final observed index hash is
`10ef4f2bca41cdb0125fe2b415539b10a65d918ab99c6a871d05bd1d487f21ec`.
It supersedes the index observed before that cleanup-reference addition; neither
index is an approval or a substitute for the original lifecycle records.

## Adjudication of the three skips

The independent reviewer should accept complementary real-host proof as a
separate evidence route for exactly these environment-refused cases, subject
to the binding below. Never turn their original SKIP into PASS.

1. `fresh-runtime.test.mjs`: “fresh runtime retains full HTTP crash history and
   exceeds 16 MiB filler in a real 64 MiB filesystem” maps to the fresh r3 full
   HTTP proof. Its required >16 MiB, recovery, process/exclusion and full fresh
   runtime checks must all remain. The isolated earlier test is insufficient.
2. `http.test.mjs`: “real 64 MiB filesystem capacity refusal through HTTP gate”
   maps to the v6 legacy original-body host proof, including the legacy
   independently verified runtime. Do not substitute a fresh runtime alone
   for the legacy regression boundary.
3. `volume.test.mjs`: “real owned image detaches even when the callback throws”
   maps to v6's exact relocated volume test with real attachment and cleanup.
   Unit-simulated mount outcomes alone are insufficient.

Retain original TAP/counts/exception and clean-up record plus each supplemental
PASS/counts/command, source and runtime hashes. The aggregate qualification result
is COVERED_BY_EXACT_SUPPLEMENTAL_PROOF, not “all-native zero skips”. A missing or
changed mapping is UNPROVEN and blocks launch. An actual failure cannot be excused
by an unrelated pass. Superseded failed attempts remain linked in the history.

## Final frozen qualification procedure

After implementation and before its independent review:

1. Freeze a complete authored source manifest including actual mission bytes,
   these contracts, exact test definitions and import dependencies, compiler/
   workflow config, upstream, executing candidate, managed SDK, configured
   executables and provider policy. Record full raw hashes plus logical paths.
   Record unknown-file scan and no writes to protected originals. Generated
   output namespaces are narrowly declared; do not recursively embed old proof.
2. Run current regressions serially with the explicit Node 22.23.3 executable.
   Never run full regression concurrently with native runtime-copy fixtures.
   Preserve every failed/incomplete run and its binding. Repair failures through
   TAKT; a previous failing legacy run remains failing even after a new pass.
3. Run native files serially, in one owned-copy lease at a time. The existing
   reproducible command is:

   ```sh
   /Users/haginota/.local/share/mise/installs/node/22.23.3/bin/node --test --test-concurrency=1 tests/native-controls/*.test.mjs
   ```

   Capture all counts and the exact three environment skips if they recur. At
   least 128 MiB plus the measured next copy peak must be free before each clone.
4. The operator runs the external-image original-body harnesses against this
   frozen candidate, on one small owned host image at a time, borrowed within
   the existing bounded export reservation. Preserve before/after hashes of
   every relocated file and original body, command, argv, environment allowlist,
   full independently verified native/fresh runtime as appropriate, process
   identities, volume capacity, filler bytes and detach/readback proof. The
   current reproducible reference commands are exactly the `argv` arrays in
   v5 r3 and v6 legacy/volume result JSONs. Their absolute import roots are dated;
   implementation must deliver a reviewed host harness with a fixed test-root
   relocation recipe, not ask the operator to improvise code changes.
5. Run the actual provider control smoke on the frozen candidate:

   ```sh
   /Users/haginota/.local/share/mise/installs/node/22.23.3/bin/node --test --test-concurrency=1 tests/native-controls/real-provider-smoke.mjs
   ```

   It must retain both actual response records, worker/runtime binding and real
   tool observation. No fabricated provider session or smoke overwrite. The
   engineering launch-path integration additionally exercises official task
   creation/ambiguous response reconciliation and successful validation of real
   engineering review phases without creating formal enterprise progress.
6. Reread complete input/dependency manifests after every command. A changed
   relevant file/runtime/config requires rerun of its proof. Before final review
   create a qualification manifest associating each required behavior with
   exact source scope, command, result, original refusal and supplemental proof.
   The reviewer checks the import/use graph for any narrower proof applicability;
   all 36 unchanged native files alone do not cover changed enterprise code.

Target implementation interface for steps 4/6:
`tests/native-controls/host-qualification.mjs` with an explicit independently
bound qualification specification, output directory and pre-provisioned small
mount. This file does not yet exist. It is an operator test harness only, cannot
override product session/context/authority, cannot mount or resize arbitrary
volumes, and must fail on unknown arguments/scope. Document and test its exact
command before presenting it as runnable. Existing `external-proof.mjs` alone
does not implement all three mappings or a fresh lifecycle; do not overclaim it.

Use a new qualification schema for native evidence coverage. Replace the
`nativeChecks.skipped===0` scalar launch predicate only after design review with
validation of exact required cases, full source/runtime/dependency applicability,
genuine supplemental executions and no uncovered required behavior. Preserve
strict no-skip parsing in every original suite/receipt validator. Regular B00
may consume an authenticated qualification artifact for environment-specific
native obligations only under the same reviewed schema and fresh applicability
checks; it must still execute all ordinary B00 suites and its own batch review.
No broad exception for “host tests passed” or an “approved” JSON boolean.

This engineering design does not run those native suites or declare final
qualification. Current provider success and external-image success make the
strategy concrete; complete frozen-source qualification remains required.
