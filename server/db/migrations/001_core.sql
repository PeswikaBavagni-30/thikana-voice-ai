-- Phase 1: persistence for calls, jobs, custom pins and the audit log.
-- Calls and jobs are stored as JSONB snapshots plus indexed key columns, so the
-- in-memory domain objects round-trip without a mapping layer.

CREATE TABLE IF NOT EXISTS schema_migrations (
  name        TEXT PRIMARY KEY,
  applied_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS calls (
  id          TEXT PRIMARY KEY,
  status      TEXT NOT NULL,
  urgent      BOOLEAN NOT NULL DEFAULT false,
  data        JSONB NOT NULL,
  started_at  TIMESTAMPTZ NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS calls_updated_idx ON calls (updated_at DESC);
CREATE INDEX IF NOT EXISTS calls_status_idx  ON calls (status);

CREATE TABLE IF NOT EXISTS jobs (
  id          TEXT PRIMARY KEY,
  unit_id     TEXT NOT NULL,
  call_id     TEXT,
  status      TEXT NOT NULL,
  data        JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS jobs_unit_idx ON jobs (unit_id, created_at DESC);
-- A unit can hold only one open job (also enforced in dispatch.js).
CREATE UNIQUE INDEX IF NOT EXISTS jobs_one_active_per_unit
  ON jobs (unit_id) WHERE status IN ('assigned', 'accepted');

CREATE TABLE IF NOT EXISTS custom_landmarks (
  id          TEXT PRIMARY KEY,
  data        JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS events (
  id          BIGINT PRIMARY KEY,
  at          TIMESTAMPTZ NOT NULL,
  type        TEXT NOT NULL,
  entity      TEXT,
  entity_id   TEXT,
  actor       TEXT NOT NULL,
  data        JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS events_entity_idx ON events (entity_id, at);

-- Audit log is append-only: block UPDATE and DELETE at the database level.
CREATE OR REPLACE FUNCTION events_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'events is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS events_no_update ON events;
CREATE TRIGGER events_no_update BEFORE UPDATE OR DELETE ON events
  FOR EACH ROW EXECUTE FUNCTION events_append_only();
