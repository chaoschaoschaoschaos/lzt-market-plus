import test from "node:test";
import assert from "node:assert/strict";
import { summarizeRows, groupRows } from "../scripts/lib/benchmark-metrics.mjs";

test("benchmark metrics calculate error, coverage and ask-price baseline", () => {
  const rows = [
    { category: "steam", actualPrice: 100, predictedPrice: 90, askPrice: 150, fairLow: 80, fairHigh: 120, outerLow: 60, outerHigh: 140 },
    { category: "steam", actualPrice: 200, predictedPrice: 240, askPrice: 200, fairLow: 180, fairHigh: 260, outerLow: 150, outerHigh: 300 },
    { category: "valorant", actualPrice: 500, predictedPrice: 500, askPrice: 700, fairLow: 400, fairHigh: 600, outerLow: 300, outerHigh: 700 },
  ];
  const summary = summarizeRows(rows);
  assert.equal(summary.count, 3);
  assert.equal(summary.fairRangeCoverage, 1);
  assert.equal(summary.outerRangeCoverage, 1);
  assert.ok(summary.medianAbsolutePercentageError <= 0.1);
  assert.ok(summary.modelImprovementVsAskMedian > 0);

  const groups = groupRows(rows, (row) => row.category, 1);
  assert.equal(groups[0].key, "steam");
  assert.equal(groups[0].count, 2);
});

test("benchmark metrics mark synthetic records", () => {
  const summary = summarizeRows([
    { actualPrice: 100, predictedPrice: 100, synthetic: true },
    { actualPrice: 200, predictedPrice: 180, synthetic: false },
  ]);
  assert.equal(summary.syntheticCount, 1);
});
