-- 012: data retention. Old per-second readings and health scores are deleted in small batches by the backend
-- (backend/src/retention.ts); each run is logged here so the admin "System" page can show what was removed.
CREATE TABLE IF NOT EXISTS retention_runs (
  id           BIGSERIAL PRIMARY KEY,
  started_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at  TIMESTAMPTZ,
  trigger      TEXT        NOT NULL CHECK (trigger IN ('schedule', 'manual')),
  raw_cutoff   TIMESTAMPTZ,          -- readings / health_scores older than this were deleted (null: kept)
  history_cutoff TIMESTAMPTZ,        -- health_history older than this was deleted (null: kept)
  deleted      JSONB       NOT NULL DEFAULT '{}'::jsonb,   -- rows deleted per table
  error        TEXT,
  requested_by TEXT
);
CREATE INDEX IF NOT EXISTS retention_runs_started ON retention_runs (started_at DESC);
