import test from "node:test";
import assert from "node:assert/strict";

import {
  buildPriceRange,
  buildRobustLogStats,
  classifyPrice,
  deriveCategory,
  evaluatePrice,
  normalizeOrigin,
  quantile,
} from "../packages/pricing-core/dist/index.js";

test("quantile interpolates and ignores non-finite values", () => {
  assert.equal(quantile([10, Number.NaN, 20, 30, 40], 0.5), 25);
  assert.equal(quantile([], 0.5), null);
});

test("price ranges and verdicts are deterministic", () => {
  const range = buildPriceRange([100, 120, 140, 160, 180]);
  assert.deepEqual(range, { low: 120, median: 140, high: 160, p10: 108, p90: 172 });
  assert.equal(
    classifyPrice(80, { low: 100, median: 140, high: 180, p10: 50 }),
    "underpriced"
  );
  assert.equal(classifyPrice(140, range), "normal");
  assert.equal(classifyPrice(260, range), "very_overpriced");
});

test("robust stats and explainable adjustments produce a bounded estimate", () => {
  const stats = buildRobustLogStats([90, 100, 110, 120, 130, 140, 150]);
  assert.ok(stats);

  const result = evaluatePrice({
    price: 250,
    stats: { bucketKey: "content:0", n: stats.n, medianLog: stats.medianLog, madLog: stats.madLog },
    adjustments: [{ factor: "seller.guarantee", weight: 0.05, humanText: "Есть гарантия." }],
  });

  assert.equal(result.bucketKey, "content:0");
  assert.equal(result.explanations[0]?.direction, 1);
  assert.ok(result.fairPrice > 0);
  assert.ok(result.lowThreshold <= result.fairPrice);
  assert.ok(result.highThreshold >= result.fairPrice);
  assert.ok(result.confidence >= 0 && result.confidence <= 1);
  assert.ok(result.overpricedScore >= 0 && result.overpricedScore <= 1);
});

test("category and origin normalization handles marketplace aliases", () => {
  assert.equal(deriveCategory("riot", { riot_valorant_skin_count: 5 }), "valorant");
  assert.equal(deriveCategory("unknown", {}), "other");
  assert.equal(normalizeOrigin("self-registration", null), "self_reg");
  assert.equal(normalizeOrigin("self_reg", null), "self_reg");
  assert.equal(normalizeOrigin(null, "resale"), "resale");
  assert.equal(normalizeOrigin("resale", "brute"), "resale_brute");
  assert.equal(deriveCategory("battlenet", {}), "battlenet");
  assert.equal(deriveCategory("fortnite", { riot_valorant_skin_count: 5, steam_level: 10 }), "fortnite");
});


test("observed quantiles define normal and outer market ranges", () => {
  const stats = {
    bucketKey: "content:501-1500",
    n: 240,
    medianLog: Math.log1p(1_000),
    madLog: 0.2,
    q10Log: Math.log1p(600),
    q25Log: Math.log1p(800),
    q75Log: Math.log1p(1_300),
    q90Log: Math.log1p(1_700),
  };

  const cheap = evaluatePrice({ price: 700, stats });
  const normal = evaluatePrice({ price: 1_100, stats });
  const high = evaluatePrice({ price: 1_500, stats });
  const extreme = evaluatePrice({ price: 2_000, stats });

  assert.equal(cheap.verdict, "cheap");
  assert.equal(normal.verdict, "normal");
  assert.equal(high.verdict, "overpriced");
  assert.equal(extreme.verdict, "very_overpriced");
  assert.deepEqual(normal.fairRange, { low: 800, median: 1000, high: 1300, p10: 600, p90: 1700 });
});

test("fallback ranges stay bounded for noisy small samples", () => {
  const result = evaluatePrice({
    price: 1_000,
    stats: { bucketKey: "segment", n: 7, medianLog: Math.log1p(1_000), madLog: 5 },
  });

  assert.ok(result.fairRange.low >= 0);
  assert.ok(result.fairRange.high < 3_000);
  assert.ok(result.fairRange.p90 < 5_000);
});

test("price estimate exposes a sequential ruble breakdown", () => {
  const estimate = evaluatePrice({
    price: 1_000,
    stats: { bucketKey: "segment", n: 100, medianLog: Math.log1p(1_000), madLog: 0.2 },
    adjustments: [
      { factor: "inventory", weight: 0.2, humanText: "Инвентарь повышает цену." },
      { factor: "risk", weight: -0.1, humanText: "Риск снижает цену." },
    ],
  });
  assert.equal(estimate.baseFairPrice, 1_000);
  assert.equal(estimate.adjustmentBreakdown.length, 2);
  assert.ok(estimate.adjustmentBreakdown[0].deltaRub > 0);
  assert.ok(estimate.adjustmentBreakdown[1].deltaRub < 0);
  assert.equal(
    estimate.baseFairPrice + estimate.adjustmentBreakdown.reduce((sum, item) => sum + item.deltaRub, 0),
    estimate.fairPrice
  );
});
