# Business planning, simulation and forecasting

ENT-2401 to ENT-2406 and ENT-2411 to ENT-2415 add business planning to the
enterprise kernel. Budgets, actuals, resources, probabilistic simulation,
forecasting, initiative comparison, approval and tracking share one semantic
data layer and one set of constraints. All data is synthetic.

Every command goes through `enterprise()` in `src/enterprise/service.mjs`, so it
gets the same handling as other commands: permissions, idempotency keys,
journal records and audit. `src/enterprise/planning.mjs` declares the permission
table and loads the implementing module when a command first runs. Planning
objects that a caller may not see return `NOT_FOUND`, exactly like missing
objects. This also applies to lists.

| Module | Issues | Contents |
| --- | --- | --- |
| `planning-store.mjs` | all | Object store, history, journal, constraint propagation |
| `planning-semantic.mjs` | ENT-2411 | Definitions, bitemporal records, point-in-time queries, training sets |
| `simulation-engine.mjs` | ENT-2412 | Pure numerical engine (PRNG, distributions, copula, statistics) |
| `simulation-models.mjs` | ENT-2412 | Versioned model specifications |
| `simulation-jobs.mjs` | ENT-2414 | Reproducible, limited, re-authorized jobs |
| `forecasting.mjs` | ENT-2413 | Declarations, leakage checks, evaluation, registry |
| `planning-budget.mjs` | ENT-2401..2403 | Budgets, consolidation, variance, resources |
| `planning-decisions.mjs` | ENT-2404..2406, 2415 | Comparison, decisions, rolling forecasts, acceptance status |

The tables are created by `migrations/011-enterprise-planning.sql`. The screen
is at `/planning` (`planning.html` and `planning-ui.mjs`).

## Semantic data contract (ENT-2411)

The ontology covers ten entity types: business, product, deal, contract,
revenue, cost, headcount, equipment, initiative and KPI.

**Definition versions.** `planDefine` creates an immutable version of an entity
type. A version declares the type's grain (identity key) and, for each field,
its role (key, reference, period, measure or attribute), unit, currency,
aggregation rule, classification and personal-data flag. A field may also carry
a written meaning. Versions are sequential, and the grain of a type never
changes.

**Records.** `planRecord` imports records. Each record has:

- A valid time: its business period.
- A recorded time: when the value became available. This is never later than
  ingestion.
- A definition version, purposes and lineage (source and source version).

The source must state the unit of every measure, and a mismatch is
`UNIT_MISMATCH`. References must resolve through declared keys
(`INVALID_REFERENCE`). Importing the same grain twice is `DOUBLE_COUNT` unless
the import is an explicit correction, which becomes a new version. Actuals may
not come from a plan or budget source (`ACTUAL_FROM_PLAN`).

**Point-in-time queries.** `planQuery` returns only versions recorded at or
before `asOf`, and a future `asOf` is `FUTURE_INFORMATION`. Further rules:

- Joins follow declared reference fields only. A join by text or similarity, or
  on a field that is not a reference, is `INVALID_JOIN`.
- Aggregation uses the declared rule. A non-additive measure is
  `INVALID_AGGREGATION`.
- A measure whose meaning, unit or currency changed between definition versions
  cannot be combined across those versions (`DEFINITION_MISMATCH`).

**Training sets.** `planDerive` with kind `training-set` builds one row per
entity and period. The prediction is made at the start of the period. With
`point-in-time` availability, a feature uses only values recorded by then. The
naive `latest` availability is kept only so that ENT-2413 can show that it
detects the leak.

**Constraints.** Every query result and derived object carries constraints:

- The scopes of the rows used (row constraint).
- The strictest classification of the columns used (column constraint).
- The allowed purposes. A derived artifact allows only the purpose it was
  derived for.
- Undisclosed information units, re-checked with the information-state
  decision (ENT-2502).
- Whether individual personal values are present.

Constraints propagate to datasets, aggregates, training sets, model versions,
simulation jobs, comparisons and decisions. A reader who could not see every
source gets `NOT_FOUND`.

**Personal data.** Aggregates of personal data are returned to readers without
personal-data access only for groups of at least `minGroupSize` (default 3)
people. A second group is also suppressed when only one would be, so that
totals cannot reveal it.

**Record IDs.** Record IDs embed the grain, so the ID of a personal record names
the person. Readers who may not see that key receive opaque references instead.

**Staleness.** An artifact is stale when a record it used received a version
recorded after the artifact's `asOf`.

## Probabilistic models (ENT-2412)

A model version (`simModelCreate`) declares the following and is immutable.
Versions are sequential and link to their predecessor's specification digest.

- Distributions: normal, lognormal, triangular, uniform, beta and Poisson
  (λ ≤ 500).
- Estimated parameters with standard errors. These can be estimated from a
  dataset input, in which case the model inherits that input's constraints.
- Model assumptions with weights.
- A Gaussian-copula correlation matrix. The Cholesky factorization rejects any
  matrix that is not symmetric positive definite (`NOT_POSITIVE_DEFINITE`).
- Capacity caps and flagged constraints.
- External shocks (Bernoulli effects).
- Outputs as arithmetic expressions. They are parsed and compiled, never
  evaluated with `eval`.
- Applicability ranges and targets.

Invalid distributions are rejected (`INVALID_DISTRIBUTION`). A distribution that
becomes invalid at run time, for example a negative spread drawn from parameter
uncertainty, fails the job.

### Engine

`simulation-engine.mjs` contains only pure functions:

- **Random numbers.** An sfc32 generator. The state is derived from
  `(seed, outer draw)` by an integer hash. No `Math.random` is used.
- **Inverse CDFs.** Acklam's approximation with a Halley step on Hart's normal
  CDF. Beta uses a continued fraction with Newton steps inside bisection;
  Poisson uses sequential search.
- **Nested sampling.** Each outer draw picks an assumption, stratified by
  weight, and draws the parameters. Inner draws then sample the noise.
- **Three uncertainty sources.** These are reported separately by the law of
  total variance, with bias corrections for the finite number of draws:
  observation noise `E[Var(Y|θ,M)]`, parameter estimation
  `E_M[Var_θ(E[Y|θ,M])]` and model assumptions `Var_M(E[Y|M])`.
- **Outputs.** Mean, standard error (from the outer means), quantiles,
  intervals, target probability, 5% tail loss, constraint violation rates,
  applicability share, convergence trace and Spearman rank sensitivity. The
  sensitivity is labelled as an association.

The engine evaluates in an explicit order (`order`), because PostgreSQL `jsonb`
does not keep object key order.

## Reproducible jobs (ENT-2414)

`simJobCreate` fixes a snapshot:

- Model specification digest.
- Input dataset digests, their as-of times and their definition versions.
- Engine code digest and runtime (Node version, platform and architecture).
- Seed, trials and chunking.
- Purpose and predeclared reproduction tolerance.

`simJobStep` is a worker command that runs one chunk. Before each chunk it
checks the following:

- The requester's current authority and access. A change ends the job as
  `REVOKED`.
- The runtime. A change ends the job as `ENVIRONMENT_CHANGED`.
- The inputs. A change ends the job as `STALE`.
- The limits for cost units, compute time and deadline. Exceeding a limit ends
  the job as `TRUNCATED`, with the completed trials recorded.

**Chunks.** Chunks are stored per (job, attempt, chunk) in an append-only table,
and a step may name the attempt and chunk it expects. A competing runner gets
`CONFLICT`. If a row was written by another writer, the attempt fails with
`CONCURRENT_WRITER` rather than being merged. `simJobRetry` starts a new attempt
from chunk 0. A crash inside a chunk is rolled back, and the job resumes at the
same chunk.

**Results.** Only a job whose attempt completed every chunk is `SUCCEEDED`.
Truncated, cancelled, failed, revoked and stale jobs never carry a result.

**Verification and approval.** `simJobVerify` recomputes from the snapshot:

- With the same seed, the result digest must be identical.
- With another seed, every output mean must agree within the declared number
  of standard errors.

`simJobApprove` requires a second person, current inputs and an exact
reproduction. A database trigger keeps an approved result from being changed or
deleted.

## Forecast models (ENT-2413)

**Declaration.** `fcDeclare` fixes the following before evaluation:

- The target: demand, unit price or unit cost (regression), or churn
  (classification).
- The use and purpose.
- The accuracy target: MAPE or MAE maximum, or Brier skill minimum.
- For regressions, the accepted interval coverage.

**Leakage checks.** `fcTrain` reads a point-in-time training set and checks it
for leakage. Any finding makes the model `REJECTED_LEAKAGE`:

- `FUTURE_INFORMATION`: a feature was recorded after the prediction time.
- `TARGET_LEAKAGE`: the target itself is used as a feature.
- `TIME_SPLIT_OVERLAP`: the training, validation and evaluation windows are not
  ordered.
- `CUSTOMER_OVERLAP`: a churn model is trained without held-out customers.

**Fitting and evaluation.**

- Regressions are log-linear with split-conformal intervals from validation
  residuals. They are compared with a seasonal-naive baseline (lag 12).
- Churn uses logistic regression with probability calibration (reliability bins
  and ECE). It is compared with the training base rate.

**Outcome.** A missed target, a baseline that is not beaten, uncalibrated
intervals or overfitting make the model `FAILED_QUALITY`. Extrapolation,
selection bias and imbalance are warnings, and an approver must acknowledge
them.

**Registry and approval.** The registry links the declaration digest, dataset
digest and as-of time, features, model digest, code and runtime, evaluation
digest, approval and expiry. Prediction (`fcPredict`) is refused for a model
that is not approved or has expired. Data whose classification exceeds what an
endpoint is approved for is never sent to that endpoint. The local statistics
engine is approved for all classifications; the synthetic external endpoints
are not.

## Budgets, actuals and resources (ENT-2401..2403)

### Budgets

Budget lines are computed from drivers:

- Revenue = units × retention × price.
- Cost of sales = units × retention × unit cost.
- Personnel = headcount × cost per head.

Drivers refer to the ontology by key. A revision adds a version. A confirmed
budget is immutable, enforced also by a trigger, and changes only through
approved change proposals.

`budgetConsolidate` produces the company view:

- It requires one fiscal calendar, currency and allocation basis across all
  budgets (`DEFINITION_MISMATCH`).
- It rejects double counting (`DOUBLE_COUNT`).
- It eliminates intercompany pairs (`IC_UNMATCHED`, `IC_MISMATCH`).
- It allocates shared costs with the largest-remainder rule, so allocations
  sum exactly.

### Variance and landing forecast

`varianceAnalyze` keeps budget, actual and landing forecast apart. It
decomposes the revenue variance exactly, and the residual is reported:

- **Timing:** the budget re-phased by last fiscal year's actual monthly shares.
- **Price, volume and mix:** standard formulas on the re-phased budget.
- **Shared costs:** spend at the budget share, plus the allocation effect of
  the actual headcount share.

Every figure lists the records it came from. Missing actuals stay missing and
are never counted as zero. Late actuals, adjusting entries (corrections) and
organisation changes are reported. A recalculation adds a version with its
reason, and earlier versions are kept. The analysis only reads actuals.

### Resources

`resourcePlan` maps people (from HR records), skills, hours, hiring lead time,
outsourcing, equipment and spend limits to initiatives and months. It reports
the following:

- Shortages and hiring that arrives too late.
- Capacity overruns and spend-limit overruns.
- Unavailable skills, double allocation and overlapping periods.

Person-level findings and utilization are shown only to readers with
personal-data access. Other readers see counts and utilization only for groups
of at least three people.

## Comparison, decisions and tracking (ENT-2404..2406, 2415)

### Comparison

`scenarioCompare` accepts only complete, current jobs, and they must share
identical as-of times and definitions (`ASOF_MISMATCH`, `DEFINITION_MISMATCH`).
It computes distributions, target probability and tail loss from the stored
draws.

Deterministic pessimistic, base and optimistic scenarios are computed
separately, and labelled as scenarios rather than probabilities. They set each
variable at its 10%, 50% or 90% marginal point. The comparison also shows
correlation, shocks and the effect of assumption changes. A causal claim is
refused (`CAUSAL_CLAIM_UNSUPPORTED`).

### Decisions

`decisionPropose`, `decisionApprove` and `decisionReflect` handle decisions. A
decision records its basis, constraints, risks and owner, and a second person
approves it.

Only the approved version (digest) is reflected, and only into budget and
headcount change proposals. No confirmed budget, order, hire or spending is
changed. One reflection row exists per decision and target, so duplicate events
and restarts never create a second proposal.

These cases are handled:

- A change after approval requires a new approval.
- An open proposal for the same budget line is a conflict, and the reflection
  becomes `PARTIALLY_REFLECTED` until the conflict is retried.
- Cancelling a decision withdraws its proposals.

### Rolling forecasts

`forecastRoll` appends an immutable snapshot for each forecast time. A
forecast may not use a model trained on data recorded after its forecast time.
`forecastCompare` reports the following by forecast time:

- Error and interval coverage against actuals.
- Approved decisions against their outcomes. These differences are not causal
  effects.

Four conditions lower the validity of a snapshot to `DEGRADED` or `INVALID`
and open a review for the owner: model drift (accuracy below the declared
target), an expired model, extrapolation and deviating assumptions (KPI
records).

### Acceptance status

`planAcceptance` reports four scopes separately: model evaluation, business
acceptance, production connection (always `NOT_CONNECTED`) and independent
review (`PENDING`). It is never `complete`.

## Verification

Each issue has a contract suite and a Chromium suite. ENT-2412, ENT-2413 and
ENT-2414 also have numerical-oracle suites (`tests/enterprise/ENT-24xx*.test.mjs`).
The expected values come from the generator in `planning-harness.mjs` and from
analytic formulas, never from the code under test. Each check's bound is
declared before the run and is four standard errors of the estimator.

## Limitations

- **Runtime isolation.** Jobs are isolated by data: a frozen spec, per-job
  streams and per-attempt chunks. They are not isolated by operating-system
  process. A chunk runs inside the command transaction, which has the kernel's
  default 5-second deadline, so chunks hold at most 5,000 trials.
- **ENT-301 integration.** The shared budget rules (calendar, currency and
  allocation basis) are compared by digest. They are not read from the ENT-301
  management budget.
- **Timing variance.** Timing is defined as re-phasing by the prior year's
  monthly shares. Deal-level timing is not modelled.
- **Forecast models.** These are deliberately simple and transparent:
  log-linear and logistic regression. Data drift is detected through
  extrapolation and missing inputs, not through distribution tests.
- **Data protection.** Small-group suppression with secondary suppression
  protects single queries. Differencing across many queries is not prevented.
- **Independent review.** No independent review has been carried out yet. The
  acceptance status reports it as pending.
