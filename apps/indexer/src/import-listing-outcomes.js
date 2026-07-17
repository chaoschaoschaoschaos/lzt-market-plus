#!/usr/bin/env node

const fs = require("fs");
const { Client } = require("pg");

const CONFIG = {
  databaseUrl: process.env.DATABASE_URL || "postgres://lzt:lzt@127.0.0.1:5432/lzt_market_plus",
  input: process.env.LZT_OUTCOMES_FILE || process.argv[2],
};

function parseRows(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) return JSON.parse(trimmed);
  return trimmed.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
}

function numberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : null;
}

function dateOrNull(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function normalized(row) {
  const itemId = Number(row.item_id ?? row.itemId);
  if (!Number.isSafeInteger(itemId) || itemId <= 0) throw new Error("outcome_item_id_invalid");
  const status = String(row.status || "unknown").toLowerCase();
  if (!["active", "sold", "closed", "removed", "unknown"].includes(status)) throw new Error(`outcome_status_invalid:${status}`);
  const firstSeenAt = dateOrNull(row.first_seen_at ?? row.firstSeenAt);
  const lastSeenAt = dateOrNull(row.last_seen_at ?? row.lastSeenAt);
  const soldAt = dateOrNull(row.sold_at ?? row.soldAt);
  const closedAt = dateOrNull(row.closed_at ?? row.closedAt);
  let timeToSaleHours = Number(row.time_to_sale_hours ?? row.timeToSaleHours);
  if (!Number.isFinite(timeToSaleHours) && firstSeenAt && soldAt) {
    timeToSaleHours = Math.max(0, (Date.parse(soldAt) - Date.parse(firstSeenAt)) / 3_600_000);
  }
  return {
    itemId,
    status,
    finalPriceRub: numberOrNull(row.final_price_rub ?? row.finalPriceRub ?? row.price_rub ?? row.price),
    firstSeenAt,
    lastSeenAt,
    soldAt,
    closedAt,
    timeToSaleHours: Number.isFinite(timeToSaleHours) ? Math.round(timeToSaleHours * 100) / 100 : null,
    source: String(row.source || "file-import"),
    raw: row.raw && typeof row.raw === "object" ? row.raw : row,
  };
}

async function main() {
  if (!CONFIG.input) throw new Error("Usage: LZT_OUTCOMES_FILE=outcomes.jsonl node src/import-listing-outcomes.js");
  const rows = parseRows(fs.readFileSync(CONFIG.input, "utf8")).map(normalized);
  const client = new Client({ connectionString: CONFIG.databaseUrl });
  await client.connect();
  try {
    await client.query("BEGIN");
    for (const row of rows) {
      await client.query(
        `
          INSERT INTO listing_outcomes (
            item_id, status, final_price_rub, first_seen_at, last_seen_at,
            sold_at, closed_at, time_to_sale_hours, source, raw, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,now())
          ON CONFLICT (item_id) DO UPDATE SET
            status = EXCLUDED.status,
            final_price_rub = COALESCE(EXCLUDED.final_price_rub, listing_outcomes.final_price_rub),
            first_seen_at = COALESCE(EXCLUDED.first_seen_at, listing_outcomes.first_seen_at),
            last_seen_at = COALESCE(EXCLUDED.last_seen_at, listing_outcomes.last_seen_at),
            sold_at = COALESCE(EXCLUDED.sold_at, listing_outcomes.sold_at),
            closed_at = COALESCE(EXCLUDED.closed_at, listing_outcomes.closed_at),
            time_to_sale_hours = COALESCE(EXCLUDED.time_to_sale_hours, listing_outcomes.time_to_sale_hours),
            source = EXCLUDED.source,
            raw = EXCLUDED.raw,
            updated_at = now()
        `,
        [row.itemId, row.status, row.finalPriceRub, row.firstSeenAt, row.lastSeenAt, row.soldAt, row.closedAt, row.timeToSaleHours, row.source, JSON.stringify(row.raw)]
      );
    }
    await client.query("COMMIT");
    console.log(`Imported listing outcomes: ${rows.length}`);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error("Outcome import failed:", error);
  process.exitCode = 1;
});
