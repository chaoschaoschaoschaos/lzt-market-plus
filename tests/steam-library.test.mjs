import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

import { evaluateSteamLibrary as evaluateCore } from "../packages/pricing-core/dist/index.js";
import { evaluateSteamLibrary as evaluateExtension } from "../apps/extension/src/pricing/steam-library.js";

const require = createRequire(import.meta.url);
const { evaluateSteamLibrary: evaluateIndexer } = require("../apps/indexer/src/steam-library.js");

const richLibrary = {
  steam_country: "RU",
  steam_total_games_rub: 100_000,
  steam_total_purchased_rub: 25_000,
  steam_total_refunds_rub: 5_000,
  steam_game_count: 100,
  steam_relevant_game_count: 40,
};

test("Steam library valuation is consistent across core, extension and indexer", () => {
  const core = evaluateCore(richLibrary);
  const extension = evaluateExtension(richLibrary);
  const indexer = evaluateIndexer(richLibrary);

  assert.deepEqual(extension, core);
  assert.deepEqual(indexer, core);
  assert.equal(core.netPurchasedRub, 20_000);
  assert.equal(core.source, "retail+transactions");
  assert.ok(core.effectiveRetailRub < richLibrary.steam_total_games_rub + richLibrary.steam_total_purchased_rub);
  assert.ok(core.resaleRange.low < core.resaleRange.median);
  assert.ok(core.resaleRange.median < core.resaleRange.high);
  assert.ok(core.resaleRange.high < richLibrary.steam_total_games_rub * 0.2);
});

test("refunds reduce transaction evidence instead of increasing library value", () => {
  const withoutRefund = evaluateCore({
    steam_total_purchased_rub: 50_000,
    steam_game_count: 30,
    steam_relevant_game_count: 10,
  });
  const withRefund = evaluateCore({
    steam_total_purchased_rub: 50_000,
    steam_total_refunds_rub: 20_000,
    steam_game_count: 30,
    steam_relevant_game_count: 10,
  });

  assert.equal(withRefund.netPurchasedRub, 30_000);
  assert.ok(withRefund.resaleRange.median < withoutRefund.resaleRange.median);
});

test("missing library evidence produces an explicit zero-confidence range", () => {
  const result = evaluateCore({});
  assert.equal(result.source, "none");
  assert.equal(result.confidence, 0);
  assert.deepEqual(result.resaleRange, { low: 0, median: 0, high: 0 });
  assert.ok(result.notes.length > 0);
});

test("Steam Store sample scales to the library and keeps sale prices separate", () => {
  const withoutStore = evaluateCore({
    steam_country: "RU",
    steam_total_games_rub: 60_000,
    steam_game_count: 100,
    steam_relevant_game_count: 35,
  });
  const withStore = evaluateCore({
    steam_country: "RU",
    steam_total_games_rub: 60_000,
    steam_game_count: 100,
    steam_relevant_game_count: 35,
    steam_store_pricing: {
      source: "steam-store-appdetails",
      observedAt: "2026-07-16T00:00:00.000Z",
      currency: "RUB",
      requestedGameCount: 20,
      pricedGameCount: 16,
      freeGameCount: 4,
      regularTotalMinor: 320_000_00,
      currentTotalMinor: 160_000_00,
      regularEstimatedTotalMinor: 1_600_000_00,
      currentEstimatedTotalMinor: 800_000_00,
      saleRatio: 0.5,
      sampleCoverage: 0.2,
      priceCoverage: 0.8,
      libraryCoverage: 0.16,
      averageDiscountPercent: 50,
    },
  });

  assert.equal(withStore.source, "store");
  assert.equal(withStore.pricedGameCount, 16);
  assert.equal(withStore.storeSampleCoverage, 0.2);
  assert.equal(withStore.storePriceCoverage, 0.8);
  assert.ok(withStore.regularRetailRub > withoutStore.regularRetailRub);
  assert.ok(withStore.regularRetailRub < withoutStore.regularRetailRub * 2);
  assert.ok(withStore.currentRetailRub < withStore.regularRetailRub);
  assert.ok(withStore.effectiveRetailRub > withoutStore.effectiveRetailRub);
  assert.ok(withStore.effectiveRetailRub > withStore.currentRetailRub);
  assert.ok(withStore.resaleRange.median > withoutStore.resaleRange.median);
});
