#!/usr/bin/env node

/*
  LZT Market Plus deep index collector.

  Reads candidate item_id values from data/light-index.ndjson, fetches detailed
  account payloads through POST /bulk/items, and writes data/deep-index.ndjson.
*/

const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");

const CONFIG = {
  apiBase: "https://prod-api.lzt.market",
  lightFile: path.resolve(__dirname, "../../../data/light-index.ndjson"),
  outputFile: path.resolve(__dirname, "../../../data/deep-index.ndjson"),
  checkpointFile: path.resolve(__dirname, "../../../data/deep-index-checkpoint.json"),
  lastErrorFile: path.resolve(__dirname, "../../../data/deep-index-last-error.json"),
  lastResponseFile: path.resolve(__dirname, "../../../data/deep-index-last-response.json"),
  category: (process.env.LZT_DEEP_CATEGORY || "steam").trim().toLowerCase(),
  minPrice: Number(process.env.LZT_DEEP_MIN_PRICE || 500),
  maxPrice: Number(process.env.LZT_DEEP_MAX_PRICE || 0),
  batchSize: Math.min(250, Math.max(1, Number(process.env.LZT_DEEP_BATCH_SIZE || 250))),
  limit: Math.max(0, Number(process.env.LZT_DEEP_LIMIT || 0)),
  requestTimeoutMs: Number(process.env.LZT_DEEP_TIMEOUT_MS || 45_000),
  requestSpacingMs: Number(process.env.LZT_DEEP_REQUEST_SPACING_MS || 3_250),
  reportEveryMs: Number(process.env.LZT_DEEP_REPORT_MS || 15_000),
  parseSameItemIds: (process.env.LZT_DEEP_PARSE_SAME_ITEM_IDS || "false").toLowerCase() === "true",
  bodyMode: (process.env.LZT_DEEP_BODY_MODE || "json").trim().toLowerCase(),
  checkpointVersion: 1,
};

const API_TOKENS = [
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

function validateApiTokens() {
  const invalid = API_TOKENS.filter((entry) => {
    const lower = entry.token.toLowerCase();
    return /[^\x21-\x7e]/.test(entry.token) || /^token\d+$/.test(lower) || lower.includes("your_");
  });

  if (!invalid.length) return true;

  console.error(
    [
      "Некорректный LZT_TOKENS.",
      "В токене должны быть только реальные ASCII-символы токена, без кириллицы, пробелов и плейсхолдеров.",
      `Проблемные значения: ${invalid.map((entry) => entry.label).join(", ")}`,
    ].join("\n")
  );
  return false;
}

const state = {
  candidateCursor: 0,
  processed: 0,
  written: 0,
  duplicates: 0,
  missing: 0,
  requests: 0,
  errors: 0,
  currentBatchFirstId: "-",
  currentBatchSize: 0,
  currentRequestStartedAt: null,
  startedAt: Date.now(),
  reportWindowStartedAt: Date.now(),
  reportWindowProcessedBase: 0,
  seenDeep: new Set(),
  stopped: false,
  jsonBodyFailed: false,
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function ensureOutputDir() {
  fs.mkdirSync(path.dirname(CONFIG.outputFile), { recursive: true });
}

function formatDuration(ms) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  return [hours, minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":");
}

function getItem(row) {
  return row.item || row.details || row.raw || row;
}

function getItemId(row) {
  const item = getItem(row);
  return row.item_id ?? row.itemId ?? item.item_id ?? item.itemId ?? item.id ?? null;
}

function getPrice(row) {
  const item = getItem(row);
  const price = Number(row.rub_price ?? row.price ?? item.rub_price ?? item.priceWithSellerFee ?? item.price_with_seller_fee ?? item.price);
  return Number.isFinite(price) ? price : 0;
}

function getCategory(row) {
  const item = getItem(row);
  return String(row.category_path || row.category || item.category || "").toLowerCase();
}

function matchesCandidate(row) {
  const itemId = getItemId(row);
  if (!itemId) return false;

  const category = getCategory(row);
  if (CONFIG.category && category !== CONFIG.category && !category.includes(CONFIG.category)) return false;

  const price = getPrice(row);
  if (CONFIG.minPrice > 0 && price < CONFIG.minPrice) return false;
  if (CONFIG.maxPrice > 0 && price > CONFIG.maxPrice) return false;

  return true;
}

async function readNdjson(filePath, onRow) {
  const reader = readline.createInterface({
    input: fs.createReadStream(filePath, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });

  for await (const line of reader) {
    if (!line.trim()) continue;

    let row;
    try {
      row = JSON.parse(line);
    } catch {
      // Ignore a partial/corrupted last line from an interrupted writer.
      continue;
    }

    const shouldContinue = await onRow(row);
    if (shouldContinue === false) {
      reader.close();
      break;
    }
  }
}

async function loadSeenDeepItems() {
  if (!fs.existsSync(CONFIG.outputFile)) return 0;

  let loaded = 0;
  await readNdjson(CONFIG.outputFile, (row) => {
    const itemId = getItemId(row);
    if (!itemId) return true;

    const key = String(itemId);
    if (!state.seenDeep.has(key)) {
      state.seenDeep.add(key);
      loaded += 1;
    }

    return true;
  });

  return loaded;
}

function loadCheckpoint() {
  if (!fs.existsSync(CONFIG.checkpointFile)) return;

  try {
    const checkpoint = JSON.parse(fs.readFileSync(CONFIG.checkpointFile, "utf8"));
    if (checkpoint.version !== CONFIG.checkpointVersion) return;

    state.candidateCursor = Number(checkpoint.candidateCursor || 0);
    state.processed = Number(checkpoint.processed || 0);
    state.written = Number(checkpoint.written || 0);
    state.duplicates = Number(checkpoint.duplicates || 0);
    state.missing = Number(checkpoint.missing || 0);
    state.requests = Number(checkpoint.requests || 0);
    state.errors = Number(checkpoint.errors || 0);
  } catch (error) {
    console.warn(`Не смог прочитать checkpoint, стартую с начала: ${error.message}`);
  }
}

function saveCheckpoint() {
  const checkpoint = {
    version: CONFIG.checkpointVersion,
    category: CONFIG.category,
    minPrice: CONFIG.minPrice,
    maxPrice: CONFIG.maxPrice,
    candidateCursor: state.candidateCursor,
    processed: state.processed,
    written: state.written,
    duplicates: state.duplicates,
    missing: state.missing,
    requests: state.requests,
    errors: state.errors,
    updatedAt: new Date().toISOString(),
  };

  fs.writeFileSync(CONFIG.checkpointFile, JSON.stringify(checkpoint, null, 2));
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

function getRateLimitInfo(payload, response) {
  const system = payload?.system_info?.rate_limit || {};
  return {
    reset: Number(response.headers.get("x-ratelimit-reset") || system.reset || 0),
  };
}

function buildBulkRequest(ids, mode) {
  const url = `${CONFIG.apiBase}/bulk/items`;

  if (mode === "json-object") {
    return {
      url,
      init: {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          item_id: ids.map((id) => ({ item_id: Number(id) })),
          parse_same_item_ids: CONFIG.parseSameItemIds,
        }),
      },
    };
  }

  if (mode === "form") {
    const body = new URLSearchParams();
    for (const id of ids) {
      body.append("item_id[]", String(id));
    }
    body.set("parse_same_item_ids", String(CONFIG.parseSameItemIds));

    return {
      url,
      init: {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body,
      },
    };
  }

  return {
    url,
    init: {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        item_id: ids.map((id) => Number(id)),
        parse_same_item_ids: CONFIG.parseSameItemIds,
      }),
    },
  };
}

async function fetchBulk(tokenState, ids, mode) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), CONFIG.requestTimeoutMs);
  const request = buildBulkRequest(ids, mode);
  state.currentRequestStartedAt = Date.now();

  try {
    tokenState.requests += 1;
    state.requests += 1;
    tokenState.nextAt = Date.now() + CONFIG.requestSpacingMs;

    const response = await fetch(request.url, {
      ...request.init,
      headers: {
        ...request.init.headers,
        Authorization: `Bearer ${tokenState.token}`,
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

    if (response.status === 429) {
      const rateLimit = getRateLimitInfo(payload, response);
      const resetMs = rateLimit.reset ? Math.max(0, rateLimit.reset * 1000 - Date.now()) : 60_000;
      tokenState.nextAt = Date.now() + Math.max(resetMs, CONFIG.requestSpacingMs);
    }

    return { ok: response.ok, status: response.status, payload, mode };
  } finally {
    state.currentRequestStartedAt = null;
    clearTimeout(timeout);
  }
}

function makeHttpError(result) {
  const message =
    result.payload?.errors?.join?.("; ") ||
    result.payload?.error ||
    result.payload?.message ||
    result.payload?.raw ||
    `HTTP ${result.status}`;

  const error = new Error(`HTTP ${result.status} (${result.mode || "unknown"}): ${message}`);
  error.status = result.status;
  error.mode = result.mode;
  error.payload = result.payload;
  error.fatal = result.status === 401 || result.status === 403;
  return error;
}

function writeLastError(error, ids) {
  const body = {
    at: new Date().toISOString(),
    message: error.message,
    status: error.status || null,
    mode: error.mode || null,
    ids: ids.slice(0, 10),
    payload: error.payload || null,
  };

  fs.writeFileSync(CONFIG.lastErrorFile, JSON.stringify(body, null, 2));
}

function writeLastResponse(payload, ids, meta = {}) {
  const body = {
    at: new Date().toISOString(),
    ids: ids.slice(0, 10),
    ...meta,
    payload,
  };

  fs.writeFileSync(CONFIG.lastResponseFile, JSON.stringify(body, null, 2));
}

async function requestBulkWithRetries(ids) {
  let lastError = null;
  let lastOkResult = null;

  for (let attempt = 1; attempt <= 3 && !state.stopped; attempt++) {
    const tokenState = await chooseToken();
    if (!tokenState) break;

    const modes =
      CONFIG.bodyMode === "form" || state.jsonBodyFailed
        ? ["form"]
        : CONFIG.bodyMode === "json"
          ? ["json", "json-object", "form"]
          : [CONFIG.bodyMode];

    for (const mode of modes) {
      try {
        const result = await fetchBulk(tokenState, ids, mode);
        if (result.ok) {
          const items = extractItems(result.payload);
          const itemErrors = extractItemErrors(result.payload);
          writeLastResponse(result.payload, ids, {
            mode,
            status: result.status,
            extractedItems: items.length,
            itemErrors: itemErrors.length,
          });

          if (items.length) {
            return { payload: result.payload, items, itemErrors, mode };
          }

          lastOkResult = { payload: result.payload, items, itemErrors, mode };
          if (modes.length > 1 && mode !== modes[modes.length - 1]) {
            continue;
          }

          return lastOkResult;
        }

        if (result.status === 400 && (mode === "json" || mode === "json-object") && modes.includes("form")) {
          state.jsonBodyFailed = true;
          lastError = makeHttpError(result);
          continue;
        }

        throw makeHttpError(result);
      } catch (error) {
        lastError = error;
        tokenState.errors += 1;
        state.errors += 1;
        writeLastError(error, ids);

        if (error.status === 401 || error.status === 403) {
          throw error;
        }
      }
    }

    await sleep(Math.min(30_000, attempt * 2_000));
  }

  throw lastError || new Error("Bulk request failed");
}

function looksLikeItem(value) {
  return value && typeof value === "object" && (value.item_id || value.itemId || value.id || value.title || value.price);
}

function extractItems(payload) {
  const candidates = [
    payload?.items,
    payload?.data?.items,
    payload?.accounts,
    payload?.data?.accounts,
    payload?.data,
    payload,
  ];

  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate.filter(looksLikeItem);
    if (candidate && typeof candidate === "object") {
      const values = Object.values(candidate).filter(looksLikeItem);
      if (values.length) return values;
    }
  }

  if (payload?.item && looksLikeItem(payload.item)) return [payload.item];
  return [];
}

function extractItemErrors(payload) {
  const errors = [];
  const containers = [payload?.items, payload?.data?.items, payload?.accounts, payload?.data?.accounts];

  for (const container of containers) {
    if (!container || typeof container !== "object" || Array.isArray(container)) continue;

    for (const [itemId, value] of Object.entries(container)) {
      if (typeof value === "string") {
        errors.push({ itemId, message: value });
      } else if (value && typeof value === "object" && !looksLikeItem(value)) {
        const message = value.error || value.message || value.phrase || JSON.stringify(value);
        errors.push({ itemId, message: String(message) });
      }
    }
  }

  return errors;
}

function writeDeepItems(batchIds, items) {
  let lines = "";
  let written = 0;
  const returnedIds = new Set();

  for (const item of items) {
    const itemId = getItemId(item);
    if (!itemId) continue;

    const key = String(itemId);
    returnedIds.add(key);

    if (state.seenDeep.has(key)) {
      state.duplicates += 1;
      continue;
    }

    state.seenDeep.add(key);
    written += 1;
    lines +=
      JSON.stringify({
        item_id: itemId,
        source: "bulk-items",
        category: CONFIG.category,
        fetched_at: new Date().toISOString(),
        item,
      }) + "\n";
  }

  if (lines) {
    fs.appendFileSync(CONFIG.outputFile, lines);
  }

  const missing = batchIds.filter((id) => !returnedIds.has(String(id))).length;
  state.written += written;
  state.missing += missing;
  return { written, missing };
}

async function processBatch(batch) {
  if (!batch.length) return;

  state.currentBatchFirstId = String(batch[0]);
  state.currentBatchSize = batch.length;

  const result = await requestBulkWithRetries(batch);
  const items = result.items;

  if (!items.length) {
    state.stopped = true;
    if (result.itemErrors?.length) {
      throw new Error(
        `Bulk endpoint returned ${result.itemErrors.length}/${batch.length} per-item errors instead of accounts. ` +
          `Most likely this token has no rights to view these public market item details. ` +
          `Raw response saved to ${CONFIG.lastResponseFile}`
      );
    }

    throw new Error(
      `Bulk endpoint returned 0 items for ${batch.length} ids. Raw response saved to ${CONFIG.lastResponseFile}`
    );
  }

  const writeResult = writeDeepItems(batch, items);

  state.processed += batch.length;
  state.candidateCursor += batch.length;
  saveCheckpoint();

  if (!items.length || writeResult.missing > 0) {
    console.warn(`Bulk batch ${batch[0]}..: returned ${items.length}/${batch.length}, missing ${writeResult.missing}`);
  }
}

function reportProgress(final = false) {
  const now = Date.now();
  const elapsedMs = now - state.startedAt;
  const elapsedMin = Math.max(0.01, elapsedMs / 60_000);
  const windowMs = Math.max(1_000, now - state.reportWindowStartedAt);
  const windowProcessed = state.processed - state.reportWindowProcessedBase;
  const speed = Math.round(state.processed / elapsedMin);
  const windowSpeed = Math.round(windowProcessed / (windowMs / 60_000));
  const requestMs = state.currentRequestStartedAt ? now - state.currentRequestStartedAt : 0;
  const tokenInfo = API_TOKENS.map((token) => `${token.label}:${token.requests}r/${token.errors}e`).join(" ");

  console.log(
    [
      final ? "ФИНАЛ DEEP" : "DEEP",
      `обработано кандидатов: ${state.processed}`,
      `записано deep: ${state.written}`,
      `дубли deep: ${state.duplicates}`,
      `missing: ${state.missing}`,
      `cursor: ${state.candidateCursor}`,
      `скорость: ${speed}/мин`,
      `окно: ${windowSpeed}/мин`,
      `работает: ${formatDuration(elapsedMs)}`,
      requestMs ? `текущий запрос: ${formatDuration(requestMs)}` : "текущий запрос: нет",
      `batch: ${state.currentBatchFirstId} x${state.currentBatchSize}`,
      `запросов: ${state.requests}`,
      `ошибок: ${state.errors}`,
      tokenInfo,
    ].join(" | ")
  );

  if (!final) {
    state.reportWindowStartedAt = now;
    state.reportWindowProcessedBase = state.processed;
  }
}

function installShutdownHandlers() {
  let secondSignal = false;

  const stop = () => {
    if (secondSignal) {
      process.exit(130);
    }

    secondSignal = true;
    console.log("\nОстанавливаю после текущего bulk-запроса...");
    state.stopped = true;
  };

  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

async function collectAndProcessCandidates() {
  let matchedCandidates = 0;
  const batch = [];

  await readNdjson(CONFIG.lightFile, async (row) => {
    if (state.stopped) return false;
    if (!matchesCandidate(row)) return true;

    matchedCandidates += 1;
    if (matchedCandidates <= state.candidateCursor) return true;
    if (CONFIG.limit > 0 && state.processed >= CONFIG.limit) return false;

    const itemId = String(getItemId(row));
    if (state.seenDeep.has(itemId)) {
      state.duplicates += 1;
      state.candidateCursor += 1;
      saveCheckpoint();
      return true;
    }

    batch.push(itemId);
    if (batch.length >= CONFIG.batchSize) {
      await processBatch(batch.splice(0, batch.length));
    }

    return true;
  });

  if (!state.stopped && batch.length && (CONFIG.limit <= 0 || state.processed < CONFIG.limit)) {
    await processBatch(batch);
  }
}

function printStartupInfo(loadedDeep) {
  console.log("LZT deep index collector");
  console.log(`tokens: ${API_TOKENS.length}`);
  console.log(`light: ${CONFIG.lightFile}`);
  console.log(`output: ${CONFIG.outputFile}`);
  console.log(`checkpoint: ${CONFIG.checkpointFile}`);
  console.log(`last error: ${CONFIG.lastErrorFile}`);
  console.log(`last response: ${CONFIG.lastResponseFile}`);
  console.log(`category: ${CONFIG.category}`);
  console.log(`min price: ${CONFIG.minPrice}`);
  console.log(`max price: ${CONFIG.maxPrice || "off"}`);
  console.log(`batch size: ${CONFIG.batchSize}`);
  console.log(`body mode: ${CONFIG.bodyMode}`);
  console.log(`limit: ${CONFIG.limit || "off"}`);
  console.log(`already known deep item_id: ${loadedDeep}`);
}

async function main() {
  ensureOutputDir();

  if (!API_TOKENS.length) {
    console.error("Нет API-токенов. Задай LZT_TOKENS=token1,token2");
    process.exitCode = 1;
    return;
  }

  if (!validateApiTokens()) {
    process.exitCode = 1;
    return;
  }

  if (!fs.existsSync(CONFIG.lightFile)) {
    console.error(`Light index not found: ${CONFIG.lightFile}`);
    process.exitCode = 1;
    return;
  }

  const loadedDeep = await loadSeenDeepItems();
  loadCheckpoint();
  printStartupInfo(loadedDeep);

  const timer = setInterval(() => reportProgress(false), CONFIG.reportEveryMs);
  installShutdownHandlers();

  try {
    await collectAndProcessCandidates();
  } finally {
    clearInterval(timer);
    saveCheckpoint();
    reportProgress(true);
  }
}

main().catch((error) => {
  console.error("Критическая ошибка deep-index:", error);
  process.exitCode = 1;
});
