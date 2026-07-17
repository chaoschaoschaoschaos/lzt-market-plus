#!/usr/bin/env node

const fs = require("fs");
const path = require("path");
const { Client } = require("pg");

const CONFIG = {
  databaseUrl: process.env.DATABASE_URL || "postgres://lzt:lzt@127.0.0.1:5432/lzt_market_plus",
  output:
    process.env.LZT_EXTENSION_SNAPSHOT_OUTPUT ||
    path.resolve(__dirname, "../../extension/data/price-stats.snapshot.json"),
  minBucketSize: Math.max(5, Number(process.env.LZT_EXTENSION_SNAPSHOT_MIN_BUCKET_SIZE || 30)),
  minSoldBucketSize: Math.max(2, Number(process.env.LZT_EXTENSION_SNAPSHOT_MIN_SOLD_BUCKET_SIZE || 5)),
};

function round(value, digits = 6) {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  const factor = 10 ** digits;
  return Math.round(number * factor) / factor;
}

function categoryFromSegment(segmentKey) {
  return String(segmentKey || "").split("|")[0] || "unknown";
}

function mapStats(rows, includeSaleTime = false) {
  const categories = {};
  let minUpdatedAt = null;
  let maxUpdatedAt = null;
  const stats = rows.map((row) => {
    const category = categoryFromSegment(row.segment_key);
    categories[category] = (categories[category] || 0) + 1;
    const updatedAt = row.updated_at ? new Date(row.updated_at).toISOString() : null;
    if (updatedAt && (!minUpdatedAt || updatedAt < minUpdatedAt)) minUpdatedAt = updatedAt;
    if (updatedAt && (!maxUpdatedAt || updatedAt > maxUpdatedAt)) maxUpdatedAt = updatedAt;
    const mapped = {
      segmentKey: row.segment_key,
      bucketKey: row.bucket_key,
      n: Number(row.n),
      medianLog: round(row.median_log),
      q10Log: round(row.q10_log),
      q25Log: round(row.q25_log),
      q75Log: round(row.q75_log),
      q90Log: round(row.q90_log),
      madLog: round(row.mad_log),
    };
    if (includeSaleTime) mapped.medianTimeToSaleHours = round(row.median_time_to_sale_hours, 2);
    return mapped;
  });
  return {
    stats,
    categories: Object.fromEntries(Object.entries(categories).sort(([a], [b]) => a.localeCompare(b))),
    minUpdatedAt,
    maxUpdatedAt,
  };
}

async function tableExists(client, tableName) {
  const result = await client.query("SELECT to_regclass($1) AS table_name", [`public.${tableName}`]);
  return Boolean(result.rows[0]?.table_name);
}

async function main() {
  const client = new Client({ connectionString: CONFIG.databaseUrl });
  console.log("LZT extension snapshot exporter");
  console.log(`min bucket size: ${CONFIG.minBucketSize}`);
  console.log(`min sold bucket size: ${CONFIG.minSoldBucketSize}`);
  console.log(`output: ${CONFIG.output}`);
  await client.connect();

  try {
    const activeResult = await client.query(
      `
        SELECT segment_key, bucket_key, n, median_log, q10_log, q25_log, q75_log, q90_log, mad_log, updated_at
        FROM category_features
        WHERE n >= $1
        ORDER BY segment_key ASC, bucket_key ASC
      `,
      [CONFIG.minBucketSize]
    );
    const active = mapStats(activeResult.rows);

    let sold = { stats: [], categories: {}, minUpdatedAt: null, maxUpdatedAt: null };
    if (await tableExists(client, "sold_category_features")) {
      const soldResult = await client.query(
        `
          SELECT segment_key, bucket_key, n, median_log, q10_log, q25_log, q75_log, q90_log,
                 mad_log, median_time_to_sale_hours, updated_at
          FROM sold_category_features
          WHERE n >= $1
          ORDER BY segment_key ASC, bucket_key ASC
        `,
        [CONFIG.minSoldBucketSize]
      );
      sold = mapStats(soldResult.rows, true);
    }

    const snapshot = {
      version: 3,
      pricingModelVersion: "sold-market-v1",
      generatedAt: new Date().toISOString(),
      minBucketSize: CONFIG.minBucketSize,
      minSoldBucketSize: CONFIG.minSoldBucketSize,
      source: {
        table: "category_features",
        rows: active.stats.length,
        minUpdatedAt: active.minUpdatedAt,
        maxUpdatedAt: active.maxUpdatedAt,
        soldTable: "sold_category_features",
        soldRows: sold.stats.length,
        soldMinUpdatedAt: sold.minUpdatedAt,
        soldMaxUpdatedAt: sold.maxUpdatedAt,
      },
      categories: active.categories,
      soldCategories: sold.categories,
      stats: active.stats,
      soldStats: sold.stats,
    };

    fs.mkdirSync(path.dirname(CONFIG.output), { recursive: true });
    fs.writeFileSync(CONFIG.output, `${JSON.stringify(snapshot)}\n`, "utf8");
    const sizeKb = Math.round(fs.statSync(CONFIG.output).size / 1024);
    console.log(`active snapshot rows: ${active.stats.length}`);
    console.log(`sold snapshot rows: ${sold.stats.length}`);
    console.log(`snapshot size: ${sizeKb} KB`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error("Snapshot export failed:", error);
  process.exitCode = 1;
});
