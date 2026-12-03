# Frozen qualification and reproducible transition

This is a proposed implementation/test handoff, not a ready host request or a
launch approval. Do not run the inherited I4 OPERATOR_QUALIFICATION_REQUEST.
No READY marker is issued in design. The next reviewer explicitly decides this
evidence route; the implementer must first finish the launch-blocking changes.

## Facts rechecked in this run

The complete v5 operator index (21 entries) was hash-checked. Every regular file
in the 26-file r5 tar was read back without extraction; the r3 full proof was
losslessly decoded and its raw hash checked. Current input differences are
listed in source-proof-audit.json, not presumed absent.

| Evidence | Observed result and permissible claim |
|---|---|
| v5 full capacity r3 | PASS 1/1; real 67,067,904-byte filesystem, 45,088,768 filler bytes, ENOSPC, workflow_failed and subsequent recovery completed |
| v5 native r4 | 26 PASS, 0 FAIL, 3 SKIP; repaired one-copy patch fixture passed. Four then-current files changed during execution. Not full frozen qualification. |
| v5 provider r5 | PASS 1/1, 514 declared inputs unchanged then; actual HTTP→worker→Astra/high session 01a1d32e-bbb0-7cf1-b44f-3d863d69c6c5, both phases, tool exit0, source/authority EPERM, no central-owner keys |
| v5 older full HTTP / isolated test | Full fixture failed after 12,582,912 filler bytes; isolated test later passed with 56,623,104. Different attempts, neither overwrites the other. |
| v6 native supplemental index | External volume 9/9 and original legacy HTTP 1/1 are historical complementary proofs. Their exact linked hashes/TAP remain required; current applicable code must be requalified. |
| v6 terminal archive | Iteration2 design review APPROVE, then implementation iterations3–28; no review-entry occurrence. Canonical implementation says NOT READY. Run meta remains running/phase1 at interruption, while operator result records SIGTERM at240-minute deadline, failed, cleanup complete. Preserve both records. |
| v6 B00 calibration r10 | Exit1, not passed; sourceAfter 1,235 files verified then; peak666,030,080, minimum free139,235,328. Original TAR/gzip hashes independently regenerated from zstd this run. Storage success does not pass the calibration. |

r3 raw proof SHA256:
`fc0e17230cb3cdbd108cb4596150e50ea3fa06fcf54fd38b107e68f8ac04a238`.
r3 TAP: `7393deda6cf0217af8d0781d173c96ef9a217b7a630ded4f879025321d96ec79`.
r5 archive: `da0a17d77644020e61d7678c2d8f258e5e1993ed3ccdc91106f46f553cfdf0a0`.
r5 TAP: `472bb9b72d8238dcbccbca2b982aefaedbe2d979d29b7c31c8a3724f3ff4fedf`.
v6 central archive: `824ce1bc07e1d598f48dd66706eb2e03492779fae73c11c8ef3713cd1c266907`.
r10 raw TAR: `785efc3200505113a54b7a2fd87a71298e07eed139a6f08d84d25800f387068e`.
r10 exact gzip: `92ea3adde80e3ddf07fbbffb2d9515d18c613c081e3df639e20d017fbe5898fc`.

The r5 separate performance record says actual session settings serviceTier
ultrafast. This is not a server-selection parser result or latency guarantee.
This run's provider phase/session results must be read after they exist.

## Exact complementary coverage decision

Permit only these three mappings in the new qualification reader:

1. `tests/native-controls/fresh-runtime.test.mjs`, full fresh HTTP capacity case
   → same full fresh fixture run using an external small owned image.
2. `tests/native-controls/http.test.mjs`, legacy real64MiB HTTP capacity case
   → same original test body with only reviewed imports/fixture-path relocation,
   independently verified legacy runtime.
3. `tests/native-controls/volume.test.mjs`, real callback-failure detach case
   → same exact volume helper/test body on an external owned image.

Store original SKIP, its exception/TAP and cleanup as SKIP; store complementary
PASS as a separate occurrence. The computed coverage is
COVERED_BY_EXACT_SUPPLEMENTAL_PROOF, never 'zero skips'. Require exact current
test body, relevant source/import closure, target/upstream runtime, command,
real filesystem/process identities, >16MiB where applicable and final cleanup.
Unknown skip, altered assertion, missing proof, relevant source change or an
unresolved actual failure is UNPROVEN and blocks launch. r3/r5 evidence supports
the feasibility of this route but is not final current qualification.

General parseTap and historical batch validators remain strict. No generic
ignore-skip switch, fixed happy-path fake session or in-memory OS substitute.
The original 64MiB capacity fixture and its >16MiB assertion are retained.

## Frozen request and actual host execution

After product repairs and local targeted checks, implementation produces a new
unique request under `work/enterprise/fresh-entry-implementation/` with a v7
request ID and exact bytes. A separately written READY marker contains its
SHA256 and candidate digest. A historical request cannot be reused by pathname.
The operator verifies READY, owns a serial execution lease, and records start
and terminal results. No source edits while it runs. A source change cancels
that qualification; after confirmed stop/cleanup, freeze and request anew.

The request must contain literal resolved argv arrays (no unbound shell
variables), cwd, source manifest, full review-engine and target-runtime hashes,
upstream/SDK/command dependency closure, original suite/assertion sets, expected
output paths, environmental allowlist, actual 640MiB reservation ID and current
128MiB export suballocation. Include previous distinct failed/skip proofs by
content address, not recursively inside each new source snapshot.

Required sequence, all serialized:

- Complete original B00 suite-definition inventory and targeted new adversarial
  tests. Run appropriate full regression with native runtime-copy tests separated
  from the other files and both levels at `--test-concurrency=1`.
- Actual 0.71.0 compiler on the next regular workflow; verify compiled readonly,
  Astra/high, command-gate and bootstrap transitions, not only YAML syntax.
- Native suite against the exact next distribution; three real external-image
  complements where necessary. No new engineering image. One external64MiB
  image may borrow an admitted <=72MiB suballocation of the existing export
  reservation; its image/metadata and other live exports must fit128MiB together.
- Actual provider control smoke and browser/API preflight with the exact current
  source/runtime/SDK, normal OS sandboxes, genuine HOME/.takt and no owner keys.
  Use a new evidence destination. Never overwrite model-smoke or adapter-trace.
- Full B00 engineering calibration in a new unregistered disposable workspace,
  including failure-preserving inventories and the whole-run quota model. It
  must finish, validate its portable archive and demonstrate >=128MiB reserve
  at every cloning boundary; no r10-layout retry that exceeds640MiB.
- Actual public prepare→server admission→central worker integration in an
  isolated registered fixture, including two-client races, crash/restart and
  response-loss reconciliation. Its test workflow and records explicitly grant
  no formal enterprise approval. Also exercise isolated ordinary B00→distinct
  review→B01 selection and old-project zero-write refusal. Real production
  validators cannot gain a caller session override to facilitate this test.

Capture raw stdout/stderr and exact exit/signal, all original assertions,
allocated/raw/stored byte counts and peaks, start/end input manifests, actual
worker/phase records, process/group stop and fixture lease/detach evidence.
Credentials/raw sessions are not export payloads. Reviewers receive read-only
source/authority access and may write only their owned disposable test output.
A clean source hash after a test is necessary, not sufficient for its pass.

Current reproducible read-only commands (verified or existing interfaces):

```sh
/Users/haginota/.local/share/mise/installs/node/22.23.3/bin/node work/enterprise/fresh-entry-design/v7/observe.mjs
python3 work/enterprise/fresh-entry-design/prospective/audit.py
/Users/haginota/.local/share/mise/installs/node/22.23.3/bin/node node_modules/takt/bin/takt workflow doctor work/enterprise/fresh/enterprise-lifecycle.yaml
/Users/haginota/.local/share/mise/installs/node/22.23.3/bin/node scripts/enterprise/fresh-bootstrap.mjs inspect
```

The compiler command passed in this design. Observe/audit passed with explicit
Node22; inspect is presently a blocker report, not a launch checkmark. Bare node
selects Node25 on this model's PATH and was rejected by actual-runtime matching.

After repair, the host request resolves and uses these existing interfaces:
`node --test --test-concurrency=1 tests/native-controls/*.test.mjs`,
`node --test --test-concurrency=1 tests/native-controls/real-provider-smoke.mjs`,
`node tests/native-controls/host-qualification.mjs SPEC_JSON NEW_HOST_OUTPUT`,
and `node scripts/enterprise/retention-calibration.mjs NEW_OUTPUT_DIRECTORY`.
The actual request must replace node with the absolute Node22 path and globs
with a hashed exact file list. SPEC_JSON/NEW_OUTPUT_DIRECTORY are required
request values, not commands already executed here. The host harness's inherited
80/768 limits must first be updated through the reviewed policy dispatcher.

## Concrete regular launch handoff

Existing CLI grammar is `fresh-bootstrap.mjs prepare NEW_PROJECT SEALED_RUNTIME
[REVIEWED_SOURCE_SHA256]`, `launch PROJECT UI_ORIGIN`, and `reconcile PROJECT
UI_ORIGIN`. Implementation must route launch to the new atomic operation; the
current ordinary POST implementation is not safe to use for this mission.

After this run's successful independent terminal engineering review, export
and independently read back exact source/qualification/review-engine/target
artifacts. Preserve original identities even after source detachment. Bind the
operator readback to its protected external head, not a caller's `approved`
boolean. Do not demand that the reviewer attest a future terminal event;
the export consumer checks that event afterwards.

The operator completes exclusion/quiescence/export settlement/detach, reviews
and executes the exact narrow archival manifest, observes enough active and
physical headroom, and admits the regular domain. Prepare from that portable
source digest into a **new** canonical directory using the already verified
target distribution and readonly dependencies. The source mount may be absent.
The real HOME/.takt registration must match the worker and children. Generate
the exact resolved command/runbook from these observed paths before launch.

Run the compiled workflow doctor, inspect all admission guards, start the owned
bounded UI using the existing `run-bounded.mjs VOLUME SEALED_TAKT WRITE_ROOT
PROJECT ui --port 0` interface, then invoke corrected public launch with its
actual loopback origin. Never hand-edit registry/tasks/bundle or select the old
pending task. If the response is lost, use read-only reconcile with the same
intent. Only that genuine regular run's architecture/review may initialize B00.

No successful complete regular launch is claimed in this design. The implementer
must supply runnable resolved commands and successful isolated public-path proof
before engineering review; the operator's live detach/archival/physical-admission
facts remain separately checked deployment guards. A missing dependency, quota,
phase, source binding or archive lookup blocks launch without granting any
historical approval. All231 issues and exact future GitHub synchronization remain.
