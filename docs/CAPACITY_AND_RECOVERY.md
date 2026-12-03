# Capacity, backpressure and recovery (ENT-703)

`tests/enterprise/ENT-703.test.mjs` measures the lifecycle engine under the profile
declared in `config/enterprise/capacity.json` and prints the numbers as TAP diagnostics
(`# latency`, `# deadline refusal`, `# rate-limit refusal ms`, `# list`,
`# database restart recovery`, `# restore …`, `# measurements`). Each acceptance receipt
keeps that TAP output, so the numbers of every run are retained with the commit.

## Scope of the guarantee

- One local node (measured on an Apple M4 Pro, 12 cores), local PostgreSQL 18.6,
  synthetic data, loopback reference systems.
- The declared bounds are test bounds for this repository. They are **not** production
  service objectives; production RPO/RTO is a deployment prerequisite
  ([DEPLOYMENT_PREREQUISITES.md](DEPLOYMENT_PREREQUISITES.md), `rpo-rto`).
- Not covered: multiple application nodes, database replication or failover, network
  partitions between nodes, storage loss.

## Declared profile and limits

| Item | Value |
|---|---|
| Concurrent sessions | 16, each running 20 mixed operations (read, list, advance) |
| Data volume | 240 cases of ENT-801 (plus cases created by other checks) |
| Gateway in-flight limit | 32 overall, 4 per session; excess gets HTTP 429 `RATE_LIMITED` at once |
| Request body limit | 131,072 bytes; larger bodies get HTTP 400 `INVALID_ARGUMENT` |
| Kernel admission | commands are serialised; a command still waiting after 5 s gets `DEADLINE_EXCEEDED` and changes nothing |

Reads do not take the admission lock; commands do. Commands therefore queue behind each
other, which keeps every command consistent but makes command throughput independent of
the number of gateway processes on the same database.

## Declared latency bounds (p95)

Create 3,000 ms, read 500 ms, list 1,500 ms, advance 4,500 ms, with zero errors. The bounds
are set so that they hold while the acceptance runner executes four suites in parallel on
the same machine; under that contention one run measured create p95 1,832 ms, read 79 ms,
list 377 ms and advance 3,102 ms. Every command must still finish inside the 5 s admission
deadline.

## Example measurement (one run, this machine, no other suites running)

| Measurement | p50 | p95 | max |
|---|---|---|---|
| Create (16 concurrent) | 373 ms | 698 ms | 742 ms |
| Read | 21 ms | 35 ms | 41 ms |
| List (240+ cases, 47.7 KB) | 159 ms | 200 ms | 217 ms |
| Advance one stage (incl. reference effects) | 587 ms | 1,339 ms | 1,353 ms |
| Refusal after the admission deadline | 5,006 ms | 5,008 ms | — |
| Gateway rate-limit refusal | 8–11 ms | — | — |

Recovery in the same run: after an immediate database stop under load, service resumed
323 ms after the stop began, and no acknowledged command was lost; restoring an earlier
schema backup and replaying erasures and revocations took 163 ms, after which the revoked
principal stayed denied and the erased document stayed erased.

## Defect found and fixed while measuring

The first measurement failed every command with `DEADLINE_EXCEEDED`. Each waiting command
held a pool connection while polling for the admission lock, so with more concurrent
commands than pool connections the lock holder could not obtain a connection for its own
transaction. Waiters now queue in memory within their deadline, and at most one connection
per process waits for the lock (`src/adapters/postgres.mjs`, `admissionQueue`).
