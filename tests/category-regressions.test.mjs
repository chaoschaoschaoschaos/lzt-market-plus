import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const snapshot = JSON.parse(
  await readFile(new URL("../apps/extension/data/price-stats.snapshot.json", import.meta.url), "utf8")
);

globalThis.chrome = {
  runtime: { getURL: (path) => `mock-extension://${path}` },
  storage: { local: { get: async () => ({}), set: async () => undefined } },
};
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => snapshot });

const { evaluateFromSnapshot } = await import(
  `../apps/extension/src/pricing/snapshot-evaluator.js?category-regression=${Date.now()}`
);

async function evaluate(payload) {
  const response = await evaluateFromSnapshot(payload);
  assert.equal(response.ok, true);
  return response.data.data;
}

test("Discord Nitro account does not expose a fake follower metric", async () => {
  const data = await evaluate({
    item_id: 101,
    category_hint: "discord",
    item_origin: "resale",
    price: 135,
    title: "Discord Nitro Full 3 months + 2 Boost | Email | SALESS",
    discord_nitro: true,
    discord_nitro_months: 3,
    discord_boosts_count: 2,
    market_rub_per_usd: 78,
  });
  assert.equal(data.item.features.discord_nitro_months, 3);
  assert.equal(data.item.features.discord_boosts_count, 2);
  assert.equal(data.item.features.discord_followers_count, undefined);
  assert.ok(data.evaluation.fairPrice < 500);
});

test("TikTok title followers produce a material audience valuation", async () => {
  const data = await evaluate({
    item_id: 102,
    category_hint: "tiktok",
    item_origin: "resale",
    price: 1_899,
    title: "TikTok Регион Германия 1000+ подписчиков + Стрим",
    tiktok_followers_count: 1_000,
    tiktok_stream: true,
    market_rub_per_usd: 78,
  });
  assert.equal(data.item.features.tiktok_followers_count, 1_000);
  assert.ok(data.evaluation.fairPrice >= 700);
  assert.ok(data.evaluation.fairRange.high >= 1_899);
});

test("corrupt Supercell resale segment cannot create a 111k ruble estimate", async () => {
  const data = await evaluate({
    item_id: 103,
    category_hint: "supercell",
    item_origin: "resale",
    price: 3_149,
    title: "Brawl stars | 40 бравлеров макс силы | 368 гемов | 3 двойных прайма | 2022 год регистрации",
    brawl_stars_brawlers_count: 40,
    brawl_stars_max_power_brawlers_count: 40,
    supercell_gems: 368,
    brawl_stars_double_prime_count: 3,
    supercell_register_year: 2022,
    market_rub_per_usd: 78,
  });
  assert.ok(data.evaluation.fairPrice >= 2_000);
  assert.ok(data.evaluation.fairPrice < 20_000);
  assert.ok(data.evaluation.fairRange.high < 25_000);
  assert.notEqual(data.evaluation.verdict, "underpriced");
});

test("Roblox Robux inventory replaces the nine-ruble empty-account estimate", async () => {
  const data = await evaluate({
    item_id: 104,
    category_hint: "roblox",
    item_origin: "resale",
    price: 2_699,
    title: "KORBLOX | AllTimeDonate:150694 | Premium True | 457 Offsale вещей",
    roblox_robux: 1,
    roblox_inventory_value_robux: 85_217,
    roblox_rap: 189,
    roblox_gamepasses_value_robux: 10_731,
    roblox_all_time_donate: 150_694,
    roblox_offsale_count: 457,
    market_rub_per_usd: 77.92,
  });
  assert.ok(data.item.features.category_value_replacement_usd > 2_000);
  assert.ok(data.evaluation.fairPrice >= 2_000);
  assert.ok(data.evaluation.fairPrice < 20_000);
  assert.ok(data.evaluation.fairRange.high >= 2_699);
});
