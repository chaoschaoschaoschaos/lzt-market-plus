#!/usr/bin/env node

const { Client } = require("pg");
const { buildBucketKeys, numeric } = require("./pricing-buckets");

const CONFIG = {
  databaseUrl: process.env.DATABASE_URL || "postgres://lzt:lzt@127.0.0.1:5432/lzt_market_plus",
  category: (process.env.LZT_STATS_CATEGORY || "steam").trim().toLowerCase(),
  minBucketSize: Math.max(1, Number(process.env.LZT_STATS_MIN_BUCKET_SIZE || 5)),
  minFitPrice: Math.max(0, Number(process.env.LZT_STATS_MIN_FIT_PRICE || 25)),
  maxFitPrice: Math.max(0, Number(process.env.LZT_STATS_MAX_FIT_PRICE || 500_000)),
  minMadLog: Math.max(0.01, Number(process.env.LZT_STATS_MIN_MAD_LOG || 0.15)),
};

function isAllCategories() {
  return !CONFIG.category || CONFIG.category === "all" || CONFIG.category === "*";
}

function quantile(sortedValues, q) {
  if (!sortedValues.length) return null;
  if (q <= 0) return sortedValues[0];
  if (q >= 1) return sortedValues[sortedValues.length - 1];

  const index = (sortedValues.length - 1) * q;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  const weight = index - lower;
  const lowerValue = sortedValues[lower] ?? 0;
  const upperValue = sortedValues[upper] ?? lowerValue;

  return lowerValue + (upperValue - lowerValue) * weight;
}

function median(values) {
  return quantile(values, 0.5);
}

function mad(sortedValues, center) {
  const deviations = sortedValues.map((value) => Math.abs(value - center)).sort((a, b) => a - b);
  return Math.max(median(deviations) ?? 0, CONFIG.minMadLog);
}

function addValue(groups, segmentKey, bucketKey, logPrice) {
  const key = `${segmentKey}\u0000${bucketKey}`;
  let values = groups.get(key);
  if (!values) {
    values = [];
    groups.set(key, values);
  }
  values.push(logPrice);
}

function buildRows(groups) {
  const rows = [];

  for (const [key, values] of groups.entries()) {
    if (values.length < CONFIG.minBucketSize) continue;

    values.sort((a, b) => a - b);
    const [segmentKey, bucketKey] = key.split("\u0000");
    const medianLog = median(values);
    if (segmentKey == null || bucketKey == null || medianLog == null) continue;

    rows.push({
      segment_key: segmentKey,
      bucket_key: bucketKey,
      n: values.length,
      median_log: medianLog,
      q10_log: quantile(values, 0.1),
      q25_log: quantile(values, 0.25),
      q75_log: quantile(values, 0.75),
      q90_log: quantile(values, 0.9),
      mad_log: mad(values, medianLog),
    });
  }

  return rows;
}

function buildInsert(rows) {
  const columns = ["segment_key", "bucket_key", "n", "median_log", "q10_log", "q25_log", "q75_log", "q90_log", "mad_log"];
  const values = [];
  const placeholders = rows.map((row, rowIndex) => {
    const offset = rowIndex * columns.length;
    return `(${columns
      .map((column, columnIndex) => {
        values.push(row[column]);
        return `$${offset + columnIndex + 1}`;
      })
      .join(", ")})`;
  });

  return {
    text: `
      INSERT INTO category_features (${columns.join(", ")})
      VALUES ${placeholders.join(", ")}
      ON CONFLICT (segment_key, bucket_key) DO UPDATE SET
        n = EXCLUDED.n,
        median_log = EXCLUDED.median_log,
        q10_log = EXCLUDED.q10_log,
        q25_log = EXCLUDED.q25_log,
        q75_log = EXCLUDED.q75_log,
        q90_log = EXCLUDED.q90_log,
        mad_log = EXCLUDED.mad_log,
        updated_at = now()
    `,
    values,
  };
}

async function main() {
  const client = new Client({ connectionString: CONFIG.databaseUrl });
  console.log("LZT price stats builder");
  console.log(`category: ${isAllCategories() ? "all" : CONFIG.category}`);
  console.log(`min bucket size: ${CONFIG.minBucketSize}`);
  console.log(`fit price: ${CONFIG.minFitPrice || 0}-${CONFIG.maxFitPrice || "off"} RUB`);
  console.log(`min MAD log: ${CONFIG.minMadLog}`);

  await client.connect();

  try {
    const result = await client.query(
      `
        SELECT item_id, segment_key, derived_category, price, content_value, account_age_days, features
        FROM normalized_items
        WHERE ($1::text IS NULL OR derived_category = $1)
          AND is_valid = true
          AND price > 0
      `,
      [isAllCategories() ? null : CONFIG.category]
    );

    const groups = new Map();
    let fitRows = 0;
    for (const row of result.rows) {
      const price = numeric(row.price);
      if (price == null || price <= 0) continue;
      if (CONFIG.minFitPrice && price < CONFIG.minFitPrice) continue;
      if (CONFIG.maxFitPrice && price > CONFIG.maxFitPrice) continue;

      fitRows += 1;
      const logPrice = Math.log1p(price);
      for (const bucketKey of buildBucketKeys(row)) {
        addValue(groups, row.segment_key, bucketKey, logPrice);
        addValue(groups, `${row.derived_category}|all`, bucketKey, logPrice);
      }
    }

    const rows = buildRows(groups);
    if (isAllCategories()) {
      await client.query("DELETE FROM category_features");
    } else {
      await client.query("DELETE FROM category_features WHERE segment_key LIKE $1", [`${CONFIG.category}|%`]);
    }

    for (let index = 0; index < rows.length; index += 500) {
      const chunk = rows.slice(index, index + 500);
      if (chunk.length) await client.query(buildInsert(chunk));
    }

    console.log(`source rows: ${result.rowCount}`);
    console.log(`fit rows: ${fitRows}`);
    console.log(`bucket rows: ${rows.length}`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error("Stats build failed:", error);
  process.exitCode = 1;
});
