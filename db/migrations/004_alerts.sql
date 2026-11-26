-- 004: alerts raised by the rule engine (AI, plant thresholds, system).
CREATE TABLE IF NOT EXISTS alerts (
  id BIGSERIAL PRIMARY KEY,
  machine_id INT NOT NULL REFERENCES machines(id),
  rule_id TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('info','warning','critical')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','acknowledged','resolved')),
  source TEXT NOT NULL CHECK (source IN ('ai','threshold','system')),
  message TEXT NOT NULL,
  value REAL, threshold REAL,
  raised_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  acknowledged_at TIMESTAMPTZ, acknowledged_by TEXT,
  resolved_at TIMESTAMPTZ,
  resolved_reason TEXT                       -- 'auto' | 'manual' | 'reset'
);
CREATE UNIQUE INDEX IF NOT EXISTS alerts_one_open_per_rule
  ON alerts (machine_id, rule_id) WHERE status <> 'resolved';
CREATE INDEX IF NOT EXISTS alerts_machine_raised ON alerts (machine_id, raised_at DESC);
