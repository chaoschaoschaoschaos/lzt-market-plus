// Конфигурация LZT Market Plus.
// Секреты не хранятся в исходниках: API-токен задаётся на странице настроек
// и сохраняется только в chrome.storage.local текущего профиля браузера.

export const CONFIG = {
  // Оставлено для обратной совместимости со старыми сборками.
  // Публичные сборки должны всегда оставлять это поле пустым.
  API_TOKEN: "",

  API_BASE: "https://prod-api.lzt.market",
  ENABLE_LOCAL_API_FALLBACK: false,
  LOCAL_API_BASE: "http://127.0.0.1:8787",
  LOCAL_API_TIMEOUT_MS: 2500,
  PRICE_STATS_SNAPSHOT_URL: "",
  PRICE_STATS_REFRESH_MS: 6 * 60 * 60 * 1000,

  // Optional live Steam Store enrichment. The extension samples appids from
  // steam_full_games, caches Store responses and never blocks evaluation if Steam
  // is unavailable. Temporary sale prices are kept separate from regular prices.
  ENABLE_STEAM_STORE_PRICES: true,
  STEAM_STORE_MAX_GAMES: 24,
  STEAM_STORE_BATCH_SIZE: 10,
  STEAM_STORE_TIMEOUT_MS: 6000,
  STEAM_STORE_CACHE_TTL_MS: 24 * 60 * 60 * 1000,

  // Rate limits по документации (lzt-market.readme.io/reference/information):
  //   базовый GET      — 300 req/60s
  //   non-GET          — 30 req/60s
  //   search-бакет     — 120 req/60s (GET /{item_id}, /user/items, поиск по категориям)
  //   /steam-value     — 20 req/60s (3 сек между запросами)
  //   /email-code      — 300 req/60s
  //   /batch           — 20 req/60s
  // Интервалы (мс) взяты с небольшим запасом от лимита.
  RATE_BUCKETS: {
    get: 250, // базовые GET: 300/мин => 200мс, держим 250мс
    write: 2200, // non-GET: 30/мин => 2000мс, держим 2200мс
    search: 600, // 120/мин => 500мс, держим 600мс
    "steam-value": 3200, // 20/мин, минимум 3с между запросами
    "email-code": 250, // 300/мин
    batch: 3200, // 20/мин
  },

  // TTL кэша (мс)
  CACHE_TTL: {
    price: 10 * 60 * 1000, // цены и AI-оценка — 10 минут
    profile: 30 * 60 * 1000, // данные продавца — 30 минут
    orders: 5 * 60 * 1000, // покупки — 5 минут
    default: 5 * 60 * 1000,
  },

  // Snipe Assistant: интервал проверки фильтров по умолчанию (мин)
  SNIPE_DEFAULT_INTERVAL_MIN: 5,

  // Максимум авто-повторов при ответе retry_request / 429
  MAX_RETRIES: 5,
};
