-- Business planning, probabilistic simulation and forecasting (ENT-2401..2415).
-- Semantic definitions: one immutable row per entity type and version (ENT-2411).
CREATE TABLE enterprise_planning_definitions (
 tenant text NOT NULL, type text NOT NULL, version integer NOT NULL, data jsonb NOT NULL,
 recorded_at timestamptz NOT NULL, action_id text NOT NULL REFERENCES actions(id), PRIMARY KEY(tenant,type,version)
);
-- Bitemporal planning records. valid_from/valid_to is the business period;
-- recorded_at is when the value became available (never after ingestion);
-- superseded_at closes the availability interval of a corrected version.
CREATE TABLE enterprise_planning_records (
 tenant text NOT NULL, id text NOT NULL, version integer NOT NULL, type text NOT NULL, definition_version integer NOT NULL,
 scope jsonb NOT NULL, valid_from timestamptz NOT NULL, valid_to timestamptz NOT NULL, recorded_at timestamptz NOT NULL,
 ingested_at timestamptz NOT NULL, superseded_at timestamptz, data jsonb NOT NULL,
 action_id text NOT NULL REFERENCES actions(id), PRIMARY KEY(tenant,id,version),
 FOREIGN KEY(tenant,type,definition_version) REFERENCES enterprise_planning_definitions(tenant,type,version),
 CHECK(recorded_at<=ingested_at), CHECK(valid_from<valid_to)
);
CREATE INDEX enterprise_planning_records_type ON enterprise_planning_records(tenant,type,recorded_at);
-- Planning objects: derived artifacts, models, jobs, forecasts, budgets, plans,
-- comparisons, decisions, proposals and rolling forecasts. History is append-only.
CREATE TABLE enterprise_planning_objects (
 tenant text NOT NULL, id text NOT NULL, kind text NOT NULL, revision integer NOT NULL, scope jsonb NOT NULL,
 state text NOT NULL, data jsonb NOT NULL, action_id text NOT NULL REFERENCES actions(id), PRIMARY KEY(tenant,id)
);
CREATE INDEX enterprise_planning_objects_kind ON enterprise_planning_objects(tenant,kind);
CREATE TABLE enterprise_planning_history (
 tenant text NOT NULL, id text NOT NULL, revision integer NOT NULL, at timestamptz NOT NULL, actor text NOT NULL,
 event jsonb NOT NULL, action_id text NOT NULL REFERENCES actions(id), PRIMARY KEY(tenant,id,revision)
);
-- Simulation chunks: one row per job, attempt and chunk. A retry is a new
-- attempt, so partial results of retries or parallel runners cannot be mixed.
CREATE TABLE enterprise_planning_chunks (
 tenant text NOT NULL, job text NOT NULL, attempt integer NOT NULL, chunk integer NOT NULL,
 digest text NOT NULL, meta jsonb NOT NULL, payload bytea NOT NULL,
 action_id text NOT NULL REFERENCES actions(id), PRIMARY KEY(tenant,job,attempt,chunk)
);
-- Reflection of an approved decision into change proposals: one row per decision
-- and target, so duplicate events and restarts cannot create a second proposal.
CREATE TABLE enterprise_planning_reflections (
 tenant text NOT NULL, decision text NOT NULL, target text NOT NULL, decision_revision integer NOT NULL,
 proposal text NOT NULL, state text NOT NULL, data jsonb NOT NULL,
 action_id text NOT NULL REFERENCES actions(id), PRIMARY KEY(tenant,decision,target)
);
-- Defence in depth: an approved simulation result or forecast model is never
-- replaced or deleted, whatever code path attempts it.
CREATE FUNCTION enterprise_planning_approved_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.kind IN ('job','forecast') AND OLD.state='APPROVED' AND (TG_OP='DELETE' OR NEW.state<>'APPROVED' OR NEW.data->'resultDigest' IS DISTINCT FROM OLD.data->'resultDigest' OR NEW.data->'approval' IS DISTINCT FROM OLD.data->'approval') THEN
  RAISE EXCEPTION 'approved planning result is immutable' USING ERRCODE='23514';
 END IF;
 -- A confirmed budget is changed only through approved change proposals (new objects).
 IF OLD.kind='budget' AND OLD.state='CONFIRMED' AND (TG_OP='DELETE' OR NEW.state<>'CONFIRMED' OR NEW.data IS DISTINCT FROM OLD.data) THEN
  RAISE EXCEPTION 'confirmed planning object is immutable' USING ERRCODE='23514';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER enterprise_planning_approved_guard BEFORE UPDATE OR DELETE ON enterprise_planning_objects
 FOR EACH ROW EXECUTE FUNCTION enterprise_planning_approved_guard();
CREATE FUNCTION enterprise_planning_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'planning history, chunks and definitions are append-only' USING ERRCODE='23514';
END $$;
CREATE TRIGGER enterprise_planning_history_append_only BEFORE UPDATE OR DELETE ON enterprise_planning_history
 FOR EACH ROW EXECUTE FUNCTION enterprise_planning_append_only();
CREATE TRIGGER enterprise_planning_chunks_append_only BEFORE UPDATE OR DELETE ON enterprise_planning_chunks
 FOR EACH ROW EXECUTE FUNCTION enterprise_planning_append_only();
CREATE TRIGGER enterprise_planning_definitions_append_only BEFORE UPDATE OR DELETE ON enterprise_planning_definitions
 FOR EACH ROW EXECUTE FUNCTION enterprise_planning_append_only();
