import test from "node:test";
import assert from "node:assert/strict";

const { evaluateVirtualCurrency } = await import(
  `../apps/extension/src/pricing/virtual-currency.js?test=${Date.now()}`
);

test("Valorant VP replacement cost uses page USD/RUB rate and collection premium", () => {
  const value = evaluateVirtualCurrency("valorant", {
    title: 'Ga | EU | 245 скинов, 24 ножей | ~136 040 VP | Champions 2023 | VCT LOCK//IN',
    riot_valorant_inventory_value: 136_040,
    riot_valorant_skin_count: 245,
    riot_valorant_knife_count: 24,
    market_rub_per_usd: 4_999 / 64.19,
  });

  assert.equal(value.code, "VP");
  assert.equal(value.amount, 136_040);
  assert.ok(value.replacementUsd > 1_200 && value.replacementUsd < 1_300);
  assert.ok(value.resaleMedianRub > 8_000);
  assert.ok(value.resaleLowRub > 3_500);
  assert.ok(value.resaleHighRub > value.resaleMedianRub);
  assert.equal(value.fxSource, "page");
});

test("current Fortnite pricing anchor values V-Bucks in dollars", () => {
  const value = evaluateVirtualCurrency("fortnite", {
    fortnite_vbucks: 12_500,
    market_rub_per_usd: 80,
  });

  assert.equal(value.code, "V-Bucks");
  assert.ok(Math.abs(value.replacementUsd - 89.99) < 0.1);
  assert.ok(value.resaleMedianRub > 4_000);
});
