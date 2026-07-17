import test from "node:test";
import assert from "node:assert/strict";

import {
  extractSteamApps,
  parseSteamStoreApp,
  summarizeSteamStorePrices,
} from "../apps/extension/src/pricing/steam-store-client.js";
import { evaluateSteamLibrary } from "../packages/pricing-core/dist/index.js";

test("Steam app extraction deduplicates and keeps high-playtime plus representative games", () => {
  const item = {
    steam_full_games: {
      total: 7,
      list: {
        10: { appid: 10, title: "Ten", playtime_forever: 10 },
        20: { appid: 20, title: "Twenty", playtime_forever: 1_000 },
        30: { appid: 30, title: "Thirty", playtime_forever: 500 },
        duplicate: { appid: 20, title: "Duplicate", playtime_forever: 0 },
        40: { appid: 40, title: "Forty", playtime_forever: 0 },
        50: { appid: 50, title: "Fifty", playtime_forever: 40 },
        60: { appid: 60, title: "Sixty", playtime_forever: 20 },
      },
    },
  };

  const apps = extractSteamApps(item, 4);
  assert.equal(apps.length, 4);
  assert.equal(new Set(apps.map((app) => app.appid)).size, 4);
  assert.ok(apps.some((app) => app.appid === 20));
  assert.equal(apps.filter((app) => app.sampleRole === "top-playtime").length, 1);
  assert.equal(apps.filter((app) => app.sampleRole === "representative").length, 3);
  assert.ok(apps.filter((app) => app.sampleRole === "representative").every((app) => app.populationWeight > 1));
});

test("Steam Store response keeps regular and current prices separate", () => {
  const priced = parseSteamStoreApp(730, {
    730: {
      success: true,
      data: {
        type: "game",
        name: "Counter-Strike 2",
        price_overview: {
          currency: "RUB",
          initial: 2_000_00,
          final: 1_000_00,
          discount_percent: 50,
        },
      },
    },
  });
  const free = parseSteamStoreApp(570, {
    570: { success: true, data: { type: "game", name: "Dota 2", is_free: true } },
  });

  assert.deepEqual(priced, {
    appid: 730,
    status: "priced",
    name: "Counter-Strike 2",
    currency: "RUB",
    regularMinor: 200_000,
    currentMinor: 100_000,
    discountPercent: 50,
  });
  assert.equal(free.status, "free");
});

test("Steam Store summary uses one currency and reports both sample and library coverage", () => {
  const apps = [
    { appid: 1, sampleRole: "top-playtime", populationWeight: 1 },
    { appid: 2, sampleRole: "representative", populationWeight: 3 },
    { appid: 3, sampleRole: "representative", populationWeight: 3 },
    { appid: 4, sampleRole: "representative", populationWeight: 3 },
  ];
  const observation = summarizeSteamStorePrices({
    apps,
    country: "RU",
    totalGameCount: 10,
    results: [
      { appid: 1, status: "priced", currency: "RUB", regularMinor: 100_000, currentMinor: 50_000, discountPercent: 50 },
      { appid: 2, status: "priced", currency: "RUB", regularMinor: 200_000, currentMinor: 150_000, discountPercent: 25 },
      { appid: 3, status: "priced", currency: "USD", regularMinor: 1_000, currentMinor: 1_000, discountPercent: 0 },
      { appid: 4, status: "free" },
    ],
  });

  assert.equal(observation.currency, "RUB");
  assert.equal(observation.regularTotalMinor, 300_000);
  assert.equal(observation.currentTotalMinor, 200_000);
  assert.equal(observation.pricedGameCount, 2);
  assert.equal(observation.freeGameCount, 1);
  assert.equal(observation.unavailableGameCount, 1);
  assert.equal(observation.sampleCoverage, 0.4);
  assert.equal(observation.priceCoverage, 0.75);
  assert.equal(observation.libraryCoverage, 0.3);
  assert.equal(observation.averageRegularMinor, 150_000);
  assert.equal(observation.estimatedPaidGameCount, 4);
  assert.equal(observation.regularEstimatedTotalMinor, 700_000);
  assert.equal(observation.currentEstimatedTotalMinor, 500_000);
  assert.ok(observation.saleRatio > 0.71 && observation.saleRatio < 0.72);
});

test("temporary Steam sale changes current replacement cost but only modestly moves long-term value", () => {
  const base = evaluateSteamLibrary({
    steam_country: "RU",
    steam_total_games_rub: 100_000,
    steam_game_count: 100,
    steam_relevant_game_count: 30,
  });
  const sale = evaluateSteamLibrary({
    steam_country: "RU",
    steam_total_games_rub: 100_000,
    steam_game_count: 100,
    steam_relevant_game_count: 30,
    steam_store_pricing: {
      source: "steam-store-appdetails",
      currency: "RUB",
      requestedGameCount: 24,
      pricedGameCount: 20,
      regularTotalMinor: 40_000_00,
      currentTotalMinor: 20_000_00,
      regularEstimatedTotalMinor: 100_000_00,
      currentEstimatedTotalMinor: 50_000_00,
      saleRatio: 0.5,
      sampleCoverage: 0.24,
      priceCoverage: 0.8333,
      libraryCoverage: 0.2,
    },
  });

  assert.equal(sale.regularRetailRub, 100_000);
  assert.equal(sale.currentRetailRub, 50_000);
  assert.equal(sale.storePriceCoverage, 0.8333);
  assert.equal(sale.source, "store");
  assert.ok(sale.effectiveRetailRub < base.effectiveRetailRub);
  assert.ok(sale.effectiveRetailRub > 90_000);
  assert.ok(sale.resaleRange.median > base.resaleRange.median * 0.9);
});

test("empty Store observation does not claim live Store evidence", () => {
  const result = evaluateSteamLibrary({
    steam_total_games_rub: 50_000,
    steam_game_count: 20,
    steam_store_pricing: {
      source: "steam-store-appdetails",
      pricedGameCount: 0,
      saleRatio: 1,
    },
  });
  assert.equal(result.source, "retail");
  assert.equal(result.pricedGameCount, 0);
});
