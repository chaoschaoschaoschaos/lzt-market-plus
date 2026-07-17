CREATE TABLE IF NOT EXISTS listings (
  item_id BIGINT PRIMARY KEY,
  category TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  price_rub INTEGER NOT NULL,
  seller_id BIGINT,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  raw JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS listing_snapshots (
  id BIGSERIAL PRIMARY KEY,
  item_id BIGINT NOT NULL REFERENCES listings(item_id) ON DELETE CASCADE,
  price_rub INTEGER NOT NULL,
  seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  raw JSONB
);

CREATE INDEX IF NOT EXISTS listing_snapshots_item_seen_idx
  ON listing_snapshots (item_id, seen_at DESC);

CREATE INDEX IF NOT EXISTS listings_category_price_idx
  ON listings (category, price_rub);

CREATE INDEX IF NOT EXISTS listings_last_seen_idx
  ON listings (last_seen_at DESC);

CREATE TABLE IF NOT EXISTS raw_items (
  item_id BIGINT PRIMARY KEY,
  category TEXT NOT NULL,
  category_path TEXT,
  api_path TEXT,
  item_origin TEXT,
  resale_item_origin TEXT,
  scan_job TEXT,
  fetched_at TIMESTAMPTZ NOT NULL,
  raw JSONB NOT NULL
);

CREATE INDEX IF NOT EXISTS raw_items_category_idx
  ON raw_items (category);

CREATE INDEX IF NOT EXISTS raw_items_origin_idx
  ON raw_items (item_origin, resale_item_origin);

CREATE INDEX IF NOT EXISTS raw_items_raw_gin_idx
  ON raw_items USING GIN (raw);

CREATE TABLE IF NOT EXISTS normalized_items (
  item_id BIGINT PRIMARY KEY REFERENCES raw_items(item_id) ON DELETE CASCADE,
  segment_key TEXT NOT NULL,
  derived_category TEXT NOT NULL,
  norm_origin TEXT NOT NULL,
  price NUMERIC(14, 2) NOT NULL,
  rub_price NUMERIC(14, 2),
  price_with_fee NUMERIC(14, 2),
  account_age_days INTEGER,
  last_activity_gap_days INTEGER,
  listing_fresh_days INTEGER,
  content_value NUMERIC(14, 2),
  guarantee_flag SMALLINT NOT NULL DEFAULT 0,
  risk_flags JSONB NOT NULL DEFAULT '{}'::jsonb,
  seller_trust NUMERIC(10, 4),
  features JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_valid BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS normalized_items_segment_idx
  ON normalized_items (segment_key);

CREATE INDEX IF NOT EXISTS normalized_items_price_idx
  ON normalized_items (derived_category, norm_origin, price);

CREATE INDEX IF NOT EXISTS normalized_items_features_gin_idx
  ON normalized_items USING GIN (features);

CREATE TABLE IF NOT EXISTS category_features (
  segment_key TEXT NOT NULL,
  bucket_key TEXT NOT NULL,
  n INTEGER NOT NULL,
  median_log NUMERIC(14, 8) NOT NULL,
  q10_log NUMERIC(14, 8),
  q25_log NUMERIC(14, 8),
  q75_log NUMERIC(14, 8),
  q90_log NUMERIC(14, 8),
  mad_log NUMERIC(14, 8) NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (segment_key, bucket_key)
);

CREATE TABLE IF NOT EXISTS price_snapshots (
  item_id BIGINT NOT NULL REFERENCES raw_items(item_id) ON DELETE CASCADE,
  seen_at TIMESTAMPTZ NOT NULL,
  price NUMERIC(14, 2) NOT NULL,
  refreshed_date TIMESTAMPTZ,
  PRIMARY KEY (item_id, seen_at)
);

CREATE INDEX IF NOT EXISTS price_snapshots_seen_idx
  ON price_snapshots (seen_at DESC);

CREATE TABLE IF NOT EXISTS price_evaluations (
  item_id BIGINT PRIMARY KEY REFERENCES raw_items(item_id) ON DELETE CASCADE,
  fair_price NUMERIC(14, 2) NOT NULL,
  low_threshold NUMERIC(14, 2) NOT NULL,
  high_threshold NUMERIC(14, 2) NOT NULL,
  outer_low_threshold NUMERIC(14, 2),
  outer_high_threshold NUMERIC(14, 2),
  verdict TEXT NOT NULL,
  overpriced_score NUMERIC(8, 6) NOT NULL,
  underpriced_score NUMERIC(8, 6) NOT NULL,
  confidence NUMERIC(8, 6) NOT NULL,
  bucket_key TEXT NOT NULL,
  bucket_n INTEGER NOT NULL,
  evaluated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS price_evaluations_verdict_idx
  ON price_evaluations (verdict, confidence DESC);

CREATE TABLE IF NOT EXISTS explanations (
  item_id BIGINT NOT NULL REFERENCES price_evaluations(item_id) ON DELETE CASCADE,
  factor TEXT NOT NULL,
  direction SMALLINT NOT NULL,
  weight NUMERIC(12, 8) NOT NULL,
  human_text TEXT NOT NULL,
  PRIMARY KEY (item_id, factor)
);
