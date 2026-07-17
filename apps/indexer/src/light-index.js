#!/usr/bin/env node

/*
  LZT Market Plus light index collector.

  What it does:
  - scans configured category search endpoints;
  - additionally splits every category into price buckets to avoid shallow API windows;
  - stores raw light items as NDJSON;
  - writes a checkpoint so the run can continue after restart;
  - prints progress about every 15 seconds.

  Edit API_TOKENS or set LZT_TOKENS=token1,token2 before running.
*/

const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");

const CONFIG = {
  apiBase: "https://prod-api.lzt.market",
  outputDir: path.resolve(__dirname, "../../../data"),
  outputFile: "light-index.ndjson",
  checkpointFile:
    process.env.LZT_CHECKPOINT_FILE ||
    ((process.env.LZT_ONLY_CATEGORIES || "").trim()
      ? `light-index-${(process.env.LZT_ONLY_CATEGORIES || "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-")}-checkpoint.json`
      : "light-index-checkpoint.json"),
  onlyCategories: process.env.LZT_ONLY_CATEGORIES || "",
  perPage: 100,
  reportEveryMs: 15_000,
  requestTimeoutMs: 25_000,
  requestSpacingMs: 3_250,
  maxRetries: 2,
  maxEmptyPagesPerJob: 1,
  stopJobAfterPages: 0,
  scanPriceBuckets: true,
  scanOrigins: true,
  includeBaseJobs: false,
  checkpointVersion: 4,
  defaultMinPrice: 25,
  lowYieldSkipPages: Number(process.env.LZT_LOW_YIELD_SKIP_PAGES || 5),
  lowYieldMaxNewRatio: Number(process.env.LZT_LOW_YIELD_MAX_NEW_RATIO || 0.15),
  lowYieldMinScanned: Number(process.env.LZT_LOW_YIELD_MIN_SCANNED || 300),
  categoryMinPrice: {
    telegram: 0,
  },
};

const COMMON_ORIGINS = [
  { label: "brute", value: "brute" },
  { label: "phishing", value: "phishing" },
  { label: "stealer", value: "stealer" },
  { label: "autoreg", value: "autoreg" },
  { label: "personal", value: "personal" },
  { label: "resale", value: "resale" },
  { label: "retrieve_via_support", value: "retrieve_via_support" },
];

const CATEGORY_ORIGIN_EXTRAS = {
  steam: [{ label: "dummy", value: "dummy" }],
  telegram: [{ label: "self_registration", value: "self_registration" }],
};

const PRICE_BUCKETS = [
  { label: "0-100", params: { pmax: 100 } },
  { label: "101-300", params: { pmin: 101, pmax: 300 } },
  { label: "301-700", params: { pmin: 301, pmax: 700 } },
  { label: "701-1500", params: { pmin: 701, pmax: 1500 } },
  { label: "1501-3000", params: { pmin: 1501, pmax: 3000 } },
  { label: "3001-7000", params: { pmin: 3001, pmax: 7000 } },
  { label: "7001-15000", params: { pmin: 7001, pmax: 15000 } },
  { label: "15001-50000", params: { pmin: 15001, pmax: 50000 } },
  { label: "50001+", params: { pmin: 50001 } },
];

const TELEGRAM_PRICE_BUCKETS = [
  { label: "0-5", params: { pmax: 5 } },
  { label: "6-10", params: { pmin: 6, pmax: 10 } },
  { label: "11-15", params: { pmin: 11, pmax: 15 } },
  { label: "16-20", params: { pmin: 16, pmax: 20 } },
  { label: "21-25", params: { pmin: 21, pmax: 25 } },
  { label: "26-50", params: { pmin: 26, pmax: 50 } },
  { label: "51-100", params: { pmin: 51, pmax: 100 } },
  { label: "101-300", params: { pmin: 101, pmax: 300 } },
  { label: "301-700", params: { pmin: 301, pmax: 700 } },
  { label: "701-1500", params: { pmin: 701, pmax: 1500 } },
  { label: "1501-3000", params: { pmin: 1501, pmax: 3000 } },
  { label: "3001-7000", params: { pmin: 3001, pmax: 7000 } },
  { label: "7001-15000", params: { pmin: 7001, pmax: 15000 } },
  { label: "15001-50000", params: { pmin: 15001, pmax: 50000 } },
  { label: "50001+", params: { pmin: 50001 } },
];

const API_TOKENS = [
  // "PASTE_TOKEN_1_HERE",
  // "PASTE_TOKEN_2_HERE",
  // "PASTE_TOKEN_3_HERE",
  ...(process.env.LZT_TOKENS || "")
    .split(",")
    .map((token) => token.trim())
    .filter(Boolean),
]
  .map((token, index) => ({
    label: `token-${index + 1}`,
    token,
    nextAt: 0,
    requests: 0,
    errors: 0,
  }))
  .filter((entry) => entry.token && !entry.token.includes("PASTE_"));

// Reserved for a later transport layer. Do not rely on proxies for rate-limit bypass.
const PROXIES = [
  // "http://user:pass@host:port",
];

const CATEGORIES = [
  { name: "Steam", path: "steam", expected: 200_000 },
  { name: "Telegram", path: "telegram", expected: 230_000 },
  { name: "Fortnite", path: "fortnite", expected: 35_000 },
  { name: "Riot", path: "riot", expected: 50_000 },
  { name: "Valorant", path: "valorant", apiPath: "riot", apiParams: { valorant_level_min: 1 }, expected: 33_000 },
  { name: "League of Legends", path: "league-of-legends", apiPath: "riot", apiParams: { lol_level_min: 1 }, expected: 19_000 },
  { name: "EA", path: "ea", expected: 23_000 },
  { name: "Ubisoft", path: "ubisoft", apiPath: "uplay", expected: 10_000 },
  { name: "Minecraft", path: "minecraft", expected: 1_800 },
  { name: "Supercell", path: "supercell", expected: 9_000 },
  { name: "Roblox", path: "roblox", expected: 30_000 },
  { name: "World of Tanks", path: "world-of-tanks", expected: 96_000 },
  { name: "WOT Blitz", path: "wot-blitz", expected: 41_000 },
  { name: "Epic Games", path: "epic-games", apiPath: "epicgames", expected: 37_000 },
  { name: "Gifts", path: "gifts", expected: 500 },
  { name: "Tarkov", path: "tarkov", apiPaths: ["tarkov", "escape-from-tarkov", "eft", "escapefromtarkov"], expected: 350 },
  { name: "Rockstar", path: "rockstar", apiPath: "socialclub", expected: 280 },
  { name: "Discord", path: "discord", expected: 31_000 },
  { name: "TikTok", path: "tiktok", expected: 70_000 },
  { name: "Instagram", path: "instagram", expected: 6_300 },
  { name: "Battle.net", path: "battlenet", expected: 7_000 },
  { name: "LLMS", path: "llms", apiPath: "llm", expected: 330 },
  { name: "Mihoyo", path: "mihoyo", expected: 4_200 },
  { name: "VPN", path: "vpn", expected: 10_500 },
  { name: "Warface", path: "warface", expected: 3_000 },
  { name: "Hytale", path: "hytale", expected: 1_000 },
];

const state = {
  scanned: 0,
  newItems: 0,
  duplicates: 0,
  requests: 0,
  errors: 0,
  currentCategory: "-",
  currentJob: "-",
  currentJobNumber: 0,
  totalJobs: 0,
  currentPage: 0,
  startedAt: Date.now(),
  lastItemAt: Date.now(),
  currentRequestStartedAt: null,
  reportWindowStartedAt: Date.now(),
  reportWindowScannedBase: 0,
  sessionScannedBase: 0,
  sessionNewBase: 0,
  sessionDuplicateBase: 0,
  seen: new Set(),
  stopped: false,
};

const outputPath = path.join(CONFIG.outputDir, CONFIG.outputFile);
const checkpointPath = path.join(CONFIG.outputDir, CONFIG.checkpointFile);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function ensureOutputDir() {
  fs.mkdirSync(CONFIG.outputDir, { recursive: true });
}

async function loadSeenItems() {
  if (!fs.existsSync(outputPath)) return 0;

  let loaded = 0;
  const stream = fs.createReadStream(outputPath, { encoding: "utf8" });
  const reader = readline.createInterface({
    input: stream,
    crlfDelay: Infinity,
  });

  for await (const line of reader) {
    if (!line.trim()) continue;

    try {
      const row = JSON.parse(line);
      const itemId = row.item_id ?? getItemId(row.item);
      if (!itemId) continue;

      const key = String(itemId);
      if (!state.seen.has(key)) {
        state.seen.add(key);
        loaded += 1;
      }
    } catch {
      // Ignore a partial/corrupted last line from an interrupted run.
    }
  }

  return loaded;
}

function getEnabledCategories() {
  const keys = CONFIG.onlyCategories
    .split(",")
    .map((key) => key.trim().toLowerCase())
    .filter(Boolean);

  if (!keys.length) return CATEGORIES;

  const wanted = new Set(keys);
  return CATEGORIES.filter((category) => wanted.has(category.path.toLowerCase()) || wanted.has(category.name.toLowerCase()));
}

function createScanPlan() {
  const jobs = [];

  getEnabledCategories().forEach((category) => {
    const categoryIndex = CATEGORIES.findIndex((entry) => entry.path === category.path);
    const origins = CONFIG.scanOrigins ? getOriginsForCategory(category) : [null];

    getCategoryApiPaths(category).forEach((apiPath) => {
      origins.forEach((origin) => {
        if (CONFIG.includeBaseJobs || !CONFIG.scanPriceBuckets) {
          const params = applyCategoryApiParams(category, applyOriginParam(origin, applyCategoryMinPrice(category, {})));
          jobs.push({
            kind: "base",
            label: createJobLabel(category, origin, "base", params, apiPath),
            key: createJobKey(category, "base", params, apiPath),
            category,
            categoryIndex,
            apiPath,
            origin,
            params,
          });
        }

        if (!CONFIG.scanPriceBuckets) return;

        getPriceBucketsForCategory(category).forEach((bucket) => {
          const params = applyCategoryApiParams(category, applyOriginParam(origin, applyCategoryMinPrice(category, bucket.params)));
          jobs.push({
            kind: "price",
            label: createJobLabel(category, origin, "price", params, apiPath),
            key: createJobKey(category, "price", params, apiPath),
            category,
            categoryIndex,
            apiPath,
            origin,
            params,
          });
        });
      });
    });
  });

  return jobs;
}

function getCategoryApiPaths(category) {
  if (Array.isArray(category.apiPaths) && category.apiPaths.length) return category.apiPaths;
  return [category.apiPath || category.path];
}

function applyCategoryApiParams(category, params) {
  return { ...(category.apiParams || {}), ...params };
}

function getOriginsForCategory(category) {
  return [...COMMON_ORIGINS, ...(CATEGORY_ORIGIN_EXTRAS[category.path] || [])];
}

function applyOriginParam(origin, params) {
  if (!origin) return { ...params };
  return { ...params, "origin[]": origin.value };
}

function createJobLabel(category, origin, kind, params, apiPath) {
  const originPart = origin ? ` / origin ${origin.label}` : "";
  const targetPart = kind === "price" ? ` / price ${formatPriceRange(params)}` : " / base";
  const apiPart = apiPath && apiPath !== category.path ? ` / api ${apiPath}` : "";
  return `${category.name}${apiPart}${originPart}${targetPart}`;
}

function formatPriceRange(params) {
  const min = params?.pmin;
  const max = params?.pmax;

  if (min != null && max != null) return `${min}-${max}`;
  if (max != null) return `0-${max}`;
  if (min != null) return `${min}+`;
  return "all";
}

function createJobKey(category, kind, params, apiPath = category.apiPath || category.path) {
  const paramsKey = Object.keys(params || {})
    .sort()
    .map((key) => `${key}:${params[key]}`)
    .join(",");
  return `${category.path}|${apiPath}|${kind}|${paramsKey}`;
}

function getPriceBucketsForCategory(category) {
  if (category.path === "telegram") return TELEGRAM_PRICE_BUCKETS;
  return PRICE_BUCKETS;
}

function getCategoryMinPrice(category) {
  const override =
    CONFIG.categoryMinPrice[category.path] ??
    CONFIG.categoryMinPrice[category.name.toLowerCase()];
  const rawMinPrice = override ?? CONFIG.defaultMinPrice;
  const minPrice = Number(rawMinPrice);

  if (!Number.isFinite(minPrice) || minPrice <= 0) return null;
  return minPrice;
}

function applyCategoryMinPrice(category, params) {
  const minPrice = getCategoryMinPrice(category);
  const nextParams = { ...params };

  if (minPrice === null) return nextParams;

  const currentMinPrice = Number(nextParams.pmin);
  if (!Number.isFinite(currentMinPrice) || currentMinPrice < minPrice) {
    nextParams.pmin = minPrice;
  }

  return nextParams;
}

function findJobIndex(jobs, categoryIndex, kind) {
  return jobs.findIndex((job) => job.categoryIndex === categoryIndex && (!kind || job.kind === kind));
}

function findCategoryIndexFromJobLabel(label) {
  const value = String(label || "");
  return CATEGORIES.findIndex((category) => value.startsWith(`${category.name} /`));
}

function migrateLegacyCheckpoint(checkpoint, jobs) {
  const rawCategoryIndex = Number(checkpoint.categoryIndex || 0);
  const categoryIndex = Math.max(0, Math.min(rawCategoryIndex, CATEGORIES.length - 1));
  const page = Math.max(1, Number(checkpoint.nextPage || checkpoint.page || 1));

  if (checkpoint.version) {
    const labelCategoryIndex = findCategoryIndexFromJobLabel(checkpoint.currentJob);
    const currentCategoryIndex = labelCategoryIndex >= 0 ? labelCategoryIndex : categoryIndex;
    const firstPriceJob = findJobIndex(jobs, currentCategoryIndex, "price");
    const fallbackJob = findJobIndex(jobs, currentCategoryIndex);

    return {
      jobIndex: firstPriceJob >= 0 ? firstPriceJob : Math.max(0, fallbackJob),
      page: 1,
      migrated: true,
      reason: "old v2 checkpoint plan changed, restarting current category buckets",
    };
  }

  if (rawCategoryIndex <= 0) {
    const baseJob = findJobIndex(jobs, categoryIndex, "base");
    const firstPriceJob = findJobIndex(jobs, categoryIndex, "price");

    return {
      jobIndex: baseJob >= 0 ? baseJob : Math.max(0, firstPriceJob),
      page: baseJob >= 0 ? page : 1,
      migrated: true,
      reason: "legacy checkpoint inside first category",
    };
  }

  const previousCategoryIndex = Math.max(0, categoryIndex - 1);
  const firstBucketJob = findJobIndex(jobs, previousCategoryIndex, "price");
  const fallbackBaseJob = findJobIndex(jobs, categoryIndex, "base");

  return {
    jobIndex: firstBucketJob >= 0 ? firstBucketJob : Math.max(0, fallbackBaseJob),
    page: 1,
    migrated: true,
    reason: "legacy checkpoint had already switched category, resuming previous category buckets",
  };
}

function loadCheckpoint(jobs) {
  if (!fs.existsSync(checkpointPath)) {
    return { jobIndex: 0, page: 1 };
  }

  try {
    const checkpoint = JSON.parse(fs.readFileSync(checkpointPath, "utf8"));
    state.scanned = Number(checkpoint.scanned || 0);
    state.newItems = Number(checkpoint.newItems || 0);
    state.duplicates = Number(checkpoint.duplicates || 0);

    if (checkpoint.version === CONFIG.checkpointVersion && Number.isFinite(Number(checkpoint.jobIndex))) {
      return {
        jobIndex: Math.max(0, Math.min(Number(checkpoint.jobIndex || 0), jobs.length)),
        page: Math.max(1, Number(checkpoint.nextPage || 1)),
      };
    }

    if (checkpoint.jobKey) {
      const jobIndex = jobs.findIndex((job) => job.key === checkpoint.jobKey);
      if (jobIndex >= 0) {
        return {
          jobIndex,
          page: Math.max(1, Number(checkpoint.nextPage || 1)),
        };
      }
    }

    if (checkpoint.currentJob) {
      const jobIndex = jobs.findIndex((job) => job.label === checkpoint.currentJob);
      if (jobIndex >= 0) {
        return {
          jobIndex,
          page: Math.max(1, Number(checkpoint.nextPage || 1)),
        };
      }
    }

    const migrated = migrateLegacyCheckpoint(checkpoint, jobs);
    console.warn(
      `Legacy checkpoint migrated: job "${jobs[migrated.jobIndex]?.label || "done"}", page ${migrated.page}. ` +
        `Reason: ${migrated.reason}.`
    );
    return migrated;
  } catch (error) {
    console.warn("Не смог прочитать checkpoint, стартую с начала:", error.message);
    return { jobIndex: 0, page: 1 };
  }
}

function saveCheckpoint(jobs, jobIndex, nextPage) {
  const job = jobs[jobIndex] || null;
  const checkpoint = {
    version: CONFIG.checkpointVersion,
    jobIndex,
    nextPage,
    currentJob: job?.label || "done",
    jobKey: job?.key || "done",
    categoryIndex: job?.categoryIndex ?? CATEGORIES.length,
    scanned: state.scanned,
    newItems: state.newItems,
    duplicates: state.duplicates,
    requests: state.requests,
    errors: state.errors,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(checkpointPath, JSON.stringify(checkpoint, null, 2));
}

function getItemId(item) {
  return item?.item_id ?? item?.id ?? item?.account_id ?? item?.market_item_id ?? null;
}

function extractItems(payload) {
  if (Array.isArray(payload?.items)) return payload.items;
  if (Array.isArray(payload?.data?.items)) return payload.data.items;
  if (Array.isArray(payload?.accounts)) return payload.accounts;
  if (Array.isArray(payload?.data)) return payload.data;
  if (payload?.item) return [payload.item];
  return [];
}

function getRateLimitInfo(payload, response) {
  const system = payload?.system_info?.rate_limit || {};
  return {
    limit: Number(response.headers.get("x-ratelimit-limit") || system.limit || 0),
    remaining: Number(response.headers.get("x-ratelimit-remaining") || system.remaining || 0),
    reset: Number(response.headers.get("x-ratelimit-reset") || system.reset || 0),
    bucket: response.headers.get("x-ratelimit-bucket") || system.bucket || "",
  };
}

function buildJobUrl(job, page) {
  const apiPath = job.apiPath || job.category.apiPath || job.category.path;
  const url = new URL(`${CONFIG.apiBase}/${apiPath.replace(/^\/+/, "")}`);
  url.searchParams.set("page", String(page));
  url.searchParams.set("per_page", String(CONFIG.perPage));

  for (const [key, value] of Object.entries(job.params || {})) {
    if (Array.isArray(value)) {
      value.forEach((entry) => {
        if (entry !== undefined && entry !== null && entry !== "") {
          url.searchParams.append(key, String(entry));
        }
      });
    } else if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, String(value));
    }
  }

  return url;
}

async function chooseToken() {
  while (!state.stopped) {
    const now = Date.now();
    const available = API_TOKENS
      .slice()
      .sort((a, b) => a.nextAt - b.nextAt)
      .find((token) => token.nextAt <= now);

    if (available) return available;

    const waitMs = Math.max(250, Math.min(...API_TOKENS.map((token) => token.nextAt - now)));
    await sleep(waitMs);
  }
  return null;
}

async function fetchJson(tokenState, url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), CONFIG.requestTimeoutMs);
  state.currentRequestStartedAt = Date.now();

  try {
    tokenState.requests += 1;
    state.requests += 1;
    tokenState.nextAt = Date.now() + CONFIG.requestSpacingMs;

    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${tokenState.token}`,
        Accept: "application/json",
      },
      signal: controller.signal,
    });

    const text = await response.text();
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { raw: text };
    }

    const rateLimit = getRateLimitInfo(payload, response);
    if (response.status === 429) {
      const resetMs = rateLimit.reset ? Math.max(0, rateLimit.reset * 1000 - Date.now()) : 60_000;
      tokenState.nextAt = Date.now() + Math.max(resetMs, CONFIG.requestSpacingMs);
    }

    return { ok: response.ok, status: response.status, payload, rateLimit };
  } finally {
    state.currentRequestStartedAt = null;
    clearTimeout(timeout);
  }
}

function makeHttpError(result) {
  const errorText =
    result.payload?.errors?.join?.("; ") ||
    result.payload?.error ||
    result.payload?.message ||
    result.payload?.raw ||
    `HTTP ${result.status}`;

  const error = new Error(errorText);
  error.status = result.status;
  error.fatal = result.status === 401 || result.status === 403;
  return error;
}

async function requestWithRetries(job, page) {
  const url = buildJobUrl(job, page);
  let lastError = null;

  for (let attempt = 1; attempt <= CONFIG.maxRetries && !state.stopped; attempt++) {
    const tokenState = await chooseToken();
    if (!tokenState) break;

    try {
      const result = await fetchJson(tokenState, url);
      if (result.ok) return result;

      if (result.status === 404) {
        return {
          ...result,
          ok: true,
          payload: { items: [] },
          empty: true,
          notFound: true,
        };
      }

      const error = makeHttpError(result);
      lastError = error;
      if (error.status === 401 || error.status === 403) {
        throw error;
      }
    } catch (error) {
      lastError = error;
      tokenState.errors += 1;
      state.errors += 1;

      if (error.status === 401 || error.status === 403) {
        throw error;
      }
    }

    await sleep(Math.min(30_000, attempt * 2_000));
  }

  throw lastError || new Error("Запрос не выполнен");
}

function writeItems(job, page, items) {
  let batch = "";
  let scannedInBatch = 0;
  let newInBatch = 0;
  let duplicateInBatch = 0;

  for (const item of items) {
    const itemId = getItemId(item);
    if (!itemId) continue;

    const key = String(itemId);
    state.scanned += 1;
    scannedInBatch += 1;

    if (state.seen.has(key)) {
      state.duplicates += 1;
      duplicateInBatch += 1;
      continue;
    }

    state.seen.add(key);
    state.newItems += 1;
    newInBatch += 1;

    batch +=
      JSON.stringify({
        item_id: itemId,
        category: job.category.name,
        category_path: job.category.path,
        api_path: job.apiPath || job.category.apiPath || job.category.path,
        scan_job: job.label,
        scan_origin: job.origin?.value || null,
        scan_params: job.params,
        item_origin: item.item_origin ?? null,
        item_origin_phrase: item.itemOriginPhrase ?? null,
        resale_item_origin: item.resale_item_origin ?? null,
        page,
        fetched_at: new Date().toISOString(),
        item,
      }) + "\n";
  }

  if (scannedInBatch > 0) {
    state.lastItemAt = Date.now();
  }

  if (batch) fs.appendFileSync(outputPath, batch);

  return {
    scanned: scannedInBatch,
    newItems: newInBatch,
    duplicates: duplicateInBatch,
  };
}

function formatDuration(ms) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  return [hours, minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":");
}

function reportProgress(final = false) {
  const now = Date.now();
  const elapsedMs = now - state.startedAt;
  const elapsedMin = Math.max(0.01, elapsedMs / 60_000);
  const windowMs = Math.max(1_000, now - state.reportWindowStartedAt);
  const sessionScanned = Math.max(0, state.scanned - state.sessionScannedBase);
  const sessionNew = Math.max(0, state.newItems - state.sessionNewBase);
  const sessionDuplicates = Math.max(0, state.duplicates - state.sessionDuplicateBase);
  const speed = Math.round(sessionScanned / elapsedMin);
  const windowScanned = Math.max(0, state.scanned - state.reportWindowScannedBase);
  const windowSpeed = Math.round(windowScanned / (windowMs / 60_000));
  const idleMs = now - state.lastItemAt;
  const requestMs = state.currentRequestStartedAt ? now - state.currentRequestStartedAt : 0;
  const expected = getEnabledCategories().reduce((sum, category) => sum + (category.expected || 0), 0);
  const percent = expected ? ((sessionNew / expected) * 100).toFixed(2) : "0.00";
  const tokenInfo = API_TOKENS.map((token) => `${token.label}:${token.requests}r/${token.errors}e`).join(" ");

  const line = [
    final ? "ФИНАЛ" : "ПРОГРЕСС",
    `просканировано аккаунтов: ${state.scanned} (+${sessionScanned})`,
    `новых за запуск: ${sessionNew}/${expected} (${percent}%, всего: ${state.newItems})`,
    `дубли: ${state.duplicates} (+${sessionDuplicates})`,
    `скорость: ${speed}/мин`,
    `окно: ${windowSpeed}/мин`,
    `без акков: ${formatDuration(idleMs)}`,
    requestMs ? `текущий запрос: ${formatDuration(requestMs)}` : "текущий запрос: нет",
    `работает: ${formatDuration(elapsedMs)}`,
    `категория: ${state.currentCategory}`,
    `job: ${state.currentJobNumber}/${state.totalJobs} ${state.currentJob}`,
    `стр: ${state.currentPage}`,
    `запросов: ${state.requests}`,
    `ошибок: ${state.errors}`,
    tokenInfo,
  ].join(" | ");

  console.log(line);

  if (!final) {
    state.reportWindowStartedAt = now;
    state.reportWindowScannedBase = state.scanned;
  }
}

async function scanJob(jobs, jobIndex, startPage) {
  const job = jobs[jobIndex];
  let emptyPages = 0;
  let lowYieldPages = 0;
  let jobScanned = 0;
  let jobNewItems = 0;
  let page = startPage;

  while (!state.stopped) {
    if (CONFIG.stopJobAfterPages > 0 && page > CONFIG.stopJobAfterPages) break;

    state.currentCategory = job.category.name;
    state.currentJob = job.label;
    state.currentJobNumber = jobIndex + 1;
    state.currentPage = page;

    let result;
    try {
      result = await requestWithRetries(job, page);
    } catch (error) {
      console.error(`Job "${job.label}" остановлен на странице ${page}: ${error.message}`);
      if (error.fatal) {
        state.stopped = true;
      }
      break;
    }

    const items = extractItems(result.payload);

    if (!items.length) {
      emptyPages += 1;
      saveCheckpoint(jobs, jobIndex, page + 1);
      if (emptyPages >= CONFIG.maxEmptyPagesPerJob) break;
      page += 1;
      continue;
    }

    emptyPages = 0;
    const written = writeItems(job, page, items);
    jobScanned += written.scanned;
    jobNewItems += written.newItems;

    const pageNewRatio = written.scanned ? written.newItems / written.scanned : 0;
    const jobNewRatio = jobScanned ? jobNewItems / jobScanned : 0;
    if (written.scanned > 0 && pageNewRatio <= CONFIG.lowYieldMaxNewRatio) {
      lowYieldPages += 1;
    } else {
      lowYieldPages = 0;
    }

    saveCheckpoint(jobs, jobIndex, page + 1);

    if (
      CONFIG.lowYieldSkipPages > 0 &&
      lowYieldPages >= CONFIG.lowYieldSkipPages &&
      jobScanned >= CONFIG.lowYieldMinScanned &&
      jobNewRatio <= CONFIG.lowYieldMaxNewRatio
    ) {
      console.log(
        `Job "${job.label}" пропущен: слишком много дублей (${jobNewItems}/${jobScanned} новых, ${Math.round(
          jobNewRatio * 100
        )}% yield).`
      );
      break;
    }

    page += 1;
  }
}

function printStartupInfo(jobs) {
  const enabledCategories = getEnabledCategories();
  console.log("LZT light index collector");
  console.log(`токенов: ${API_TOKENS.length}`);
  console.log(`категорий: ${enabledCategories.length}/${CATEGORIES.length}`);
  if (CONFIG.onlyCategories.trim()) {
    console.log(`only categories: ${enabledCategories.map((category) => category.path).join(", ")}`);
  }
  console.log(`jobs: ${jobs.length}`);
  console.log(`base jobs: ${CONFIG.includeBaseJobs || !CONFIG.scanPriceBuckets ? "on" : "off"}`);
  console.log(`origin split: ${CONFIG.scanOrigins ? "on" : "off"}`);
  console.log(`default price buckets: ${CONFIG.scanPriceBuckets ? PRICE_BUCKETS.length : 0}`);
  console.log(`telegram price buckets: ${CONFIG.scanPriceBuckets ? TELEGRAM_PRICE_BUCKETS.length : 0}`);
  console.log(`default min price: ${CONFIG.defaultMinPrice} RUB`);
  console.log(
    `low-yield job skip: ${CONFIG.lowYieldSkipPages} pages, max ${Math.round(
      CONFIG.lowYieldMaxNewRatio * 100
    )}% new, min ${CONFIG.lowYieldMinScanned} scanned`
  );
  console.log(`category min price overrides: ${JSON.stringify(CONFIG.categoryMinPrice)}`);
  console.log(`per_page: ${CONFIG.perPage}`);
  console.log(`output: ${outputPath}`);
  console.log(`checkpoint: ${checkpointPath}`);

  if (PROXIES.length) {
    console.log("прокси указаны, но в этой версии не используются транспортом");
  }
}

function installShutdownHandlers() {
  let secondSignal = false;

  const stop = () => {
    if (secondSignal) {
      process.exit(130);
    }

    secondSignal = true;
    console.log("\nОстанавливаю после текущего запроса...");
    state.stopped = true;
  };

  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

async function main() {
  ensureOutputDir();

  if (!API_TOKENS.length) {
    console.error("Нет API-токенов. Вставь их в API_TOKENS или задай LZT_TOKENS=token1,token2");
    process.exitCode = 1;
    return;
  }

  const jobs = createScanPlan();
  state.totalJobs = jobs.length;
  const loadedSeen = await loadSeenItems();
  printStartupInfo(jobs);
  console.log(`уже известных item_id: ${loadedSeen}`);

  const start = loadCheckpoint(jobs);
  if (loadedSeen > state.newItems) {
    state.newItems = loadedSeen;
  }

  state.sessionScannedBase = state.scanned;
  state.sessionNewBase = state.newItems;
  state.sessionDuplicateBase = state.duplicates;
  state.reportWindowStartedAt = Date.now();
  state.reportWindowScannedBase = state.scanned;
  state.lastItemAt = Date.now();

  const timer = setInterval(() => reportProgress(false), CONFIG.reportEveryMs);
  installShutdownHandlers();

  try {
    for (let index = start.jobIndex; index < jobs.length && !state.stopped; index++) {
      const page = index === start.jobIndex ? start.page : 1;
      await scanJob(jobs, index, page);
      saveCheckpoint(jobs, index + 1, 1);
    }
  } finally {
    clearInterval(timer);
    reportProgress(true);
  }
}

main().catch((error) => {
  console.error("Критическая ошибка:", error);
  process.exitCode = 1;
});
