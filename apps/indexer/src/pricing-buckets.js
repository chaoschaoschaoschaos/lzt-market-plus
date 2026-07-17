function numeric(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function bucketNumber(value, buckets) {
  const number = numeric(value);
  if (number == null) return "unknown";

  for (const bucket of buckets) {
    if (number <= bucket.max) return bucket.label;
  }

  return buckets[buckets.length - 1]?.label || "unknown";
}

function contentBucket(value) {
  return bucketNumber(value, [
    { max: 0, label: "content:0" },
    { max: 100, label: "content:1-100" },
    { max: 500, label: "content:101-500" },
    { max: 1500, label: "content:501-1500" },
    { max: 5000, label: "content:1501-5000" },
    { max: Number.POSITIVE_INFINITY, label: "content:5001+" },
  ]);
}

function ageBucket(value) {
  return bucketNumber(value, [
    { max: 30, label: "age:0-30d" },
    { max: 365, label: "age:31-365d" },
    { max: 365 * 3, label: "age:1-3y" },
    { max: 365 * 7, label: "age:3-7y" },
    { max: Number.POSITIVE_INFINITY, label: "age:7y+" },
  ]);
}

function gamesBucket(value) {
  return bucketNumber(value, [
    { max: 0, label: "games:0" },
    { max: 5, label: "games:1-5" },
    { max: 20, label: "games:6-20" },
    { max: 50, label: "games:21-50" },
    { max: Number.POSITIVE_INFINITY, label: "games:51+" },
  ]);
}

function rustHoursBucket(value) {
  return bucketNumber(value, [
    { max: 0, label: "rust-hours:0" },
    { max: 299, label: "rust-hours:1-299" },
    { max: 999, label: "rust-hours:300-999" },
    { max: 2499, label: "rust-hours:1000-2499" },
    { max: 4999, label: "rust-hours:2500-4999" },
    { max: Number.POSITIVE_INFINITY, label: "rust-hours:5000+" },
  ]);
}

function rustSkinsBucket(value) {
  return bucketNumber(value, [
    { max: 0, label: "rust-skins:0" },
    { max: 19, label: "rust-skins:1-19" },
    { max: 49, label: "rust-skins:20-49" },
    { max: 99, label: "rust-skins:50-99" },
    { max: 199, label: "rust-skins:100-199" },
    { max: Number.POSITIVE_INFINITY, label: "rust-skins:200+" },
  ]);
}

function cs2HoursBucket(value) {
  return bucketNumber(value, [
    { max: 0, label: "cs2-hours:0" },
    { max: 49, label: "cs2-hours:1-49" },
    { max: 199, label: "cs2-hours:50-199" },
    { max: 499, label: "cs2-hours:200-499" },
    { max: 999, label: "cs2-hours:500-999" },
    { max: Number.POSITIVE_INFINITY, label: "cs2-hours:1000+" },
  ]);
}

function cs2MedalsBucket(value) {
  return bucketNumber(value, [
    { max: 0, label: "cs2-medals:0" },
    { max: 2, label: "cs2-medals:1-2" },
    { max: 5, label: "cs2-medals:3-5" },
    { max: 9, label: "cs2-medals:6-9" },
    { max: Number.POSITIVE_INFINITY, label: "cs2-medals:10+" },
  ]);
}

function tgActivityBucket(value) {
  return bucketNumber(value, [
    { max: 0, label: "tg-act:0" },
    { max: 4, label: "tg-act:1-4" },
    { max: 19, label: "tg-act:5-19" },
    { max: Number.POSITIVE_INFINITY, label: "tg-act:20+" },
  ]);
}

function tgDcBucket(value) {
  const number = numeric(value);
  return number != null && number > 0 ? `tg-dc:${number}` : "tg-dc:0";
}

function hasPositive(value) {
  const number = numeric(value);
  return number != null && number > 0;
}

function parseFeatures(features) {
  if (!features) return {};
  if (typeof features === "object") return features;

  try {
    return JSON.parse(features);
  } catch {
    return {};
  }
}

function buildBucketKeys(row) {
  const features = parseFeatures(row.features);
  const content = contentBucket(row.content_value);
  const age = ageBucket(row.account_age_days);
  const games = gamesBucket(features.steam_game_count);
  const category = String(row.derived_category || "").toLowerCase();
  const keys = ["segment", content, `${content}|${age}`];

  if (category === "steam") {
    keys.push(`${content}|${age}|${games}`);

    const rustHours = rustHoursBucket(features.steam_rust_hours);
    const rustSkins = rustSkinsBucket(features.steam_rust_skins);
    if (hasPositive(features.steam_rust_hours)) {
      keys.push(`${content}|${rustHours}`);
      keys.push(`${content}|${age}|${rustHours}`);
      if (hasPositive(features.steam_rust_skins)) keys.push(`${content}|${rustHours}|${rustSkins}`);
    } else if (hasPositive(features.steam_rust_skins)) {
      keys.push(`${content}|${rustSkins}`);
    }

    const cs2Hours = cs2HoursBucket(features.steam_cs2_hours);
    const cs2Medals = cs2MedalsBucket(features.steam_cs2_medals);
    const hasPrime = Boolean(features.has_cs2_prime);
    if (hasPrime) keys.push(`${content}|cs2-prime`);
    if (hasPositive(features.steam_cs2_hours)) {
      keys.push(`${content}|${cs2Hours}`);
      keys.push(`${content}|${age}|${cs2Hours}`);
      if (hasPositive(features.steam_cs2_medals)) keys.push(`${content}|${cs2Hours}|${cs2Medals}`);
    } else if (hasPositive(features.steam_cs2_medals)) {
      keys.push(`${content}|${cs2Medals}`);
    }
  }

  if (category === "telegram") {
    const premium = features.telegram_premium ? "tg-premium:1" : "tg-premium:0";
    const dc = tgDcBucket(features.telegram_dc_id);
    const activity = tgActivityBucket(features.telegram_activity_score);

    keys.push(`${content}|${premium}`);
    keys.push(`${content}|${dc}`);
    keys.push(`${content}|${premium}|${dc}`);
    if (activity !== "tg-act:0") {
      keys.push(`${content}|${activity}`);
      keys.push(`${content}|${premium}|${activity}`);
    }
  }

  return keys;
}

function buildBucketFallbackKeys(row) {
  return buildBucketKeys(row).slice().reverse();
}

module.exports = {
  ageBucket,
  buildBucketFallbackKeys,
  buildBucketKeys,
  contentBucket,
  cs2HoursBucket,
  cs2MedalsBucket,
  gamesBucket,
  numeric,
  parseFeatures,
  rustHoursBucket,
  rustSkinsBucket,
  tgActivityBucket,
  tgDcBucket,
};
