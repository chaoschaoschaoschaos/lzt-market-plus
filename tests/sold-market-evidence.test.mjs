import test from "node:test";
import assert from "node:assert/strict";

const syntheticSnapshot = {
  version: 3,
  pricingModelVersion: "sold-market-v1",
  generatedAt: new Date().toISOString(),
  stats: [
    {
      segmentKey: "ea|resale",
      bucketKey: "segment",
      n: 100,
      medianLog: Math.log1p(1000),
      q10Log: Math.log1p(500),
      q25Log: Math.log1p(750),
      q75Log: Math.log1p(1400),
      q90Log: Math.log1p(2000),
      madLog: 0.35,
    },
  ],
  soldStats: [
    {
      segmentKey: "ea|resale",
      bucketKey: "segment",
      n: 20,
      medianLog: Math.log1p(620),
      q10Log: Math.log1p(400),
      q25Log: Math.log1p(520),
      q75Log: Math.log1p(780),
      q90Log: Math.log1p(950),
      madLog: 0.22,
      medianTimeToSaleHours: 36,
    },
  ],
};

globalThis.chrome = {
  runtime: { getURL: (path) => `mock-extension://${path}` },
  storage: { local: { get: async () => ({}), set: async () => undefined } },
};
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => syntheticSnapshot });

const { evaluateFromSnapshot } = await import(
  `../apps/extension/src/pricing/snapshot-evaluator.js?sold=${Date.now()}`
);

test("sold prices pull the market anchor below active asking prices", async () => {
  const response = await evaluateFromSnapshot({
    item_id: 7001,
    category_hint: "ea",
    item_origin: "resale",
    price: 700,
    title: "EA account",
  });
  const data = response.data?.data;
  assert.equal(response.ok, true);
  assert.equal(data.evaluation.marketEvidence.soldListings, 20);
  assert.equal(data.evaluation.marketEvidence.activeListings, 100);
  assert.ok(data.evaluation.marketEvidence.soldWeight >= 0.35);
  assert.equal(data.evaluation.marketEvidence.medianTimeToSaleHours, 36);
  assert.ok(data.evaluation.breakdown.basePrice < 1000);
  assert.ok(data.evaluation.fairPrice < 1000);
  assert.ok(data.explanations.some((item) => item.factor === "market.sold-evidence"));
});
