-- Declarative business lifecycles supplement the existing object / Action / Outbox / Audit path.
CREATE TABLE enterprise_lifecycle (
 tenant text NOT NULL, id text NOT NULL REFERENCES objects(id),
 definition text NOT NULL, version text NOT NULL,
 revision integer NOT NULL, data jsonb NOT NULL,
 business_key text, active boolean NOT NULL DEFAULT true,
 action_id text NOT NULL REFERENCES actions(id), PRIMARY KEY(tenant,id)
);
-- A business key (for example an invoice or refund reference) may be held by one case
-- per lifecycle definition. The engine releases it on cancellation, and on completion
-- unless the definition keeps it for the whole history. Enforced by PostgreSQL.
CREATE UNIQUE INDEX enterprise_lifecycle_business_key ON enterprise_lifecycle(tenant,definition,business_key) WHERE business_key IS NOT NULL;
CREATE TABLE enterprise_lifecycle_effects (
 tenant text NOT NULL, id text NOT NULL, stage text NOT NULL,
 operation_id text NOT NULL UNIQUE, action_id text NOT NULL REFERENCES actions(id),
 event jsonb NOT NULL, digest text NOT NULL,
 state text NOT NULL CHECK(state IN ('READY','UNKNOWN','ACCEPTED')), receipt jsonb,
 PRIMARY KEY(tenant,id,stage)
);
-- Role, consent, qualification and relationship records used by lifecycle controls.
CREATE TABLE enterprise_lifecycle_registry (
 tenant text NOT NULL, kind text NOT NULL CHECK(kind IN ('role','consent','qualification','relationship')),
 key text NOT NULL, data jsonb NOT NULL, action_id text NOT NULL REFERENCES actions(id),
 PRIMARY KEY(tenant,kind,key)
);
-- Evidence-grounded drafts (ENT-605). A draft never executes anything; only a
-- human confirmation turns a PROPOSED draft into a lifecycle case.
CREATE TABLE enterprise_lifecycle_drafts (
 tenant text NOT NULL, id text NOT NULL, definition text NOT NULL, version text NOT NULL,
 revision integer NOT NULL, scope jsonb NOT NULL,
 state text NOT NULL CHECK(state IN ('PROPOSED','HELD','CONFIRMED')),
 data jsonb NOT NULL, action_id text NOT NULL REFERENCES actions(id), PRIMARY KEY(tenant,id)
);
-- A journey handoff step starts at most one lifecycle case (ENT-701).
CREATE UNIQUE INDEX enterprise_lifecycle_handoff ON enterprise_lifecycle(tenant,(data->'handoff'->>'eventId')) WHERE data ? 'handoff';
