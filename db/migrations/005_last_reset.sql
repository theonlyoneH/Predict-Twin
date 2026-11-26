-- 005: remember when each machine was last reset (part replaced), so the scoring
-- worker never seeds its history with readings from before the replacement.
ALTER TABLE machines ADD COLUMN IF NOT EXISTS last_reset_at TIMESTAMPTZ;
