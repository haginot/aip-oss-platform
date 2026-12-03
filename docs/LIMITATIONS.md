# Limitations index

This index lists what the enterprise platform in this repository does **not** prove.
Every acceptance result is for synthetic data, loopback reference systems and one
local node. Nothing here is a production readiness or legal statement.

## Deployment (not verified here)

See [DEPLOYMENT_PREREQUISITES.md](DEPLOYMENT_PREREQUISITES.md). Production SSO, real
external connections, key management, real data migration, production RPO/RTO and all
company-specific legal, labour, disclosure, tax, accounting, privacy and contract rules
are `NOT_VERIFIED`. `scripts/enterprise/deployment-check.mjs` reports "not ready" until
each item has evidence and a named confirmer.

## Capacity and recovery (ENT-703)

- Measured on one developer machine with local PostgreSQL; bounds are declared in
  `config/enterprise/capacity.json` and are test bounds, not service objectives.
- The kernel serialises enterprise commands through one admission lock with a 5-second
  deadline. Throughput therefore does not scale with more gateway processes against the
  same database; this is a deliberate consistency choice, measured rather than tuned.
- No multi-node, replication, geographic redundancy or load balancer behaviour is tested.

## Lifecycle engine (ENT-801 … ENT-2304, ENT-203 … ENT-504)

- Each use case is a declarative definition with at most six controls. Counterexamples
  are mapped to generic controls; some business nuances are approximated:
  - delegation is enforced by the platform's delegation model, not per definition
    (ENT-501, ENT-206, ENT-302, ENT-405);
  - allowlists (tax rates, delivery channels, source repositories, time zones) are fixed in
    the definition, so a change needs a new definition version (ENT-203, ENT-305, ENT-405,
    ENT-503);
  - keyword redaction is not semantic (ENT-305, ENT-402, ENT-504);
  - cross-case ledgers (headcount, published-document registry) do not exist; values are
    declared and checked by people (ENT-401, ENT-305);
  - the engine cannot tell a human from an AI principal; a non-delegable qualification
    stands in for "a person decides" (ENT-402).
- Blocking controls checked on approval also apply to sending back, and a task cannot be
  sent back; a case blocked by an expired value is cancelled and re-filed (ENT-204,
  ENT-205, ENT-206, ENT-301, ENT-303).
- Test fixtures put the harness principals into need-to-know and participant lists.
- Effects reach the synthetic reference ledger only; the case title is part of every effect
  payload.

## Cross-department flows (ENT-701)

- Handoffs carry only a reference to the upstream case; the receiving department never
  reads it. Journey flow names are limited to the five synthetic flows.
- Browser flow suites operate the handoff boundary on screen and complete intermediate
  stages through the API; each stage's own screen is covered by the per-use-case browser
  suites.

## Information state and planning

- Information state (ENT-2501 … ENT-2506): official publication is represented by a
  synthetic proof; channels and retraction are reference systems.
- Planning, simulation and forecasting (ENT-2401 … ENT-2415): models and numerical
  oracles use synthetic data; no statement is made about real forecast accuracy.

## Verification tooling

- The Codex-era TAKT continuation gate (`scripts/enterprise/verify.mjs all --seal`)
  depends on a TAKT registry fingerprint API that TAKT 0.76.1 does not provide; 18
  runtime-continuation assertions in `tests/enterprise/rejected-regeneration.test.mjs`
  fail for that reason. Acceptance uses `scripts/enterprise/accept.mjs` (receipts bound
  to a clean commit, plus independent review) instead.
- Several host evidence suites from the Codex environment (for example
  `bootstrap-executables`, `capacity-*`, `calibration-*`) check host tool layouts of the
  original machine and fail on other hosts; they fail identically on the pre-takeover
  commit and do not test platform behaviour.
