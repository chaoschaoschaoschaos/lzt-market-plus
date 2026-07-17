ALTER TABLE price_evaluations
  ADD COLUMN IF NOT EXISTS outer_low_threshold NUMERIC(14, 2),
  ADD COLUMN IF NOT EXISTS outer_high_threshold NUMERIC(14, 2);
