-- 006: machine timeline (resets, mode/speed changes, connection changes).
-- Alerts are merged in at query time from the alerts table.
CREATE TABLE IF NOT EXISTS machine_events (
  id BIGSERIAL PRIMARY KEY,
  machine_id INT NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  ts TIMESTAMPTZ NOT NULL DEFAULT now(),
  kind TEXT NOT NULL,
  detail JSONB
);
CREATE INDEX IF NOT EXISTS machine_events_machine_ts ON machine_events (machine_id, ts DESC);
