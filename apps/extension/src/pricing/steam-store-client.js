import { CONFIG } from "../config.js";

const STORE_ENDPOINT = "https://store.steampowered.com/api/appdetails";
const CACHE_PREFIX = "steam-store-price:";

function numberOrZero(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function integerOrZero(value) {
  return Math.max(0, Math.floor(numberOrZero(value)));
}

function objectOrEmpty(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function unwrapItem(payload) {
  return objectOrEmpty(payload?.item ?? payload?.raw ?? payload);
}

function normalizeCountry(value) {
  const country = String(value || "").trim().toUpperCase();
  return /^[A-Z]{2}$/.test(country) ? country : "RU";
}

function appFromEntry(key, raw) {
  const game = objectOrEmpty(raw);
  const appid = integerOrZero(game.appid ?? game.app_id ?? game.appId ?? key);
  if (!appid) return null;
  return {
    appid,
    title: String(game.title ?? game.name ?? game.abbr ?? "").trim(),
    playtimeMinutes: numberOrZero(game.playtime_forever ?? game.playtimeForever),
  };
}

function evenlySample(items, count) {
  if (count <= 0 || !items.length) return [];
  if (items.length <= count) return items.slice();
  const sampled = [];
  for (let index = 0; index < count; index += 1) {
    const position = Math.round((index * (items.length - 1)) / Math.max(1, count - 1));
    sampled.push(items[position]);
  }
  return sampled;
}

export function extractSteamApps(payload, limit = CONFIG.STEAM_STORE_MAX_GAMES || 24) {
  const item = unwrapItem(payload);
  const fullGames = objectOrEmpty(item.steam_full_games ?? item.steamFullGames);
  const list = objectOrEmpty(fullGames.list);
  const seen = new Set();
  const apps = [];

  for (const [key, value] of Object.entries(list)) {
    const app = appFromEntry(key, value);
    if (!app || seen.has(app.appid)) continue;
    seen.add(app.appid);
    apps.push(app);
  }

  const safeLimit = Math.max(1, Math.min(60, Math.floor(Number(limit) || 24)));
  if (apps.length <= safeLimit) {
    return apps.map((app) => ({ ...app, sampleRole: "full", populationWeight: 1 }));
  }

  // Keep a small certainty stratum for the most played games and spend most of
  // the request budget on an even sample of the remaining library. Only the
  // representative stratum is extrapolated, so expensive favourites cannot be
  // multiplied across hundreds of unrelated games.
  const byPlaytime = apps.slice().sort((a, b) => b.playtimeMinutes - a.playtimeMinutes || a.appid - b.appid);
  const topCount = Math.max(1, Math.min(6, Math.floor(safeLimit * 0.25)));
  const top = byPlaytime.slice(0, topCount).map((app) => ({
    ...app,
    sampleRole: "top-playtime",
    populationWeight: 1,
  }));
  const topIds = new Set(top.map((app) => app.appid));
  const remainder = apps.filter((app) => !topIds.has(app.appid)).sort((a, b) => a.appid - b.appid);
  const representative = evenlySample(remainder, safeLimit - top.length);
  const representativeWeight = representative.length > 0 ? remainder.length / representative.length : 1;

  return [
    ...top,
    ...representative.map((app) => ({
      ...app,
      sampleRole: "representative",
      populationWeight: representativeWeight,
    })),
  ];
}

export function parseSteamStoreApp(appid, payload) {
  const root = objectOrEmpty(payload);
  const record = objectOrEmpty(root[String(appid)] ?? root[appid]);
  if (record.success !== true) return { appid, status: "unavailable" };
  const data = objectOrEmpty(record.data);
  if (data.is_free === true) {
    return { appid, status: "free", name: String(data.name || "").trim() };
  }
  if (String(data.type || "game").toLowerCase() !== "game") {
    return { appid, status: "non-game", name: String(data.name || "").trim() };
  }
  const price = objectOrEmpty(data.price_overview);
  const currentMinor = integerOrZero(price.final);
  const regularMinor = integerOrZero(price.initial) || currentMinor;
  const currency = String(price.currency || "").trim().toUpperCase();
  if (!currentMinor || !regularMinor || !currency) {
    return { appid, status: "unavailable", name: String(data.name || "").trim() };
  }

  return {
    appid,
    status: "priced",
    name: String(data.name || "").trim(),
    currency,
    regularMinor,
    currentMinor,
    discountPercent: clamp(integerOrZero(price.discount_percent), 0, 100),
  };
}

export function summarizeSteamStorePrices({ apps, results, country, totalGameCount }) {
  const appById = new Map(apps.map((app) => [app.appid, app]));
  const priced = results.filter((result) => result?.status === "priced");
  const free = results.filter((result) => result?.status === "free");
  const unavailable = results.filter((result) => result?.status === "unavailable" || result?.status === "non-game");
  const byCurrency = new Map();

  for (const result of priced) {
    const group = byCurrency.get(result.currency) || [];
    group.push(result);
    byCurrency.set(result.currency, group);
  }

  const [currency, dominant] = [...byCurrency.entries()].sort((a, b) => b[1].length - a[1].length)[0] || [null, []];
  const dominantIds = new Set(dominant.map((result) => result.appid));
  const weightOf = (appid) => Math.max(0, Number(appById.get(appid)?.populationWeight) || 1);
  const regularTotalMinor = dominant.reduce((sum, result) => sum + result.regularMinor, 0);
  const currentTotalMinor = dominant.reduce((sum, result) => sum + result.currentMinor, 0);
  const regularEstimatedTotalMinor = Math.round(
    dominant.reduce((sum, result) => sum + result.regularMinor * weightOf(result.appid), 0)
  );
  const currentEstimatedTotalMinor = Math.round(
    dominant.reduce((sum, result) => sum + result.currentMinor * weightOf(result.appid), 0)
  );
  const saleRatio = regularEstimatedTotalMinor > 0
    ? clamp(currentEstimatedTotalMinor / regularEstimatedTotalMinor, 0.05, 1)
    : 1;
  const averageRegularMinor = dominant.length ? regularTotalMinor / dominant.length : 0;
  const averageCurrentMinor = dominant.length ? currentTotalMinor / dominant.length : 0;
  const averageDiscountPercent = dominant.length
    ? dominant.reduce((sum, result) => sum + result.discountPercent, 0) / dominant.length
    : 0;
  const requestedGameCount = apps.length;
  const pricedGameCount = dominant.length;
  const knownGameCount = pricedGameCount + free.length;
  const estimatedPaidGameCount = Math.round(
    apps.reduce((sum, app) => sum + (dominantIds.has(app.appid) ? weightOf(app.appid) : 0), 0)
  );
  const librarySize = Math.max(integerOrZero(totalGameCount), requestedGameCount);

  return {
    source: "steam-store-appdetails",
    observedAt: new Date().toISOString(),
    country,
    currency,
    requestedGameCount,
    pricedGameCount,
    knownGameCount,
    estimatedPaidGameCount: clamp(estimatedPaidGameCount, pricedGameCount, librarySize),
    freeGameCount: free.length,
    unavailableGameCount: unavailable.length + Math.max(0, priced.length - dominant.length),
    regularTotalMinor,
    currentTotalMinor,
    regularEstimatedTotalMinor,
    currentEstimatedTotalMinor,
    saleRatio: Number(saleRatio.toFixed(4)),
    sampleCoverage: librarySize > 0 ? Number((requestedGameCount / librarySize).toFixed(4)) : 0,
    priceCoverage: requestedGameCount > 0 ? Number((knownGameCount / requestedGameCount).toFixed(4)) : 0,
    libraryCoverage: librarySize > 0 ? Number((knownGameCount / librarySize).toFixed(4)) : 0,
    averageRegularMinor: Math.round(averageRegularMinor),
    averageCurrentMinor: Math.round(averageCurrentMinor),
    averageDiscountPercent: Number(averageDiscountPercent.toFixed(2)),
  };
}

function cacheKey(country, appid) {
  return `${CACHE_PREFIX}${country}:${appid}`;
}

async function readCache(country, apps) {
  const keys = apps.map((app) => cacheKey(country, app.appid));
  const cached = keys.length ? await chrome.storage.local.get(keys) : {};
  const fresh = new Map();
  const missing = [];
  const ttl = CONFIG.STEAM_STORE_CACHE_TTL_MS || 24 * 60 * 60 * 1000;

  for (const app of apps) {
    const entry = cached[cacheKey(country, app.appid)];
    if (entry?.at && Date.now() - entry.at < ttl && entry.result) fresh.set(app.appid, entry.result);
    else missing.push(app);
  }

  return { fresh, missing };
}

async function writeCache(country, results) {
  const patch = {};
  for (const result of results) {
    patch[cacheKey(country, result.appid)] = { at: Date.now(), result };
  }
  if (Object.keys(patch).length) await chrome.storage.local.set(patch);
}

async function fetchBatch(apps, country) {
  if (!apps.length) return [];
  const url = new URL(STORE_ENDPOINT);
  url.searchParams.set("appids", apps.map((app) => app.appid).join(","));
  url.searchParams.set("cc", country);
  url.searchParams.set("l", "english");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONFIG.STEAM_STORE_TIMEOUT_MS || 6000);

  try {
    const response = await fetch(url.toString(), {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`steam_store_http_${response.status}`);
    const payload = await response.json();
    return apps.map((app) => parseSteamStoreApp(app.appid, payload));
  } finally {
    clearTimeout(timer);
  }
}

async function fetchMissing(apps, country) {
  const batchSize = Math.max(1, Math.min(20, CONFIG.STEAM_STORE_BATCH_SIZE || 10));
  const results = [];
  for (let index = 0; index < apps.length; index += batchSize) {
    const batch = apps.slice(index, index + batchSize);
    try {
      const batchResults = await fetchBatch(batch, country);
      const unavailable = batchResults.filter((result) => result.status === "unavailable");

      // Some Store deployments answer multi-app requests incompletely. Retry only
      // missing apps one-by-one; this keeps the common path fast while avoiding a
      // silently underpriced library when a batch response contains one record.
      if (batch.length > 1 && unavailable.length > 0 && unavailable.length < batch.length) {
        const retryIds = new Set(unavailable.map((result) => result.appid));
        const retried = [];
        for (const app of batch.filter((entry) => retryIds.has(entry.appid))) {
          try {
            retried.push(...(await fetchBatch([app], country)));
          } catch {
            retried.push({ appid: app.appid, status: "unavailable" });
          }
        }
        const retriedById = new Map(retried.map((result) => [result.appid, result]));
        results.push(...batchResults.map((result) => retriedById.get(result.appid) || result));
      } else {
        results.push(...batchResults);
      }
    } catch {
      // Store enrichment is optional. Mark the batch unavailable and let the pricing
      // engine fall back to the LZT aggregate instead of failing the whole evaluation.
      results.push(...batch.map((app) => ({ appid: app.appid, status: "unavailable" })));
    }
  }
  return results;
}

export async function enrichSteamStorePricing(payload) {
  if (CONFIG.ENABLE_STEAM_STORE_PRICES === false) return payload;
  const item = unwrapItem(payload);
  const apps = extractSteamApps(item);
  if (!apps.length) return payload;

  const country = normalizeCountry(item.steam_country ?? item.steamCountry);
  const fullGames = objectOrEmpty(item.steam_full_games ?? item.steamFullGames);
  const totalGameCount = Math.max(integerOrZero(item.steam_game_count), integerOrZero(fullGames.total), apps.length);
  const { fresh, missing } = await readCache(country, apps);
  const fetched = await fetchMissing(missing, country);
  await writeCache(country, fetched);
  const results = apps.map((app) => fresh.get(app.appid) || fetched.find((result) => result.appid === app.appid) || { appid: app.appid, status: "unavailable" });
  const observation = summarizeSteamStorePrices({ apps, results, country, totalGameCount });

  const enrichedItem = { ...item, steam_store_pricing: observation };
  if (payload?.item && typeof payload === "object") return { ...payload, item: enrichedItem };
  if (payload?.raw && typeof payload === "object") return { ...payload, raw: enrichedItem };
  return enrichedItem;
}
