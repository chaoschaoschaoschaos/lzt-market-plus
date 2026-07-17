#!/usr/bin/env node

const { Client } = require("pg");
const { buildBucketKeys, numeric } = require("./pricing-buckets");

const CONFIG = {
  databaseUrl: process.env.DATABASE_URL || "postgres://lzt:lzt@127.0.0.1:5432/lzt_market_plus",
  category: (process.env.LZT_STATS_CATEGORY || "all").trim().toLowerCase(),
  minBucketSize: Math.max(2, Number(process.env.LZT_SOLD_STATS_MIN_BUCKET_SIZE || 5)),
  minFitPrice: Math.max(0, Number(process.env.LZT_STATS_MIN_FIT_PRICE || 25)),
  maxFitPrice: Math.max(0, Number(process.env.LZT_STATS_MAX_FIT_PRICE || 500_000)),
  minMadLog: Math.max(0.01, Number(process.env.LZT_STATS_MIN_MAD_LOG || 0.15)),
};

function isAllCategories() { return !CONFIG.category || CONFIG.category === "all" || CONFIG.category === "*"; }
function quantile(values, q) {
  if (!values.length) return null;
  const index = (values.length - 1) * Math.min(1, Math.max(0, q));
  const low = Math.floor(index);
  const high = Math.ceil(index);
  return values[low] + ((values[high] ?? values[low]) - values[low]) * (index - low);
}
function median(values) { return quantile(values, 0.5); }
function mad(values, center) {
  const deviations = values.map((value) => Math.abs(value - center)).sort((a, b) => a - b);
  return Math.max(median(deviations) || 0, CONFIG.minMadLog);
}
function key(segmentKey, bucketKey) { return `${segmentKey}\u0000${bucketKey}`; }
function add(groups, segmentKey, bucketKey, logPrice, hours) {
  const groupKey = key(segmentKey, bucketKey);
  const group = groups.get(groupKey) || { logs: [], hours: [] };
  group.logs.push(logPrice);
  if (Number.isFinite(hours) && hours >= 0) group.hours.push(hours);
  groups.set(groupKey, group);
}
function buildRows(groups) {
  const rows = [];
  for (const [groupKey, group] of groups) {
    if (group.logs.length < CONFIG.minBucketSize) continue;
    group.logs.sort((a, b) => a - b);
    group.hours.sort((a, b) => a - b);
    const [segmentKey, bucketKey] = groupKey.split("\u0000");
    const center = median(group.logs);
    rows.push({
      segment_key: segmentKey,
      bucket_key: bucketKey,
      n: group.logs.length,
      median_log: center,
      q10_log: quantile(group.logs, 0.1),
      q25_log: quantile(group.logs, 0.25),
      q75_log: quantile(group.logs, 0.75),
      q90_log: quantile(group.logs, 0.9),
      mad_log: mad(group.logs, center),
      median_time_to_sale_hours: group.hours.length ? median(group.hours) : null,
    });
  }
  return rows;
}

async function main() {
  const client = new Client({ connectionString: CONFIG.databaseUrl });
  await client.connect();
  try {
    const result = await client.query(
      `
        SELECT n.item_id, n.segment_key, n.derived_category, n.content_value,
               n.account_age_days, n.features,
               o.final_price_rub AS sold_price,
               o.time_to_sale_hours
        FROM normalized_items n
        JOIN listing_outcomes o ON o.item_id = n.item_id
        WHERE o.status = 'sold'
          AND o.final_price_rub > 0
          AND n.is_valid = true
          AND ($1::text IS NULL OR n.derived_category = $1)
      `,
      [isAllCategories() ? null : CONFIG.category]
    );
    const groups = new Map();
    for (const row of result.rows) {
      const price = numeric(row.sold_price);
      if (price == null || price < CONFIG.minFitPrice || (CONFIG.maxFitPrice && price > CONFIG.maxFitPrice)) continue;
      const logPrice = Math.log1p(price);
      const hours = Number(row.time_to_sale_hours);
      for (const bucketKey of buildBucketKeys(row)) {
        add(groups, row.segment_key, bucketKey, logPrice, hours);
        add(groups, `${row.derived_category}|all`, bucketKey, logPrice, hours);
      }
    }
    const rows = buildRows(groups);
    if (isAllCategories()) await client.query("DELETE FROM sold_category_features");
    else await client.query("DELETE FROM sold_category_features WHERE segment_key LIKE $1", [`${CONFIG.category}|%`]);
    for (const row of rows) {
      await client.query(
        `
          INSERT INTO sold_category_features (
            segment_key,bucket_key,n,median_log,q10_log,q25_log,q75_log,q90_log,mad_log,median_time_to_sale_hours,updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now())
          ON CONFLICT (segment_key,bucket_key) DO UPDATE SET
            n=EXCLUDED.n, median_log=EXCLUDED.median_log, q10_log=EXCLUDED.q10_log,
            q25_log=EXCLUDED.q25_log, q75_log=EXCLUDED.q75_log, q90_log=EXCLUDED.q90_log,
            mad_log=EXCLUDED.mad_log, median_time_to_sale_hours=EXCLUDED.median_time_to_sale_hours,
            updated_at=now()
        `,
        [row.segment_key,row.bucket_key,row.n,row.median_log,row.q10_log,row.q25_log,row.q75_log,row.q90_log,row.mad_log,row.median_time_to_sale_hours]
      );
    }
    console.log(`Sold source rows: ${result.rowCount}`);
    console.log(`Sold bucket rows: ${rows.length}`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error("Sold stats build failed:", error);
  process.exitCode = 1;
});
