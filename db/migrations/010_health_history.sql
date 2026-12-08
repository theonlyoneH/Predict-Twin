-- 010: downsampled health history (10-minute buckets) for real-speed remaining useful life and long-range charts.
-- health_scores keeps one row per second; this table keeps one row per machine per 10 minutes, so the RUL fit can
-- see days to months of trend in a few thousand points. Mean = health_sum / n. Buckets are aligned like
-- date_bin('10 minutes', ts, '2000-01-01') and the scorer's merge_history().
CREATE TABLE IF NOT EXISTS health_history (
  machine_id  INTEGER          NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  ts          TIMESTAMPTZ      NOT NULL,
  health_sum  DOUBLE PRECISION NOT NULL,
  health_min  REAL             NOT NULL,
  n           INTEGER          NOT NULL,
  PRIMARY KEY (machine_id, ts)
);

-- Where each RUL estimate came from: 'history' (10-minute history, real speed) or 'window' (scoring window).
ALTER TABLE health_scores ADD COLUMN IF NOT EXISTS rul_source TEXT;

-- Backfill from the per-second scores already stored.
INSERT INTO health_history (machine_id, ts, health_sum, health_min, n)
SELECT machine_id, date_bin('10 minutes', ts, TIMESTAMPTZ '2000-01-01'), sum(health_pct), min(health_pct), count(*)
FROM health_scores
WHERE health_pct IS NOT NULL
GROUP BY 1, 2
ON CONFLICT (machine_id, ts) DO NOTHING;
