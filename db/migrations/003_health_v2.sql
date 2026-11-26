-- 003: v2 model outputs in health_scores; one row per machine per second.
ALTER TABLE health_scores
  ADD COLUMN IF NOT EXISTS md_score REAL,
  ADD COLUMN IF NOT EXISTS if_health REAL,
  ADD COLUMN IF NOT EXISTS early_warning BOOLEAN,
  ADD COLUMN IF NOT EXISTS contributions JSONB,
  ADD COLUMN IF NOT EXISTS deviation_sigma JSONB,
  ADD COLUMN IF NOT EXISTS ttf_real_s REAL;
CREATE UNIQUE INDEX IF NOT EXISTS health_scores_machine_ts_uq ON health_scores (machine_id, ts);
