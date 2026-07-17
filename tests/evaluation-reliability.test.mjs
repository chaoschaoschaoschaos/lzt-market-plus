import test from "node:test";
import assert from "node:assert/strict";

const { assessEvaluationReliability } = await import(
  `../apps/extension/src/pricing/snapshot-evaluator.js?reliability=${Date.now()}`
);

function baseRow(overrides = {}) {
  return {
    derived_category: "supercell",
    category_source: "explicit",
    price: 3_149,
    features: {},
    ...overrides,
  };
}

function baseResult(overrides = {}) {
  return {
    fairPrice: 4_900,
    lowThreshold: 2_900,
    highThreshold: 7_500,
    fairRange: { low: 2_900, median: 4_900, high: 7_500 },
    confidence: 0.72,
    ...overrides,
  };
}

test("absurd estimate is hidden when market evidence is tiny and contradictory", () => {
  const reliability = assessEvaluationReliability({
    row: baseRow(),
    stats: { n: 3, activeN: 3, soldN: 0 },
    result: baseResult({
      fairPrice: 111_111,
      lowThreshold: 100,
      highThreshold: 150_000,
      fairRange: { low: 100, median: 111_111, high: 150_000 },
      confidence: 0.2,
    }),
    breakdown: {
      basePrice: 400,
      finalPrice: 111_111,
      stages: [{ label: "Инвентарь", deltaRub: 110_711 }],
    },
  });

  assert.equal(reliability.status, "insufficient");
  assert.equal(reliability.showEstimate, false);
  assert.equal(reliability.showVerdict, false);
  assert.ok(reliability.reasons.some((reason) => reason.code === "market_sample_tiny"));
  assert.ok(reliability.reasons.some((reason) => reason.code === "listing_gap_extreme"));
});

test("well-supported market estimate remains publishable", () => {
  const reliability = assessEvaluationReliability({
    row: baseRow(),
    stats: { n: 150, activeN: 120, soldN: 30 },
    result: baseResult(),
    breakdown: { basePrice: 4_500, finalPrice: 4_900, stages: [{ deltaRub: 400 }] },
  });

  assert.equal(reliability.status, "reliable");
  assert.equal(reliability.showEstimate, true);
  assert.equal(reliability.showVerdict, true);
  assert.ok(reliability.score > 0.6);
});

test("large gap is allowed when independent inventory evidence is strong", () => {
  const reliability = assessEvaluationReliability({
    row: baseRow({
      price: 100,
      features: {
        category_value_resale_median_rub: 5_000,
        category_value_confidence: 0.82,
      },
    }),
    stats: { n: 100, activeN: 100, soldN: 0 },
    result: baseResult({ fairPrice: 5_000, confidence: 0.7 }),
    breakdown: { basePrice: 600, finalPrice: 5_000, stages: [{ deltaRub: 4_400 }] },
  });

  assert.notEqual(reliability.status, "insufficient");
  assert.equal(reliability.showEstimate, true);
  assert.ok(!reliability.reasons.some((reason) => reason.code === "listing_gap_extreme"));
});
