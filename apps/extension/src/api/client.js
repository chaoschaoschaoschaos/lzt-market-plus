// API-клиент lzt.market: очереди по rate-limit-бакетам, кэш, авто-retry.
// Работает ТОЛЬКО в service worker. Content scripts и popup общаются
// с ним через chrome.runtime.sendMessage({ type: "api", ... }).
//
// По документации у API несколько НЕЗАВИСИМЫХ счётчиков (см. config.js),
// поэтому вместо одной глобальной очереди — очередь на каждый бакет.

import { CONFIG } from "../config.js";

// bucket -> { queue: Promise, lastAt: number }
const buckets = new Map();

function getBucket(name) {
  if (!buckets.has(name)) {
    buckets.set(name, { queue: Promise.resolve(), lastAt: 0 });
  }
  return buckets.get(name);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function cacheKey(path, params) {
  return `cache:${path}?${JSON.stringify(params || {})}`;
}

async function getApiToken() {
  const { apiToken } = await chrome.storage.local.get("apiToken");
  return String(apiToken || CONFIG.API_TOKEN || "").trim();
}

async function getCached(key, ttl) {
  const obj = await chrome.storage.local.get(key);
  const entry = obj[key];
  if (entry && Date.now() - entry.at < ttl) return entry.data;
  return null;
}

async function setCached(key, data) {
  await chrome.storage.local.set({ [key]: { at: Date.now(), data } });
}

// Периодическая чистка протухшего кэша, чтобы storage.local не рос бесконечно.
const MAX_CACHE_AGE_MS = 24 * 60 * 60 * 1000;
export async function pruneCache() {
  const all = await chrome.storage.local.get(null);
  const stale = Object.keys(all).filter((key) => {
    const cachedAt = Number(all[key]?.at || 0);
    if (key.startsWith("cache:")) return Date.now() - cachedAt > MAX_CACHE_AGE_MS;
    if (key.startsWith("steam-store-price:")) {
      return Date.now() - cachedAt > Math.max(MAX_CACHE_AGE_MS, CONFIG.STEAM_STORE_CACHE_TTL_MS || 0);
    }
    return false;
  });
  if (stale.length) await chrome.storage.local.remove(stale);
}

async function rawRequest(method, path, params) {
  const url = new URL(CONFIG.API_BASE + path);
  const token = await getApiToken();
  if (!token) {
    return {
      status: 0,
      data: { errors: ["API-токен не задан"] },
      retryAfter: 0,
    };
  }

  const options = {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
    },
  };
  if (method === "GET" && params) {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
  } else if (params) {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(params);
  }

  try {
    const res = await fetch(url.toString(), options);
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
    const retryAfter = Number(res.headers.get("Retry-After")) || 0;
    return { status: res.status, data, retryAfter };
  } catch (error) {
    return {
      status: 0,
      data: { errors: [`Ошибка сети: ${String(error?.message || error)}`] },
      retryAfter: 0,
    };
  }
}

async function rawLocalRequest(method, path, params) {
  const url = new URL(CONFIG.LOCAL_API_BASE + path);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONFIG.LOCAL_API_TIMEOUT_MS || 2500);
  const options = {
    method,
    headers: { Accept: "application/json" },
    signal: controller.signal,
  };

  if (method === "GET" && params) {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
  } else if (params) {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(params);
  }

  try {
    const res = await fetch(url.toString(), options);
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
    return { status: res.status, data };
  } catch (error) {
    return {
      status: 0,
      data: {
        ok: false,
        errors: [String(error?.message || error)],
        url: url.toString(),
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Основной метод: ставит запрос в очередь своего бакета, соблюдает интервал,
 * кэширует GET-ответы, повторяет при retry_request и 429.
 * opts.bucket: "get" | "write" | "search" | "steam-value" | "email-code" | "batch"
 */
export async function apiRequest(method, path, params, opts = {}) {
  const isGet = method === "GET";
  const ttl = CONFIG.CACHE_TTL[opts.cacheType] ?? CONFIG.CACHE_TTL.default;

  if (isGet && !opts.noCache) {
    const cached = await getCached(cacheKey(path, params), ttl);
    if (cached) return { ok: true, data: cached, cached: true };
  }

  const bucketName = opts.bucket || (isGet ? "get" : "write");
  const interval = CONFIG.RATE_BUCKETS[bucketName] ?? CONFIG.RATE_BUCKETS.get;
  const bucket = getBucket(bucketName);

  const run = async () => {
    for (let attempt = 0; attempt <= CONFIG.MAX_RETRIES; attempt++) {
      const wait = bucket.lastAt + interval - Date.now();
      if (wait > 0) await sleep(wait);
      bucket.lastAt = Date.now();

      const { status, data, retryAfter } = await rawRequest(method, path, params);

      // Сервер просит повторить запрос (retry_request) или отдал 429
      const errors = data?.errors || [];
      const needsRetry =
        status === 429 ||
        errors.some((e) => String(e).toLowerCase().includes("retry"));
      if (needsRetry && attempt < CONFIG.MAX_RETRIES) {
        // При 429 уважаем Retry-After сервера, иначе экспоненциальный backoff
        const backoff = Math.max(retryAfter * 1000, interval * (attempt + 1));
        await sleep(backoff);
        continue;
      }

      if (status >= 200 && status < 300) {
        // Не кэшируем ответы с ошибками в теле (API может отдавать 200 + errors)
        if (isGet && !opts.noCache && !errors.length) {
          await setCached(cacheKey(path, params), data);
        }
        return { ok: !errors.length, status, data };
      }
      return { ok: false, status, data };
    }
    return { ok: false, status: 0, data: { errors: ["Превышено число повторов"] } };
  };

  // Последовательная очередь внутри бакета
  const result = bucket.queue.then(run, run);
  bucket.queue = result.catch(() => {});
  return result;
}

export async function localApiRequest(method, path, params, opts = {}) {
  const isGet = method === "GET";
  const ttl = CONFIG.CACHE_TTL[opts.cacheType] ?? CONFIG.CACHE_TTL.default;

  if (isGet && !opts.noCache) {
    const cached = await getCached(cacheKey(`local:${path}`, params), ttl);
    if (cached) return { ok: true, data: cached, cached: true };
  }

  const { status, data } = await rawLocalRequest(method, path, params);
  const ok = status >= 200 && status < 300 && data?.ok !== false;
  if (ok && isGet && !opts.noCache) {
    await setCached(cacheKey(`local:${path}`, params), data);
  }

  return { ok, status, data };
}

/** Batch: до 10 запросов за один вызов API (документация: максимум 10 jobs) */
export async function apiBatch(jobs) {
  // jobs: [{ id, uri, method, params }]
  if (Array.isArray(jobs) && jobs.length > 10) {
    return {
      ok: false,
      status: 0,
      data: { errors: ["Batch поддерживает максимум 10 запросов"] },
    };
  }
  return apiRequest("POST", "/batch", jobs, { noCache: true, bucket: "batch" });
}
