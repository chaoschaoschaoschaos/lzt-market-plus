// Все используемые эндпоинты lzt.market в одном месте.
// Если API изменится — правки только здесь.
// bucket — независимый rate-limit-счётчик из документации (см. config.js).

import { apiRequest, localApiRequest } from "./client.js";
import { evaluateFromSnapshot } from "../pricing/snapshot-evaluator.js";
import { CONFIG } from "../config.js";
import { enrichSteamStorePricing } from "../pricing/steam-store-client.js";

function localApiDisabled() {
  return Promise.resolve({
    ok: false,
    status: 0,
    data: { ok: false, errors: ["local_api_disabled"] },
  });
}

export const api = {
  // --- Общее ---
  // GET /me — базовый GET (300/мин)
  me: () => apiRequest("GET", "/me", null, { noCache: true, bucket: "get" }),

  // --- Price Intelligence ---
  // GET /{item_id} — входит в search-бакет (120/мин)
  item: (itemId) =>
    apiRequest("GET", `/${itemId}`, null, { cacheType: "price", bucket: "search" }),
  aiPrice: (itemId) =>
    apiRequest("GET", `/${itemId}/ai-price`, null, { cacheType: "price", bucket: "get" }),
  priceEvaluation: (itemId) =>
    CONFIG.ENABLE_LOCAL_API_FALLBACK
      ? localApiRequest("GET", `/v1/items/${itemId}/price`, null, { cacheType: "price" })
      : localApiDisabled(),
  priceEvaluationSnapshot: async (item) =>
    evaluateFromSnapshot(await enrichSteamStorePricing(item)),
  priceEvaluationLive: async (item) =>
    CONFIG.ENABLE_LOCAL_API_FALLBACK
      ? localApiRequest("POST", "/v1/evaluate", { item: await enrichSteamStorePricing(item) }, { noCache: true })
      : localApiDisabled(),
  autoBuyPrice: (itemId) =>
    apiRequest("GET", `/${itemId}/auto-buy-price`, null, {
      cacheType: "price",
      bucket: "get",
    }),
  // Документация: GET /steam-value с обязательным query-параметром `link`
  // (ссылка на лот или Steam-профиль). Свой лимит: 20/мин, 3с между запросами.
  steamValue: (itemId) =>
    apiRequest(
      "GET",
      "/steam-value",
      { link: `https://lzt.market/${itemId}/` },
      { cacheType: "price", bucket: "steam-value" }
    ),

  // --- Snipe Assistant ---
  // Поиск по категории — search-бакет (120/мин)
  search: (category, params) =>
    apiRequest("GET", `/${category}`, params, { noCache: true, bucket: "search" }),
  addToCart: (itemId) =>
    apiRequest("POST", `/cart`, { item_id: itemId }, { bucket: "write" }),

  // --- Seller Dashboard ---
  // GET /user/items — search-бакет (120/мин)
  myItems: (params) =>
    apiRequest("GET", "/user/items", params, { noCache: true, bucket: "search" }),
  bump: (itemId) => apiRequest("POST", `/${itemId}/bump`, null, { bucket: "write" }),
  stick: (itemId) => apiRequest("POST", `/${itemId}/stick`, null, { bucket: "write" }),
  unstick: (itemId) =>
    apiRequest("DELETE", `/${itemId}/stick`, null, { bucket: "write" }),

  // --- Trust Lens ---
  // Документация: GET /user/items с query-параметром user_id (search-бакет)
  userItems: (userId, params) =>
    apiRequest(
      "GET",
      "/user/items",
      { user_id: userId, ...(params || {}) },
      { cacheType: "profile", bucket: "search" }
    ),

  // --- Purchases ---
  orders: (params) =>
    apiRequest("GET", "/user/orders", params, { cacheType: "orders", bucket: "search" }),
  // Пути сверены с документацией lzt-market.readme.io:
  // /email-code — свой лимит 300/мин
  emailCode: (itemId) =>
    apiRequest("GET", `/${itemId}/email-code`, null, {
      noCache: true,
      bucket: "email-code",
    }),
  telegramCode: (itemId) =>
    apiRequest("GET", `/${itemId}/telegram-login-code`, null, {
      noCache: true,
      bucket: "get",
    }),
  mafileCode: (itemId) =>
    apiRequest("GET", `/${itemId}/guard-code`, null, { noCache: true, bucket: "get" }),
  checkGuarantee: (itemId) =>
    apiRequest("POST", `/${itemId}/check-guarantee`, null, {
      noCache: true,
      bucket: "write",
    }),
};

/** Роутер сообщений: имя метода -> вызов */
export function handleApiMessage(msg) {
  const fn = api[msg.method];
  if (!fn) {
    return Promise.resolve({ ok: false, data: { errors: [`Неизвестный метод: ${msg.method}`] } });
  }
  return fn(...(msg.args || []));
}
