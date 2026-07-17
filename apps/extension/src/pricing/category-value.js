const DEFAULT_RUB_PER_USD = 90;

function positive(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function first(item, keys) {
  for (const key of keys) {
    const value = positive(item?.[key]);
    if (value) return value;
  }
  return 0;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function rubPerUsd(item) {
  const rate = positive(item?.market_rub_per_usd);
  return rate >= 40 && rate <= 200 ? rate : DEFAULT_RUB_PER_USD;
}

function result(kind, replacementUsd, lowUsd, medianUsd, highUsd, confidence, item, details = {}) {
  const fx = rubPerUsd(item);
  return {
    kind,
    replacementUsd: Math.round(replacementUsd * 100) / 100,
    resaleLowRub: Math.max(1, Math.round(lowUsd * fx)),
    resaleMedianRub: Math.max(1, Math.round(medianUsd * fx)),
    resaleHighRub: Math.max(1, Math.round(highUsd * fx)),
    rubPerUsd: fx,
    confidence: clamp(confidence, 0, 1),
    details,
  };
}

function discordValue(item) {
  const title = String(item?.title || "");
  const months = first(item, ["discord_nitro_months", "subscription_months", "months_left", "remaining_months"]) ||
    positive(title.match(/(\d+)\s*(?:months?|мес(?:яц(?:а|ев)?)?)/i)?.[1]);
  const boosts = first(item, ["discord_boosts_count"]) || positive(title.match(/(?:\+\s*)?(\d+)\s*boost/i)?.[1]);
  const hasNitro = Boolean(item?.discord_nitro) || /nitro/i.test(title);
  if (!months && !boosts && !hasNitro) return null;

  const nitroMonths = months || (hasNitro ? 1 : 0);
  const replacementUsd = nitroMonths * 9.99 + Math.max(0, boosts - 2) * 4.99;
  const promoLike = /sale|promo|trial|xbox|playstation|game\s*pass|gift|подар/i.test(title);
  const capture = promoLike
    ? { low: 0.015, median: 0.05, high: 0.12 }
    : { low: 0.06, median: 0.18, high: 0.38 };

  return result(
    "discord-subscription",
    replacementUsd,
    replacementUsd * capture.low,
    replacementUsd * capture.median,
    replacementUsd * capture.high,
    promoLike ? 0.62 : 0.72,
    item,
    { months: nitroMonths, boosts, promoLike }
  );
}

function tiktokValue(item) {
  const title = String(item?.title || "");
  const followers = first(item, ["tiktok_followers_count", "tiktok_followers", "followers_count"]);
  if (!followers) return null;

  const thousands = Math.max(0.05, followers / 1_000);
  let medianUsd = 18 * Math.pow(thousands, 0.72);
  const stream = Boolean(item?.tiktok_stream) || /стрим|stream/i.test(title);
  const verified = Boolean(item?.tiktok_verified);
  if (stream) medianUsd *= 1.2;
  if (verified) medianUsd *= 1.35;
  medianUsd = clamp(medianUsd, 3, 1_200);

  return result(
    "social-audience",
    medianUsd * 2.2,
    medianUsd * 0.45,
    medianUsd,
    medianUsd * 2.1,
    followers >= 1_000 ? 0.68 : 0.52,
    item,
    { followers: Math.round(followers), stream, verified }
  );
}

function supercellValue(item) {
  const title = String(item?.title || "");
  const isBrawl = /brawl\s*stars?|бравлер/i.test(title) || Boolean(item?.brawl_stars_brawlers_count);
  if (!isBrawl) return null;

  const brawlers = first(item, ["brawl_stars_brawlers_count"]);
  const maxPower = first(item, ["brawl_stars_max_power_brawlers_count"]) || (/макс\s*сил/i.test(title) ? brawlers : 0);
  const gems = first(item, ["supercell_gems", "brawl_stars_gems"]);
  const doublePrime = first(item, ["brawl_stars_double_prime_count"]);
  const registerYear = first(item, ["supercell_register_year"]);

  if (!brawlers && !gems && !doublePrime) return null;

  // 2,000 Brawl Stars gems are roughly a $100 top-up anchor; progression itself
  // is discounted heavily because it cannot be transferred or refunded.
  const gemReplacementUsd = gems * (99.99 / 2_000);
  const progressionReplacementUsd = maxPower * 4 + Math.max(0, brawlers - maxPower) * 0.6 + doublePrime * 12;
  const ageBonusUsd = registerYear >= 2017 && registerYear <= new Date().getFullYear()
    ? clamp((new Date().getFullYear() - registerYear) * 1.5, 0, 15)
    : 0;

  const replacementUsd = gemReplacementUsd + progressionReplacementUsd;
  const medianUsd = maxPower * 1.3 + Math.max(0, brawlers - maxPower) * 0.18 +
    gemReplacementUsd * 0.45 + doublePrime * 5 + ageBonusUsd;

  return result(
    "brawl-stars-progress",
    replacementUsd,
    medianUsd * 0.45,
    medianUsd,
    medianUsd * 1.8,
    maxPower >= 10 ? 0.73 : 0.58,
    item,
    {
      brawlers: Math.round(brawlers),
      maxPower: Math.round(maxPower),
      gems: Math.round(gems),
      gemReplacementUsd: Math.round(gemReplacementUsd * 100) / 100,
      doublePrime: Math.round(doublePrime),
      registerYear: Math.round(registerYear),
    }
  );
}

function robloxValue(item) {
  const balance = first(item, ["roblox_robux", "roblox_balance"]);
  const inventory = first(item, ["roblox_inventory_value_robux", "roblox_inventory_value"]);
  const rap = first(item, ["roblox_rap"]);
  const gamepasses = first(item, ["roblox_gamepasses_value_robux", "roblox_gamepasses_value"]);
  const donate = first(item, ["roblox_all_time_donate", "roblox_alltimedonate"]);
  const offsale = first(item, ["roblox_offsale_count"]);
  if (!balance && !inventory && !rap && !gamepasses && !donate) return null;

  const usdPerRobux = 0.01;
  const replacementUsd = (balance + inventory + rap + gamepasses + donate) * usdPerRobux;
  const lowUsd = balance * usdPerRobux * 0.25 + inventory * usdPerRobux * 0.025 +
    rap * usdPerRobux * 0.20 + gamepasses * usdPerRobux * 0.01 + donate * usdPerRobux * 0.002;
  const medianUsd = balance * usdPerRobux * 0.42 + inventory * usdPerRobux * 0.075 +
    rap * usdPerRobux * 0.35 + gamepasses * usdPerRobux * 0.03 + donate * usdPerRobux * 0.008;
  const highUsd = balance * usdPerRobux * 0.60 + inventory * usdPerRobux * 0.16 +
    rap * usdPerRobux * 0.55 + gamepasses * usdPerRobux * 0.07 + donate * usdPerRobux * 0.02;
  const offsaleMultiplier = 1 + clamp(offsale / 5_000, 0, 0.16);

  return result(
    "roblox-assets",
    replacementUsd,
    lowUsd * offsaleMultiplier,
    medianUsd * offsaleMultiplier,
    highUsd * offsaleMultiplier,
    inventory >= 1_000 || donate >= 10_000 ? 0.76 : 0.58,
    item,
    {
      balance: Math.round(balance),
      inventory: Math.round(inventory),
      rap: Math.round(rap),
      gamepasses: Math.round(gamepasses),
      donate: Math.round(donate),
      offsale: Math.round(offsale),
    }
  );
}

export function evaluateCategoryValue(category, item = {}) {
  switch (String(category || "").toLowerCase()) {
    case "discord": return discordValue(item);
    case "tiktok": return tiktokValue(item);
    case "supercell": return supercellValue(item);
    case "roblox": return robloxValue(item);
    default: return null;
  }
}

export function categoryValueFeatures(category, item = {}) {
  const value = evaluateCategoryValue(category, item);
  if (!value) return {};
  return {
    category_value_kind: value.kind,
    category_value_replacement_usd: value.replacementUsd,
    category_value_resale_low_rub: value.resaleLowRub,
    category_value_resale_median_rub: value.resaleMedianRub,
    category_value_resale_high_rub: value.resaleHighRub,
    category_value_rub_per_usd: value.rubPerUsd,
    category_value_confidence: value.confidence,
    category_value_details: value.details,
  };
}
