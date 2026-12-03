# Information state

`src/enterprise/information-state.mjs`, `information-worker.mjs` and
`information-updates.mjs` implement ENT-2501 to ENT-2505. They keep track of
what a fact is (for example an M&A consideration), who may use which part of
it, for what, and where, while the fact changes over time. All data and
destinations are synthetic.

## Units, items and versions (ENT-2501)

A unit records one business fact:

- **Fact state:** `CONSIDERING`, `ANNOUNCEMENT_PLANNED`, `ANNOUNCED`, `SIGNED`,
  `COMPLETED`, `TERMINATED`, `CORRECTED`, `WITHDRAWN` or `UNKNOWN`.
- **Items:** partial information inside a document. Each item has its own
  classification and publication flag.
- **Other fields:** purposes, business-valid time, owner, basis, recheck
  deadline, source version, retention period and legal hold.

Versions are append-only. Each version has a business-valid time and a
system-recorded time, so `infoAsOf` can rebuild what was valid at T as known
at S. Termination, correction and withdrawal never erase history.

Transitions follow a fixed table and need basis. Transitions that change what
may be disclosed (announcement, termination, completion, correction,
withdrawal) need a second person with the `info-approver` role. A fact never
becomes usable automatically when it is unknown, expired or overdue for
recheck.

## One decision for every use (ENT-2502)

`decide()` is called for reads, generation, approval, distribution requests
and every send attempt. It combines these inputs:

- Participation (the case information barrier) and item classification.
- Purpose, destination (`internal`, `public-presentation`, `external`) and the
  claimed fact (`planned`, `announced`, `signed`, `completed`).
- Publication evidence, state, version, freshness and pending changes.

Units the caller may not know about return `NOT_FOUND`, exactly as a missing
id does. This also applies to lists, counts and search by codename.

Derived artifacts (summaries, quotes, AI output, presentations, features,
simulations) record their lineage and the strictest source label. They are
decided again for the current reader and the current sources.

Distributions are sent by a worker that re-authorizes the requester with
current grants before each attempt. The order of cancel and send is fixed:

- A cancel before the send intent wins.
- A cancel or source change after it is recorded as `CORRECTION_REQUIRED`.
  The delivery is never hidden.

## Change events and freshness (ENT-2503)

Source changes arrive as events approved by the owner, each with a per-unit
sequence number:

- Duplicates are idempotent.
- A different payload under a used sequence is a `CONFLICT`.
- Gaps are buffered and flagged until they are filled or reconciled.
- Reconciliation never moves a unit back to an older source version.

When a unit changes, every registered dependent is marked: indexes, caches,
conversations, scheduled material, features, simulations and models.

- Most dependents become `STALE`.
- Models become `RESTRICTED_PENDING_RETRAIN`. A model can only be quarantined
  or retrained and revalidated. It is never recorded as having "forgotten"
  the data.

External distribution stops (`RECONCILE_REQUIRED`) when the source check is
older than the unit's allowed age, a gap is open, the recheck is overdue or
the state is unknown.

## M&A use (ENT-2504)

- **Search:** members can search everything they may see. Everyone else can
  search only published facts of public units, so a codename reveals nothing.
- **Termination:** forecasts and plans cannot use a terminated deal.
- **Erasure:** a unit can be erased only after its retention period and
  without a legal hold. Termination alone is never a reason to erase.
- **Separate facts:** announcement, signing and completion are separate facts
  for any use that claims them.

## Updates after announcement (ENT-2505)

An approved update plan is the obligation. It sets the channels (website, FAQ,
sales material, SNS, press wire), owner, deadline and items. Permission to
publish is decided separately.

The assigned owner prepares a draft internally. A different person with the
`channel-publisher` role publishes, and only after these checks:

- The official medium's evidence is present for the planned version digest.
- The content re-derived from the current facts equals the reviewed draft.

Each channel is a separate distribution, so partial success, unknown results,
retries and deduplication are tracked per channel. After a correction or
withdrawal, a retractable channel records `retracted` or `corrected`. A
non-retractable channel can only record `corrected` or
`notified-unrecoverable`.

## Screen

`/information` shows:

- Freshness: version and source version, check time and delay, failures,
  owner, recheck due and dependents.
- Search, unit detail with transitions and approvals, and use decisions.
- The per-channel state of update plans, with publication and remediation.
