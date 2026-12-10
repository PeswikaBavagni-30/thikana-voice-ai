-- Ambulance fleet state for the "Nearby ambulances" module.
-- Positions and statuses of DEMO units (data/fleet.json is the seed; this keeps changes).
CREATE TABLE IF NOT EXISTS ambulances (
  ambulance_id  TEXT PRIMARY KEY,
  label         TEXT NOT NULL,
  latitude      DOUBLE PRECISION,
  longitude     DOUBLE PRECISION,
  status        TEXT NOT NULL CHECK (status IN ('available', 'busy', 'off_duty')),
  vehicle_type  TEXT NOT NULL DEFAULT 'BLS',
  last_updated  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ambulances_status_idx ON ambulances (status);

-- Which ambulance went to which emergency: the jobs table already holds this
-- (one active job per unit is enforced there), exposed here under the usual name.
CREATE OR REPLACE VIEW assignments AS
  SELECT id AS assignment_id, unit_id AS ambulance_id, call_id, status,
         data->'destination' AS incident, created_at, updated_at
  FROM jobs;
