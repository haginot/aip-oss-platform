# Lifecycle definitions

Uniform enterprise use cases (ENT-801 to ENT-2304) run on one governed engine,
`src/enterprise/lifecycle.mjs`. Each use case is a JSON definition in
`config/enterprise/lifecycles/<ISSUE>.json`. The engine enforces every stage,
role and control on the server. Definitions and the browser never grant
authority.

All data is synthetic. External effects go only to the local reference ledger
(`scripts/enterprise/reference/effects.mjs`). No real publication, delivery,
payment or personal data is used.

## File layout

| File | Purpose |
|---|---|
| `config/enterprise/lifecycles/ENT-xxx.json` | Definition (file name must equal `issueId`) |
| `tests/enterprise/ENT-xxx.test.mjs` | `lifecycleContractSuite('ENT-xxx')` |
| `tests/enterprise/ENT-xxx.browser.test.mjs` | `lifecycleBrowserSuite('ENT-xxx')` |

Run one use case:

```bash
mise exec -- node --test tests/enterprise/ENT-801.test.mjs tests/enterprise/ENT-801.browser.test.mjs
```

## Traceability to the original acceptance criteria

The contract suite reads `work/enterprise/backlog.json` and fails unless:

- the stage labels, joined in order, equal the flow in AC-01
  (`起案→事実確認→…` before ` を合成データの実画面/APIから完走する。`);
- every counterexample in AC-02 (`反例: A・B を再現し…`) is the
  `counterexample` text of at least one control. Extra controls are allowed.

## Schema

```json
{
  "schemaVersion": 1,
  "issueId": "ENT-801",
  "id": "ent-801-press-release",
  "version": "1.0.0",
  "title": "プレスリリース",
  "department": "広報・PR",
  "governance": {
    "owner": "…", "assignee": "…", "approvers": ["…"],
    "classification": "CONFIDENTIAL",
    "purpose": "press-release", "retention": "P10Y", "jurisdiction": ["JP"],
    "externalEffect": "…", "cancellation": "…", "recovery": "…"
  },
  "attributes": {"name": {"type": "string|integer|boolean|strings|date", "label": "…", "required": true}},
  "stages": [{"id": "draft", "label": "起案", "kind": "start", "roles": ["pr"]}],
  "controls": [{"type": "…", "counterexample": "…"}],
  "fixture": {"attributes": {}}
}
```

- `id` and role ids match `[-a-zA-Z0-9_.:]{1,128}`. The `id` convention is
  `ent-<number>-<english-slug>`.
- `classification`: `CONFIDENTIAL` by default, `STRICT` for HR, health,
  whistleblowing, legal privilege and personal-data requests, `RESTRICTED` for
  inside information such as M&A. The case scope must carry the same label.
- `retention` is an ISO 8601 period such as `P7Y`. `jurisdiction` lists ISO
  country codes.
- `governance` text is Japanese. It must state that effects are synthetic and
  that company, legal and industry specifics need deployment-owner validation
  where relevant.
- `attributes`: at most 24. Types are `string` (≤500 chars), `integer`,
  `boolean`, `strings` (list of strings) and `date` (`YYYY-MM-DD` or
  `YYYY-MM-DDTHH:MM:SSZ`).
- `fixture.attributes` must be valid synthetic sample values for every
  required attribute. They must satisfy every control in the positive path.

### Stages

3–10 stages. The first stage has `kind: "start"`, and the case creator
completes it on creation.

| kind | Who completes it | Notes |
|---|---|---|
| `start` | creator (`roles` optional) | Re-completed only after a return to the start |
| `task` | a holder of one of `roles` | `edit: true` allows title, content and attribute changes |
| `approval` | `quorum` distinct holders of `roles` | The creator never approves. Votes bind the exact content |
| `effect` | any actor with the action permission, then the worker dispatches | `destination` names the synthetic reference destination. Optional `payload` lists the only attributes sent |

`RETURN` on an approval sends the case back to the previous working stage. Effects that were already accepted are skipped and never sent again.

An approval stage with `distinctRoles: true` needs at least one approving vote from each listed role (for example legal *and* IR), so `quorum` must be at least the number of roles.

Test harness convention: the creator holds only the start-stage roles. Three
performers (`manager`, `reviewer`, `publisher`) hold every non-start role. A
same-department outsider (`operator`) holds none. Use `quorum` 1 or 2, and
ensure segregation rules never need more than three distinct performers.

### Controls

Every control needs `type` and `counterexample` (≤120 chars). Stage parameters
must name existing stages and attribute parameters existing attributes.

| type | Parameters | Enforcement | Authoring constraints |
|---|---|---|---|
| `approvedVersion` | `approval`, `effect` | The effect stage needs the current content digest to equal the digest approved at `approval`. A later change makes the approval stale | `approval` is an approval stage before the `effect` stage |
| `embargo` | `until`, optional `participantsAttribute`, `permanent` | Until `until` completes, non-participants see neither the title, content nor attributes in read or list. With `participantsAttribute` (an insider list) holding a stage role is not enough. With `permanent: true` the restriction stays after `until` (need to know) | `until` is a task stage, not the start |
| `notBefore` | `attribute` (date), `stages` | A stage cannot complete before the date | Fixture date in the past (for example `2000-04-01T00:00:00Z`). Stages exclude the start |
| `deadline`, `validity` | `attribute` (date), `stages` | A stage cannot complete after the date | Fixture date far in the future (`2099-12-31T00:00:00Z`) |
| `audience` | `attribute` (strings), `allowed` | Every value must be in `allowed` | Fixture values are a subset of `allowed` |
| `immutableAfter` | `stage`, optional `attributes` | Once `stage` is complete, content edits (or the listed attributes) are rejected | Put an `edit` stage after `stage` to exercise it |
| `evidenceRequired` | `stage` | Completing `stage` requires at least one evidence item | `stage` is a task |
| `subset` | `attribute`, `of` | Every value of `attribute` must be in `of` (for example covered items within the inventory) | Fixture values are a subset |
| `segregation` | `stages`, optional `includeCreator` (default true) | Actors of the listed stages and the creator must all differ | At most 3 distinct performers needed overall |
| `limit` | `attribute` (integer), `stages`, `max` or `limitAttribute` | The value must not exceed the maximum, checked at creation, on edits and at `stages` | Fixture value ≤ maximum |
| `unique` | `attributes` (strings), optional `includeCompleted` | One case per business key; cancellation releases it, completion releases it unless `includeCompleted: true` (no second payment or refund after the first completed). PostgreSQL enforces it | Use string attributes only. The harness appends a per-case suffix |
| `consent` | `subjectAttribute`, `purpose`, `stages` | Every data subject needs a `GRANTED` consent record for `purpose` at those stages | Fixture subjects are synthetic ids |
| `boundary` | `attribute` (strings `owner:id`), `ownerAttribute` | Every reference must belong to the case owner (customer, company or store) | Fixture references use the fixture owner prefix |
| `qualification` | `stage`, `qualification`, optional `attribute` | The actor needs an unexpired qualification record; with `attribute`, every principal listed there needs it too | `stage` is a task or approval |
| `identityVerified` | `verify`, `stages` | The `verify` task must be completed by someone other than the requester before `stages` | `verify` is a task before `stages` |
| `conflict` | `stages`, `attribute` (strings), optional `hideFromRelated` | Actors listed as related parties, or with a registered relationship to the creator, are denied. The list is append-only. With `hideFromRelated: true` they cannot read or list the case either (information wall) | Fixture parties are synthetic ids, never the performers |
| `splitThreshold` | `attribute` (integer), `threshold`, `approval`, `role` | When the requester's open cases together exceed `threshold`, approvers need `role` | Fixture value well below `threshold` |
| `jurisdiction` | `attribute` (string), `allowed`, optional `allowedAttribute` | The value must be in `allowed` and in the case's own allowed list | Fixture value valid |
| `verifiedChange` | `attribute`, `verify` | Changing the attribute requires `verify` to be completed by someone who did no earlier stage | Needs an `edit` task before `verify`. Keep `verify` close to it |
| `downgrade` | `attribute` (string), `order` (low→high), `stage` | Lowering the value is allowed only at `stage` | `stage` is an `edit` task, not the first stage after start |
| `redaction` | `patterns` (regex), `example` | Text matching a pattern (secrets, personal data) is rejected | `example` must match a pattern |
| `purpose` | `allowed` | Reads must declare an allowed purpose | `allowed` includes `governance.purpose` |
| `minimumGroup` | `k`, `attribute` | Aggregate reports suppress groups smaller than `k` | `attribute` is a free-form string |
| `grantWhileActive` | `attribute` (strings), `from`, optional `until` | Access granted after `from` ends when `until` completes, or when the case completes or is cancelled | `from` is not the last stage |
| `match` | `left`, `right` | Both attributes must be equal; lists are compared as sets | Same type, equal fixture values |
| `sum` | `total`, `parts` (integers) | The parts must add up to the total | Consistent fixture |
| `prohibited` | `attribute`, `values` | Listed values (sanctioned parties, excluded criteria) are denied | Fixture avoids `values` |
| `systemSample` | `population`, `sample` (strings), `size`, `stage` | The sample must equal the deterministic system sample for the case | Fixture population has more than `size` items |
| `terminal` | none | Completed or cancelled cases reject every further command and effect | — |
| `concurrency` | none | Two commands on the same revision: one wins, the other gets CONFLICT. A case cannot be cancelled while an external effect is pending | At least two performers can act at the first stage after start |

Stage order is always enforced: no stage can be skipped, and every write needs
the current revision. When a stage completion also edits values, the stage's
controls must pass on both the stored and the edited values, so a value cannot
be changed in the same command to clear a control. `limit` is also checked at
approval stages listed in its `stages`.

## Recording the operational definitions (AC-03)

`governance` holds the owner, assignee, approvers, classification, purpose,
retention period, jurisdiction, external effect, and the cancellation and
recovery conditions. The screen shows them, and `lifecycleDefinitions` returns
them. Each command is recorded in the Action table, the hash-chained audit log
and the recovery journal.

## Cross-department flows (ENT-701)

A department can start a case from the handoff it accepted on a journey
(`journeyCreate` → `handoffOffer` → `handoffAccept` on `/controls`). The receiving
desk passes `handoff: {journey, eventId}` to `lifecycleCreate` (on `/lifecycle`, the
"部門間の引継ぎから起案" fields). The engine binds the case only when, in the same
transaction:

- the event is the journey's latest accepted step and the journey is not cancelled;
- the accepted step's department is the department of the new case (otherwise `NOT_FOUND`);
- the offered reference is a `COMPLETED` case of the offering department (otherwise `INVALID_STATE`);
- no other case is bound to the same event (`CONFLICT`, also enforced by a unique index).

The binding (`journey`, `flow`, `eventId`, `sequence`, `upstream`, `upstreamDigest`) is
stored in the case, shown by `lifecycleRead` and recorded as `HANDOFF_BOUND` in its
history. The receiving department never gains read access to the upstream case; it
only receives its identifier through the offer.

The five synthetic flows are declared in `config/enterprise/flows/*.json` (steps with
definition, department and label). `tests/enterprise/cross-domain/flow-harness.mjs`
adds one desk principal per department (own department only, start roles of its
steps) and runs each flow through the API; `flow-browser.mjs` operates the handoff on
the real screens.

## Audit view (ENT-701)

`lifecycleAudit {id}` requires the `audit` operation and the case's scope. It verifies
the whole hash-chained audit log (`INCONSISTENT_STATE` on any break) and returns the
case's status, approvals (with whether each still matches the current version), stage
completions (actor, time, number of evidence items), effects, handoff, history and the
committed commands for the case from the audit log. It returns a digest of the content,
never the title, content or attributes.
