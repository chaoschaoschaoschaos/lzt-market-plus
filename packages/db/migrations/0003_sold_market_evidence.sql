CREATE TABLE IF NOT EXISTS listing_outcomes (
  item_id BIGINT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('active', 'sold', 'closed', 'removed', 'unknown')),
  final_price_rub INTEGER,
  first_seen_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ,
  sold_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ,
  time_to_sale_hours NUMERIC(14, 2),
  source TEXT NOT NULL DEFAULT 'indexer',
  raw JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS listing_outcomes_status_sold_idx
  ON listing_outcomes (status, sold_at DESC);

CREATE INDEX IF NOT EXISTS listing_outcomes_final_price_idx
  ON listing_outcomes (final_price_rub)
  WHERE status = 'sold';

CREATE TABLE IF NOT EXISTS sold_category_features (
  segment_key TEXT NOT NULL,
  bucket_key TEXT NOT NULL,
  n INTEGER NOT NULL,
  median_log NUMERIC(14, 8) NOT NULL,
  q10_log NUMERIC(14, 8),
  q25_log NUMERIC(14, 8),
  q75_log NUMERIC(14, 8),
  q90_log NUMERIC(14, 8),
  mad_log NUMERIC(14, 8) NOT NULL,
  median_time_to_sale_hours NUMERIC(14, 2),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (segment_key, bucket_key)
);

CREATE INDEX IF NOT EXISTS sold_category_features_size_idx
  ON sold_category_features (n DESC);
