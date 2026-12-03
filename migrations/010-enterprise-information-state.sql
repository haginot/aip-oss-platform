-- Information state model (ENT-2501..2506): facts with business-valid time and
-- system-recorded time, item-level publication, case membership (information
-- barrier), derived artifacts with lineage, distributions, change events and
-- dependents that must be refreshed when the source changes.
CREATE TABLE enterprise_info_units (
 tenant text NOT NULL, id text NOT NULL, revision integer NOT NULL, scope jsonb NOT NULL,
 data jsonb NOT NULL, action_id text NOT NULL REFERENCES actions(id), PRIMARY KEY(tenant,id)
);
-- Append-only versions. superseded_at closes the system-time interval of a version.
CREATE TABLE enterprise_info_versions (
 tenant text NOT NULL, id text NOT NULL, version integer NOT NULL,
 valid_from timestamptz NOT NULL, recorded_at timestamptz NOT NULL, superseded_at timestamptz,
 data jsonb NOT NULL, action_id text REFERENCES actions(id), PRIMARY KEY(tenant,id,version)
);
CREATE TABLE enterprise_info_members (
 tenant text NOT NULL, unit text NOT NULL, principal text NOT NULL, PRIMARY KEY(tenant,unit,principal)
);
CREATE TABLE enterprise_info_events (
 tenant text NOT NULL, unit text NOT NULL, source_sequence integer NOT NULL, digest text NOT NULL,
 state text NOT NULL CHECK(state IN ('APPLIED','BUFFERED')), event jsonb NOT NULL, received_at timestamptz NOT NULL,
 PRIMARY KEY(tenant,unit,source_sequence)
);
CREATE TABLE enterprise_info_artifacts (
 tenant text NOT NULL, id text NOT NULL, kind text NOT NULL, scope jsonb NOT NULL,
 data jsonb NOT NULL, action_id text NOT NULL REFERENCES actions(id), PRIMARY KEY(tenant,id)
);
CREATE TABLE enterprise_info_dependents (
 tenant text NOT NULL, id text NOT NULL, unit text NOT NULL, kind text NOT NULL,
 state text NOT NULL, data jsonb NOT NULL, PRIMARY KEY(tenant,id)
);
CREATE TABLE enterprise_info_distributions (
 tenant text NOT NULL, id text NOT NULL, artifact text NOT NULL, destination text NOT NULL,
 operation_id text NOT NULL UNIQUE, state text NOT NULL, data jsonb NOT NULL,
 action_id text NOT NULL REFERENCES actions(id), PRIMARY KEY(tenant,id)
);
-- Post-announcement update plans (ENT-2505): approved obligations per channel,
-- separate from the permission to publish, with per-channel results and remediation.
CREATE TABLE enterprise_info_update_plans (
 tenant text NOT NULL, id text NOT NULL, unit text NOT NULL, revision integer NOT NULL,
 state text NOT NULL CHECK(state IN ('PROPOSED','APPROVED','REJECTED')),
 data jsonb NOT NULL, action_id text NOT NULL REFERENCES actions(id), PRIMARY KEY(tenant,id)
);
