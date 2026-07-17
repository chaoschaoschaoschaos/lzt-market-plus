import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const snapshot = JSON.parse(
  await readFile(new URL("../apps/extension/data/price-stats.snapshot.json", import.meta.url), "utf8")
);

globalThis.chrome = {
  runtime: { getURL: (path) => `mock-extension://${path}` },
  storage: {
    local: {
      get: async () => ({}),
      set: async () => undefined,
    },
  },
};

globalThis.fetch = async (url) => {
  if (!String(url).startsWith("mock-extension://")) throw new Error(`Unexpected URL: ${url}`);
  return {
    ok: true,
    status: 200,
    json: async () => snapshot,
  };
};

const { evaluateFromSnapshot } = await import(
  `../apps/extension/src/pricing/snapshot-evaluator.js?test=${Date.now()}`
);

test("bundled snapshot evaluates a live lot without the local API", async () => {
  const response = await evaluateFromSnapshot({
    item_id: 123,
    category_hint: "steam",
    item_origin: "resale",
    resale_item_origin: "brute",
    price: 1_000,
    title: "Steam CS2 Prime 500 часов",
    hasCs2: true,
    steam_country: "RU",
    steam_total_games_rub: 80_000,
    steam_total_purchased_rub: 20_000,
    steam_total_refunds_rub: 2_000,
    steam_game_count: 70,
    steam_relevant_game_count: 25,
  });

  assert.equal(response.ok, true);
  assert.equal(response.status, 200);
  assert.equal(response.data?.data?.source, "snapshot");
  assert.equal(response.data?.data?.snapshot?.compatibilityMode, true);
  assert.equal(response.data?.data?.snapshot?.pricingModelVersion, "legacy-v1");
  assert.equal(response.data?.data?.item?.origin, "resale_brute");
  assert.ok(response.data?.data?.evaluation?.fairPrice > 0);
  assert.ok(response.data?.data?.evaluation?.bucketSize >= 30);
  assert.ok(response.data?.data?.evaluation?.fairRange?.low >= 0);
  assert.ok(response.data?.data?.item?.features?.steam_library_resale_median > 0);
  assert.ok(response.data?.data?.item?.features?.steam_library_resale_high < 20_000);
  assert.ok(response.data?.data?.explanations?.some((item) => item.factor === "steam.library-range"));
  assert.ok(Array.isArray(response.data?.data?.explanations));
});

test("visible Steam transaction stats lift a page-only lot into the right content bucket", async () => {
  const response = await evaluateFromSnapshot({
    item_id: 990001,
    category_hint: "steam",
    item_origin: "resale",
    resale_item_origin: "stealer",
    price: 2_985,
    title: "Steam library example | 29 games | no Prime | 4 ур | 11 друзей | Guard maFile | Германия (БЕЗ ПРАЙМ-СТАТУСА)",
    steam_country: "DE",
    steam_total_games_rub: 17_478,
    steam_total_purchased_rub: 17_478,
    steam_total_ingame_rub: 15_651,
    steam_game_count: 29,
    steam_relevant_game_count: 3,
    hasCs2: true,
    hasCs2Prime: false,
    steam_full_games: {
      total: 29,
      list: {
        "730": { appid: 730, name: "Counter-Strike 2", playtime_forever: 17 },
        "105600": { appid: 105600, name: "Terraria", playtime_forever: 23, is_paid: true },
        "739630": { appid: 739630, name: "Phasmophobia", playtime_forever: 26, is_paid: true }
      }
    }
  });

  const data = response.data?.data;
  assert.equal(response.ok, true);
  assert.equal(data?.item?.features?.steam_library_retail_rub, 17_478);
  assert.equal(data?.item?.features?.steam_library_net_spend_rub, 17_478);
  assert.equal(data?.item?.features?.has_cs2_prime, false);
  assert.equal(data?.item?.features?.steam_rust_has_stats, false);
  assert.ok(data?.item?.features?.steam_library_resale_median >= 1_800);
  assert.ok(data?.item?.features?.steam_library_resale_high >= 3_300);
  assert.equal(data?.item?.price, 2_985);
  assert.equal(data?.item?.segmentKey, "steam|resale_stealer");
  assert.equal(data?.evaluation?.verdict, "normal");
  assert.ok(data?.evaluation?.fairPrice >= 1_500);
  assert.ok(data?.evaluation?.fairRange?.high >= 2_985);
  assert.ok(data?.explanations?.some((item) => item.factor === "steam.library-calibration"));
  assert.ok(data?.explanations?.some((item) => item.factor === "steam.library-range"));
});


test("explicit non-Steam category is not overwritten by stale Steam fields", async () => {
  const response = await evaluateFromSnapshot({
    item_id: 999001,
    category_hint: "fortnite",
    item_origin: "stealer",
    price: 250,
    title: "Fortnite account with skins",
    fortnite_skin_count: 45,
    fortnite_level: 120,
    steam_level: 50,
    steam_game_count: 100,
  });

  assert.equal(response.ok, true);
  assert.equal(response.data?.data?.item?.category, "fortnite");
  assert.equal(response.data?.data?.item?.segmentKey, "fortnite|stealer");
  assert.equal(response.data?.data?.item?.features?.fortnite_skin_count, 45);
  assert.equal(response.data?.data?.item?.features?.steam_game_count, undefined);
  assert.ok(response.data?.data?.explanations?.some((item) => item.factor === "fortnite.skins"));
});


test("large Valorant VP inventory calibrates the stale market snapshot", async () => {
  const response = await evaluateFromSnapshot({
    item_id: 555001,
    category_hint: "valorant",
    item_origin: "resale",
    resale_item_origin: "stealer",
    price: 4_999,
    market_usd_price: 64.19,
    market_rub_per_usd: 4_999 / 64.19,
    title: 'Ga | EU | 245 скинов, 24 ножей | ~136 040 VP | Champions 2023 | VCT LOCK//IN',
    riot_valorant_inventory_value: 136_040,
    riot_valorant_skin_count: 245,
    riot_valorant_knife_count: 24,
    riot_valorant_level: 376,
    account_last_activity: Math.floor(Date.now() / 1000) - 3600,
    seller: { sold_items_count: 23_564, active_items_count: 10_050, restore_percents: 0 },
  });

  const data = response.data?.data;
  assert.equal(response.ok, true);
  assert.equal(data?.item?.features?.virtual_currency_code, "VP");
  assert.ok(data?.item?.features?.virtual_currency_replacement_usd > 1_200);
  assert.ok(data?.evaluation?.fairPrice >= 4_500);
  assert.ok(data?.evaluation?.fairRange?.low >= 2_500);
  assert.ok(data?.evaluation?.fairRange?.high >= 10_000);
  assert.equal(data?.evaluation?.verdict, "normal");
  assert.ok(data?.explanations?.some((item) => item.factor === "virtual-currency.calibration"));
});
