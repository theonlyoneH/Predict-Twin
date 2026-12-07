-- 009: remaining-useful-life band (P10 / P90 in real seconds) next to the point estimate ttf_real_s.
ALTER TABLE health_scores ADD COLUMN IF NOT EXISTS rul_low_s DOUBLE PRECISION;
ALTER TABLE health_scores ADD COLUMN IF NOT EXISTS rul_high_s DOUBLE PRECISION;
