#!/usr/bin/env node

const fs = require("node:fs");
const path = require("node:path");
const { Client } = require("pg");

const CONFIG = {
  databaseUrl: process.env.DATABASE_URL || "postgres://lzt:lzt@127.0.0.1:5432/lzt_market_plus",
  output: path.resolve(process.env.LZT_BENCHMARK_OUTPUT || "data/benchmark/holdout.jsonl"),
  from: process.env.LZT_BENCHMARK_FROM || null,
  to: process.env.LZT_BENCHMARK_TO || null,
  category: process.env.LZT_BENCHMARK_CATEGORY || null,
  limit: Math.max(1, Number(process.env.LZT_BENCHMARK_LIMIT || 10000)),
};

function cleanItem(raw, row) {
  const item = raw && typeof raw === "object" ? { ...raw } : {};
  item.item_id = Number(row.item_id);
  item.price = Number(row.ask_price);
  item.category_hint = row.derived_category;
  if (!item.item_origin && row.norm_origin && !String(row.norm_origin).startsWith("resale_")) {
    item.item_origin = row.norm_origin;
  }
  if (String(row.norm_origin || "").startsWith("resale_")) {
    item.item_origin = "resale";
    item.resale_item_origin = String(row.norm_origin).slice("resale_".length);
  }
  return item;
}

async function main() {
  const client = new Client({ connectionString: CONFIG.databaseUrl });
  await client.connect();
  try {
    const result = await client.query(
      `
        SELECT r.item_id, r.raw, n.derived_category, n.norm_origin, n.price AS ask_price,
               o.final_price_rub, o.sold_at, o.first_seen_at, o.source
        FROM listing_outcomes o
        JOIN raw_items r ON r.item_id = o.item_id
        JOIN normalized_items n ON n.item_id = o.item_id
        WHERE o.status = 'sold'
          AND o.final_price_rub > 0
          AND o.sold_at IS NOT NULL
          AND n.is_valid = true
          AND ($1::timestamptz IS NULL OR o.sold_at >= $1::timestamptz)
          AND ($2::timestamptz IS NULL OR o.sold_at < $2::timestamptz)
          AND ($3::text IS NULL OR n.derived_category = $3::text)
        ORDER BY o.sold_at ASC, o.item_id ASC
        LIMIT $4
      `,
      [CONFIG.from, CONFIG.to, CONFIG.category, CONFIG.limit]
    );

    fs.mkdirSync(path.dirname(CONFIG.output), { recursive: true });
    const output = fs.createWriteStream(CONFIG.output, { encoding: "utf8" });
    for (const row of result.rows) {
      output.write(`${JSON.stringify({
        item_id: Number(row.item_id),
        sold_at: new Date(row.sold_at).toISOString(),
        first_seen_at: row.first_seen_at ? new Date(row.first_seen_at).toISOString() : null,
        actual_sale_price_rub: Number(row.final_price_rub),
        listed_price_rub: Number(row.ask_price),
        source: row.source || "indexer",
        item: cleanItem(row.raw, row),
      })}\n`);
    }
    output.end();
    await new Promise((resolve, reject) => {
      output.on("finish", resolve);
      output.on("error", reject);
    });
    console.log(`Benchmark holdout rows: ${result.rowCount}`);
    console.log(`Output: ${CONFIG.output}`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error("Benchmark holdout export failed:", error);
  process.exitCode = 1;
});
