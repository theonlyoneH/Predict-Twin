-- First-boot schema for docker compose. Identical to db/migrations/001_init.sql;
-- the backend's migration runner applies 001 (no-op here) and every later migration.

CREATE TABLE IF NOT EXISTS machines (
  id          SERIAL PRIMARY KEY,
  name        TEXT        NOT NULL UNIQUE,
  location    TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sensor_readings (
  id           BIGSERIAL PRIMARY KEY,
  machine_id   INTEGER     NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  ts           TIMESTAMPTZ NOT NULL,
  temperature  REAL,
  vibration    REAL,
  "current"    REAL,
  rpm          REAL,
  -- OPC UA status severity of the merged row: 0 good, 1 uncertain (incl. a
  -- forward-filled value), 2 bad
  quality      SMALLINT    NOT NULL DEFAULT 0,
  -- Simulator mode at the time of the reading. Ground truth for ML
  -- train/test splits only; a real machine would not expose this.
  sim_mode     TEXT,
  -- Hidden wear variable w (0..1) from the simulator, same caveat as sim_mode.
  sim_wear     REAL
);
CREATE INDEX IF NOT EXISTS sensor_readings_machine_ts_idx
  ON sensor_readings (machine_id, ts DESC);

-- Created now, filled by the live scoring loop in phase 2.
CREATE TABLE IF NOT EXISTS health_scores (
  id             BIGSERIAL PRIMARY KEY,
  machine_id     INTEGER     NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  ts             TIMESTAMPTZ NOT NULL,
  anomaly_score  REAL,
  health_pct     REAL,
  failure_risk   REAL,
  model_version  TEXT
);
CREATE INDEX IF NOT EXISTS health_scores_machine_ts_idx
  ON health_scores (machine_id, ts DESC);

INSERT INTO machines (name, location)
VALUES ('M1', 'Simulated line - Bay 1')
ON CONFLICT (name) DO NOTHING;

-- Databases created before sim_wear was added.
ALTER TABLE sensor_readings ADD COLUMN IF NOT EXISTS sim_wear REAL;
