#!/usr/bin/env node

const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");

const DEFAULT_DATA_DIR = path.resolve(__dirname, "../../../data");

const IMPORTANT_FIELDS = [
  "item_id",
  "title",
  "price",
  "rub_price",
  "priceWithSellerFee",
  "category",
  "item_origin",
  "resale_item_origin",
  "itemOriginPhrase",
  "published_date",
  "refreshed_date",
  "account_last_activity",
  "seller",
  "steam_inv_value",
  "inventoryValue",
  "steam_cs2_inv_value",
  "steam_total_games_rub",
  "steam_total_purchased_rub",
  "steam_game_count",
  "steam_level",
  "steam_register_date",
  "steam_last_activity",
  "steam_cs2_premier_elo",
  "steam_cs2_rank_id",
  "steam_faceit_cs2_level",
  "steam_dota2_solo_mmr",
  "steam_bans",
  "steam_trade_ban",
  "steam_market_restrictions",
  "guarantee_duration",
  "email_type",
  "email_provider",
];

function parseArgs() {
  const args = {
    light: path.join(DEFAULT_DATA_DIR, "light-index.ndjson"),
    deep: path.join(DEFAULT_DATA_DIR, "deep-index.ndjson"),
    limit: 3,
    category: "",
    minPrice: 0,
    ids: [],
  };

  for (const rawArg of process.argv.slice(2)) {
    const [key, ...valueParts] = rawArg.replace(/^--/, "").split("=");
    const value = valueParts.join("=");

    if (key === "light" && value) args.light = path.resolve(value);
    if (key === "deep" && value) args.deep = path.resolve(value);
    if (key === "limit" && value) args.limit = Math.max(1, Number(value) || args.limit);
    if (key === "category" && value) args.category = value.toLowerCase();
    if (key === "min-price" && value) args.minPrice = Math.max(0, Number(value) || 0);
    if (key === "ids" && value) args.ids = value.split(",").map((id) => id.trim()).filter(Boolean);
  }

  return args;
}

function getItem(row) {
  return row.item || row.details || row.raw || row;
}

function getItemId(row) {
  const item = getItem(row);
  return String(row.item_id ?? row.itemId ?? item.item_id ?? item.itemId ?? "");
}

function getPrice(row) {
  const item = getItem(row);
  const price = Number(row.rub_price ?? row.price ?? item.rub_price ?? item.priceWithSellerFee ?? item.price_with_seller_fee ?? item.price);
  return Number.isFinite(price) ? price : 0;
}

function matchesFilters(row, args) {
  const item = getItem(row);
  const category = String(row.category_path || row.category || item.category || "").toLowerCase();

  if (args.category && category !== args.category && !category.includes(args.category)) return false;
  if (args.minPrice > 0 && getPrice(row) < args.minPrice) return false;

  return true;
}

async function readNdjson(filePath, onRow) {
  const reader = readline.createInterface({
    input: fs.createReadStream(filePath, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });

  for await (const line of reader) {
    if (!line.trim()) continue;

    try {
      const shouldContinue = await onRow(JSON.parse(line));
      if (shouldContinue === false) {
        reader.close();
        break;
      }
    } catch {
      // Ignore partial last line from an interrupted writer.
    }
  }
}

function compactValue(value) {
  if (value == null || value === "") return undefined;
  if (typeof value === "object") {
    const json = JSON.stringify(value);
    return json.length > 140 ? `${json.slice(0, 137)}...` : json;
  }

  const text = String(value);
  return text.length > 140 ? `${text.slice(0, 137)}...` : text;
}

function pickImportantFields(row) {
  const item = getItem(row);
  const picked = {};

  for (const field of IMPORTANT_FIELDS) {
    if (field === "seller") {
      const seller = row.seller || item.seller;
      if (seller && typeof seller === "object") {
        picked.seller = {
          user_id: seller.user_id ?? null,
          sold_items_count: seller.sold_items_count ?? null,
          active_items_count: seller.active_items_count ?? null,
          restore_percents: seller.restore_percents ?? null,
          is_banned: seller.is_banned ?? null,
        };
      }
      continue;
    }

    const value = compactValue(row[field] ?? item[field]);
    if (value !== undefined) picked[field] = value;
  }

  return picked;
}

function summarizeRow(row) {
  const item = getItem(row);
  const itemKeys = Object.keys(item).sort();

  return {
    item_id: getItemId(row),
    category: row.category || row.category_path || item.category || "-",
    api_path: row.api_path || "-",
    scan_job: row.scan_job || "-",
    price: getPrice(row),
    title: compactValue(item.title || item.title_en || row.title) || "-",
    top_level_keys: Object.keys(row).length,
    item_keys: itemKeys.length,
    important: pickImportantFields(row),
  };
}

function diffRows(lightRow, deepRow) {
  const lightItem = getItem(lightRow);
  const deepItem = getItem(deepRow);
  const lightKeys = new Set(Object.keys(lightItem));
  const deepKeys = new Set(Object.keys(deepItem));
  const addedFields = [...deepKeys].filter((key) => !lightKeys.has(key)).sort();
  const removedFields = [...lightKeys].filter((key) => !deepKeys.has(key)).sort();
  const changedImportant = [];

  for (const field of IMPORTANT_FIELDS) {
    const lightValue = compactValue(lightRow[field] ?? lightItem[field]);
    const deepValue = compactValue(deepRow[field] ?? deepItem[field]);

    if (lightValue !== deepValue) {
      changedImportant.push({ field, light: lightValue ?? null, deep: deepValue ?? null });
    }
  }

  return {
    added_fields: addedFields.slice(0, 80),
    added_fields_count: addedFields.length,
    removed_fields: removedFields.slice(0, 40),
    removed_fields_count: removedFields.length,
    changed_important: changedImportant,
  };
}

async function collectSamples(filePath, args, wantedIds = new Set()) {
  const samples = [];

  await readNdjson(filePath, (row) => {
    const itemId = getItemId(row);
    if (!itemId) return true;
    if (wantedIds.size && !wantedIds.has(itemId)) return true;
    if (!matchesFilters(row, args)) return true;

    samples.push(row);
    return samples.length < args.limit;
  });

  return samples;
}

async function loadDeepRows(filePath, args) {
  const rowsById = new Map();
  const wantedIds = new Set(args.ids);

  await readNdjson(filePath, (row) => {
    const itemId = getItemId(row);
    if (!itemId) return true;
    if (wantedIds.size && !wantedIds.has(itemId)) return true;
    if (!matchesFilters(row, args)) return true;

    rowsById.set(itemId, row);
    if (wantedIds.size && rowsById.size >= wantedIds.size) return false;
    return true;
  });

  return rowsById;
}

async function collectMatchingPairs(args, deepRowsById) {
  const pairs = [];

  await readNdjson(args.light, (row) => {
    const itemId = getItemId(row);
    if (!itemId || !deepRowsById.has(itemId)) return true;
    if (!matchesFilters(row, args)) return true;

    pairs.push({ light: row, deep: deepRowsById.get(itemId) });
    return pairs.length < args.limit;
  });

  return pairs;
}

async function main() {
  const args = parseArgs();

  if (!fs.existsSync(args.light)) {
    console.error(`Light index not found: ${args.light}`);
    process.exitCode = 1;
    return;
  }

  console.log("LZT index sample compare");
  console.log(`light: ${args.light}`);
  console.log(`deep:  ${args.deep}`);
  console.log(`limit: ${args.limit}`);
  if (args.category) console.log(`category filter: ${args.category}`);
  if (args.minPrice) console.log(`min price: ${args.minPrice}`);

  if (!fs.existsSync(args.deep)) {
    console.log("\nDeep index file not found yet. Showing light samples only.\n");
    const samples = await collectSamples(args.light, args);
    console.log(JSON.stringify({ light_samples: samples.map(summarizeRow) }, null, 2));
    return;
  }

  const deepRowsById = await loadDeepRows(args.deep, args);
  const pairs = await collectMatchingPairs(args, deepRowsById);

  if (pairs.length) {
    console.log(JSON.stringify({
      matched_pairs: pairs.map((pair) => ({
        item_id: getItemId(pair.light),
        light: summarizeRow(pair.light),
        deep: summarizeRow(pair.deep),
        diff: diffRows(pair.light, pair.deep),
      })),
    }, null, 2));
    return;
  }

  console.log("\nNo matching item_id found. Showing separate samples.\n");
  const lightSamples = await collectSamples(args.light, args);
  const deepSamples = [...deepRowsById.values()].slice(0, args.limit);
  console.log(JSON.stringify({
    light_samples: lightSamples.map(summarizeRow),
    deep_samples: deepSamples.map(summarizeRow),
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
