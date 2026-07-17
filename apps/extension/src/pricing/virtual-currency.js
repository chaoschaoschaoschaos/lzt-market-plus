const DEFAULT_RUB_PER_USD = 90;

const MODELS = {
  valorant: {
    code: "VP",
    amountFields: ["riot_valorant_inventory_value", "valorant_inventory_value"],
    // Approximation based on the large 11,000 VP / $99.99 bundle.
    usdPerUnit: 99.99 / 11_000,
    kind: "historical-spend",
    capture: { low: 0.035, median: 0.06, high: 0.11 },
    confidence: 0.78,
  },
  fortnite: {
    code: "V-Bucks",
    amountFields: ["fortnite_vbucks", "fortnite_balance"],
    // Current large bundle after the March 2026 pricing change: 12,500 / $89.99.
    usdPerUnit: 89.99 / 12_500,
    kind: "balance",
    capture: { low: 0.45, median: 0.62, high: 0.78 },
    confidence: 0.82,
  },
  "league-of-legends": {
    code: "RP",
    amountFields: ["riot_lol_wallet_riot", "lol_wallet_riot"],
    usdPerUnit: 99.99 / 13_500,
    kind: "balance",
    capture: { low: 0.35, median: 0.52, high: 0.7 },
    confidence: 0.62,
  },
  "world-of-tanks": {
    code: "Gold",
    amountFields: ["world_of_tanks_gold"],
    usdPerUnit: 99.99 / 25_000,
    kind: "balance",
    capture: { low: 0.22, median: 0.38, high: 0.58 },
    confidence: 0.52,
  },
  "wot-blitz": {
    code: "Gold",
    amountFields: ["wot_blitz_gold"],
    usdPerUnit: 99.99 / 25_000,
    kind: "balance",
    capture: { low: 0.22, median: 0.38, high: 0.58 },
    confidence: 0.5,
  },
  mihoyo: {
    code: "Genesis Crystals",
    amountFields: ["mihoyo_genesis_crystals", "genshin_genesis_crystals", "honkai_oneiric_shards"],
    usdPerUnit: 99.99 / 8_080,
    kind: "balance",
    capture: { low: 0.28, median: 0.46, high: 0.66 },
    confidence: 0.58,
  },
  rockstar: {
    code: "GTA$",
    amountFields: ["rockstar_gta_money"],
    usdPerUnit: 99.99 / 10_000_000,
    kind: "game-balance",
    capture: { low: 0.01, median: 0.025, high: 0.05 },
    confidence: 0.32,
  },
};

function finitePositive(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function firstAmount(item, fields) {
  for (const field of fields) {
    const amount = finitePositive(item?.[field]);
    if (amount) return { amount, field };
  }
  return { amount: 0, field: null };
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function resolveRubPerUsd(item) {
  const detected = finitePositive(item?.market_rub_per_usd);
  if (detected >= 40 && detected <= 200) {
    return { rate: detected, source: "page" };
  }
  return { rate: DEFAULT_RUB_PER_USD, source: "fallback" };
}

function valorantCollectionPremium(item) {
  const skins = finitePositive(item?.riot_valorant_skin_count ?? item?.valorant_skin_count);
  const knives = finitePositive(item?.riot_valorant_knife_count ?? item?.valorant_knife_count);
  const title = String(item?.title || item?.title_en || "");
  let premium = 0;

  if (skins >= 200) premium += 0.012;
  else if (skins >= 100) premium += 0.008;
  else if (skins >= 40) premium += 0.004;

  if (knives >= 20) premium += 0.012;
  else if (knives >= 8) premium += 0.008;
  else if (knives >= 2) premium += 0.004;

  if (/champions|vct\s*lock|arcane|kuronami|ignite|reaver|elderflame|древнее\s+пламя|мизерикорд/i.test(title)) {
    premium += 0.01;
  }

  return clamp(premium, 0, 0.04);
}

function adjustedCapture(category, item, capture) {
  if (category !== "valorant") return capture;
  const premium = valorantCollectionPremium(item);
  return {
    low: clamp(capture.low + premium * 0.25, 0.03, 0.075),
    median: clamp(capture.median + premium, 0.055, 0.11),
    high: clamp(capture.high + premium * 1.5, 0.1, 0.18),
  };
}

export function evaluateVirtualCurrency(category, item = {}) {
  const model = MODELS[String(category || "").toLowerCase()];
  if (!model) return null;

  const { amount, field } = firstAmount(item, model.amountFields);
  if (!amount) return null;

  const fx = resolveRubPerUsd(item);
  const capture = adjustedCapture(category, item, model.capture);
  const replacementUsd = amount * model.usdPerUnit;
  const replacementRub = replacementUsd * fx.rate;
  const lowRub = replacementRub * capture.low;
  const medianRub = replacementRub * capture.median;
  const highRub = replacementRub * capture.high;

  return {
    code: model.code,
    amount: Math.round(amount),
    amountField: field,
    kind: model.kind,
    usdPerUnit: model.usdPerUnit,
    replacementUsd: Math.round(replacementUsd * 100) / 100,
    replacementRub: Math.round(replacementRub),
    resaleLowRub: Math.max(1, Math.round(lowRub)),
    resaleMedianRub: Math.max(1, Math.round(medianRub)),
    resaleHighRub: Math.max(1, Math.round(highRub)),
    captureLow: capture.low,
    captureMedian: capture.median,
    captureHigh: capture.high,
    rubPerUsd: fx.rate,
    fxSource: fx.source,
    confidence: model.confidence * (fx.source === "page" ? 1 : 0.85),
  };
}

export function virtualCurrencyFeatures(category, item = {}) {
  const value = evaluateVirtualCurrency(category, item);
  if (!value) return {};
  return {
    virtual_currency_code: value.code,
    virtual_currency_amount: value.amount,
    virtual_currency_kind: value.kind,
    virtual_currency_replacement_usd: value.replacementUsd,
    virtual_currency_replacement_rub: value.replacementRub,
    virtual_currency_resale_low_rub: value.resaleLowRub,
    virtual_currency_resale_median_rub: value.resaleMedianRub,
    virtual_currency_resale_high_rub: value.resaleHighRub,
    virtual_currency_capture_median: value.captureMedian,
    virtual_currency_rub_per_usd: value.rubPerUsd,
    virtual_currency_fx_source: value.fxSource,
    virtual_currency_confidence: value.confidence,
  };
}

export { DEFAULT_RUB_PER_USD };
