#!/usr/bin/env node

const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const { Client } = require("pg");
const { evaluateSteamLibrary } = require("./steam-library");

const ROOT_DIR = path.resolve(__dirname, "../../..");

const CONFIG = {
  databaseUrl: process.env.DATABASE_URL || "postgres://lzt:lzt@127.0.0.1:5432/lzt_market_plus",
  inputFile: path.resolve(process.env.LZT_LIGHT_INDEX_FILE || path.join(ROOT_DIR, "data/light-index.ndjson")),
  category: (process.env.LZT_IMPORT_CATEGORY || "").trim().toLowerCase(),
  batchSize: Math.max(50, Number(process.env.LZT_IMPORT_BATCH_SIZE || 500)),
  limit: Math.max(0, Number(process.env.LZT_IMPORT_LIMIT || 0)),
  reportEveryMs: Math.max(1000, Number(process.env.LZT_IMPORT_REPORT_MS || 15_000)),
  migrationDir: path.join(ROOT_DIR, "packages/db/migrations"),
};
const CS2_PRIME_CONTENT_VALUE = 850;
const CS2_HOURS_CONTENT_CAP = 900;
const CS2_MEDAL_CONTENT_VALUE = 120;
const CS2_MEDAL_CONTENT_CAP = 900;
const STEAM_TITLE_HOURS_CONTENT_CAP = 500;
const STEAM_TITLE_SKIN_CONTENT_VALUE = 20;
const STEAM_TITLE_SKIN_CONTENT_CAP = 1500;
const RUST_APP_ID = 252490;
const RUST_HOURS_CONTENT_CAP = 7000;
const RUST_SKIN_CONTENT_VALUE = 60;
const RUST_SKIN_CONTENT_CAP = 6500;

const state = {
  read: 0,
  matched: 0,
  importedRaw: 0,
  importedNormalized: 0,
  importedSnapshots: 0,
  skippedNoId: 0,
  skippedNoPrice: 0,
  badLines: 0,
  startedAt: Date.now(),
  reportWindowStartedAt: Date.now(),
  reportWindowMatchedBase: 0,
};

function toDateFromUnix(value) {
  const numeric = Number(value || 0);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  return new Date(numeric * 1000);
}

function daysBetween(later, earlier) {
  if (!later || !earlier) return null;
  return Math.max(0, Math.floor((later.getTime() - earlier.getTime()) / 86_400_000));
}

function numberOrNull(value) {
  if (value == null || (typeof value === "string" && value.trim() === "")) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function positiveNumber(value) {
  const numeric = numberOrNull(value);
  return numeric != null && numeric > 0 ? numeric : null;
}

function normalizeText(value) {
  return String(value || "").trim().toLowerCase();
}

function getItem(row) {
  return row.item || row.raw || row;
}

function getItemId(row) {
  const item = getItem(row);
  const itemId = row.item_id ?? row.itemId ?? item.item_id ?? item.itemId ?? item.id;
  return itemId == null || itemId === "" ? null : String(itemId);
}

function getCategory(row) {
  const item = getItem(row);
  return String(row.category_path || row.category || item.category || "unknown").toLowerCase();
}

function getDisplayCategory(row) {
  return row.category || row.category_path || getItem(row).category || "unknown";
}

function getPrice(row) {
  const item = getItem(row);
  return positiveNumber(row.rub_price ?? row.price ?? item.rub_price ?? item.priceWithSellerFee ?? item.price_with_seller_fee ?? item.price);
}

function matchesFilter(row) {
  if (!CONFIG.category) return true;
  const category = getCategory(row);
  return category === CONFIG.category || category.includes(CONFIG.category);
}

function originBase(value) {
  const raw = String(value || "").trim().toLowerCase();

  if (!raw) return "unknown";
  if (raw === "brute" || raw.includes("brute") || raw.includes("брут")) return "brute";
  if (raw === "phishing" || raw === "fishing" || raw.includes("phishing") || raw.includes("фиш")) return "phishing";
  if (raw === "stealer" || raw.includes("stealer") || raw.includes("стил")) return "stealer";
  if (raw === "autoreg" || raw === "self_registration" || raw === "self-registration" || raw === "self-reg" || raw === "self_reg" || raw.includes("авторег")) return "self_reg";
  if (raw === "resale" || raw.includes("resale") || raw.includes("перепрод")) return "resale";
  if (
    raw === "retrieve_via_support" ||
    raw === "retrieve" ||
    raw.includes("support") ||
    raw.includes("restore") ||
    raw.includes("recover") ||
    raw.includes("поддерж") ||
    raw.includes("восстанов")
  ) return "retrieve";
  if (raw === "personal" || raw.includes("personal")) return "personal";
  if (raw === "dummy") return "dummy";

  return "unknown";
}

function normalizeOrigin(itemOrigin, resaleItemOrigin) {
  const item = originBase(itemOrigin);
  const resale = originBase(resaleItemOrigin);
  const combined = `${String(itemOrigin || "")} ${String(resaleItemOrigin || "")}`.toLowerCase();

  if (item === "resale" || combined.includes("перепрод") || combined.includes("resale")) {
    const subtype = resale !== "unknown" && resale !== "resale" ? resale : originBase(combined.replace(/resale|перепродажа?/g, ""));
    return subtype !== "unknown" && subtype !== "resale" ? `resale_${subtype}` : "resale";
  }

  if (item !== "unknown") return item;
  if (resale !== "unknown") return resale;

  return "unknown";
}

function hasMeaningfulValue(item, key) {
  const value = item[key];
  if (typeof value === "number") return Number.isFinite(value) && value > 0;
  if (typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === "object") return Object.keys(value).length > 0;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    return normalized !== "" && normalized !== "0" && normalized !== "unrated" && normalized !== "none";
  }
  return false;
}

function deriveCategory(category, item) {
  const normalized = category.toLowerCase();
  const valorantSignals = [
    "riot_valorant_inventory_value",
    "riot_valorant_skin_count",
    "riot_valorant_knife_count",
    "riot_valorant_agent_count",
    "riot_valorant_level",
    "riot_valorant_rank",
  ];
  const lolSignals = [
    "riot_lol_champion_count",
    "riot_lol_skin_count",
    "riot_lol_level",
    "riot_lol_rank",
    "riot_lol_rank_win_rate",
  ];

  if (normalized === "riot" || normalized === "valorant" || normalized === "league-of-legends") {
    if (normalized === "valorant" || valorantSignals.some((key) => hasMeaningfulValue(item, key))) return "valorant";
    if (normalized === "league-of-legends" || lolSignals.some((key) => hasMeaningfulValue(item, key))) return "league-of-legends";
    return "riot";
  }

  return normalized;
}

function getSellerTrust(item) {
  const seller = item.seller || {};
  const sold = numberOrNull(seller.sold_items_count) || 0;
  const restore = numberOrNull(seller.restore_percents) || 0;
  const bannedPenalty = Number(seller.is_banned || 0) ? -2 : 0;

  return Number((Math.log1p(sold) + restore / 25 + bannedPenalty).toFixed(4));
}

function truthyFlag(value) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) && value > 0;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    return normalized !== "" && normalized !== "0" && normalized !== "false" && normalized !== "no" && normalized !== "none";
  }
  return false;
}

function textHasCs2Prime(text) {
  const normalized = normalizeText(text);
  if (!normalized) return false;
  if (/(без|нет|no|without|non)[\s-]*(cs\s*2|cs2|кс\s*2|кс)?[\s-]*(prime|прайм)/i.test(normalized)) return false;
  if (/(cs\s*2|cs2|кс\s*2|кс|counter[\s-]*strike).{0,40}(без|нет|no|without|non)[\s-]*(prime|прайм)/i.test(normalized)) return false;
  return /(cs\s*2|cs2|кс\s*2|кс|counter[\s-]*strike).{0,24}(prime|прайм)|(prime|прайм).{0,24}(cs\s*2|cs2|кс\s*2|кс)/i.test(normalized);
}

function getItemSearchText(item) {
  return `${String(item.title || "")} ${String(item.title_en || "")} ${String(item.description || "")}`;
}

function getSteamFullGamesList(item) {
  const fullGames = item.steam_full_games && typeof item.steam_full_games === "object" ? item.steam_full_games : item.steamFullGames;
  return fullGames?.list && typeof fullGames.list === "object" ? fullGames.list : {};
}

function getSteamFullGame(item, appId) {
  const list = getSteamFullGamesList(item);
  const game = list[String(appId)] ?? list[appId];
  return game && typeof game === "object" ? game : {};
}

function steamFullGamesHasCs2Prime(item) {
  const cs2 = getSteamFullGame(item, 730);
  if (!Object.keys(cs2).length) return false;
  const title = normalizeText(`${String(cs2.abbr || "")} ${String(cs2.title || "")} ${String(cs2.url || "")}`);
  return Number(cs2.is_paid || 0) > 0 || textHasCs2Prime(title);
}

function textHasPrimeOnly(text) {
  return /\bprime\b|прайм/i.test(normalizeText(text));
}

function textHasCs2Context(text) {
  return /(cs\s*2|cs2|кс\s*2|кс|counter[\s-]*strike)/i.test(normalizeText(text));
}

function textHasRustContext(text) {
  return /\brust\b|раст/i.test(normalizeText(text));
}

function hasCs2Prime(item) {
  const explicitFlags = [
    item.steam_cs2_prime,
    item.steam_cs2_has_prime,
    item.cs2_prime,
    item.cs2_has_prime,
    item.has_cs2_prime,
    item.hasCs2Prime,
    item.steam_prime,
    item.has_prime,
    item.hasPrime,
    item.prime,
  ];
  if (explicitFlags.some((flag) => flag === false || String(flag).trim().toLowerCase() === "false" || String(flag).trim() === "0")) return false;
  if (explicitFlags.some(truthyFlag)) return true;
  if (steamFullGamesHasCs2Prime(item)) return true;

  const text = getItemSearchText(item);
  if (textHasCs2Prime(text)) return true;
  return textHasPrimeOnly(text) && (Boolean(getSteamCs2Medals(item)) || Object.keys(getSteamFullGame(item, 730)).length > 0);
}

function firstPositiveField(item, keys) {
  for (const key of keys) {
    const number = positiveNumber(item[key]);
    if (number != null) return number;
  }
  return null;
}

function parseLocalizedNumber(value) {
  const text = String(value || "")
    .replace(/\s+/g, "")
    .replace(",", ".");
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function getSteamCs2Hours(item) {
  const explicit = firstPositiveField(item, [
    "steam_cs2_hours",
    "steam_cs2_playtime_hours",
    "steam_cs2_playtime",
    "steam_hours_cs2",
    "cs2_hours",
    "cs2_playtime_hours",
    "cs2_total_hours",
  ]);
  if (explicit != null) return explicit;

  const cs2Game = getSteamFullGame(item, 730);
  const cs2Playtime = positiveNumber(cs2Game.playtime_forever);
  if (cs2Playtime != null) return cs2Playtime;

  const text = normalizeText(getItemSearchText(item));
  if (!textHasCs2Context(text) && !textHasCs2Prime(text)) return null;
  const match = text.match(/(\d[\d\s.,]*)\s*(?:ч|час(?:а|ов)?|h|hr|hrs)(?=\s|$|["'()+-])/i);
  const parsed = match ? parseLocalizedNumber(match[1]) : null;
  return parsed != null && parsed > 0 && parsed <= 100_000 ? parsed : null;
}

function getSteamCs2Medals(item) {
  const explicit = firstPositiveField(item, [
    "steam_cs2_medals",
    "steam_cs2_medal_count",
    "cs2_medals",
    "cs2_medal_count",
  ]);
  if (explicit != null) return explicit;

  if (Array.isArray(item.steamCs2Medals) && item.steamCs2Medals.length > 0) return item.steamCs2Medals.length;
  if (Array.isArray(item.steam_cs2_medals) && item.steam_cs2_medals.length > 0) return item.steam_cs2_medals.length;

  const text = normalizeText(getItemSearchText(item));
  const match = text.match(/(\d{1,3})\s*(?:медал(?:ь|и|ей)|medals?)/i);
  const parsed = match ? parseLocalizedNumber(match[1]) : null;
  return parsed != null && parsed > 0 && parsed <= 100 ? parsed : null;
}

function getSteamTitleHours(item) {
  const text = normalizeText(getItemSearchText(item));
  const match = text.match(/(\d[\d\s.,]*)\s*(?:ч|час(?:а|ов)?|h|hr|hrs)(?=\s|$|["'()+-])/i);
  const parsed = match ? parseLocalizedNumber(match[1]) : null;
  return parsed != null && parsed > 0 && parsed <= 100_000 ? parsed : null;
}

function getSteamTitleSkinCount(item) {
  const text = normalizeText(getItemSearchText(item));
  const match = text.match(/(\d{1,4})\s*(?:скин(?:ов|а)?|skins?)/i);
  const parsed = match ? parseLocalizedNumber(match[1]) : null;
  return parsed != null && parsed > 0 && parsed <= 10_000 ? parsed : null;
}

function getSteamRustHours(item) {
  const explicit = firstPositiveField(item, [
    "steam_rust_hours",
    "steam_rust_playtime_hours",
    "steam_rust_playtime",
    "rust_hours",
    "rust_playtime_hours",
  ]);
  if (explicit != null) return explicit;

  const rustGame = getSteamFullGame(item, RUST_APP_ID);
  const rustPlaytime = positiveNumber(rustGame.playtime_forever);
  if (rustPlaytime != null) return rustPlaytime;

  const text = normalizeText(getItemSearchText(item));
  if (!textHasRustContext(text)) return null;
  const match = text.match(/(\d[\d\s.,]*)\s*(?:ч|час(?:а|ов)?|h|hr|hrs|hours?)(?=\s|$|["'()+-])/i);
  const parsed = match ? parseLocalizedNumber(match[1]) : null;
  return parsed != null && parsed > 0 && parsed <= 100_000 ? parsed : null;
}

function getSteamRustSkinCount(item) {
  const explicit = firstPositiveField(item, [
    "steam_rust_skin_count",
    "steam_rust_skins",
    "rust_skin_count",
    "rust_skins",
  ]);
  if (explicit != null) return explicit;
  if (!textHasRustContext(getItemSearchText(item))) return null;
  return getSteamTitleSkinCount(item);
}

function hasSteamRust(item) {
  return truthyFlag(item.hasRust) || Object.keys(getSteamFullGame(item, RUST_APP_ID)).length > 0 || textHasRustContext(getItemSearchText(item));
}

function hasTextFlag(item, pattern) {
  return pattern.test(normalizeText(getItemSearchText(item)));
}

function hasRustStatsSignal(item) {
  if (!hasSteamRust(item)) return false;
  const text = normalizeText(getItemSearchText(item));
  return /\brust\s+stats?\b|\bstats?\s+rust\b|раст[^\n|]{0,32}стат(?:а|ы|истика)?|стат(?:а|ы|истика)?[^\n|]{0,32}раст/i.test(text);
}

function getSteamCs2HoursValue(hours) {
  if (hours == null || hours < 50) return 0;
  if (hours < 200) return Math.round(hours * 1.2);
  return Math.min(CS2_HOURS_CONTENT_CAP, Math.round(240 + Math.log1p(hours - 200) * 95));
}

function getSteamCs2MedalsValue(medals) {
  if (medals == null || medals <= 0) return 0;
  return Math.min(CS2_MEDAL_CONTENT_CAP, Math.round(medals * CS2_MEDAL_CONTENT_VALUE));
}

function getSteamTitleHoursValue(hours) {
  if (hours == null || hours < 50) return 0;
  if (hours < 200) return Math.round(hours * 0.8);
  return Math.min(STEAM_TITLE_HOURS_CONTENT_CAP, Math.round(160 + Math.log1p(hours - 200) * 55));
}

function getSteamTitleSkinValue(skins) {
  if (skins == null || skins <= 0) return 0;
  return Math.min(STEAM_TITLE_SKIN_CONTENT_CAP, Math.round(skins * STEAM_TITLE_SKIN_CONTENT_VALUE));
}

function getSteamRustHoursValue(hours) {
  if (hours == null || hours < 100) return 0;
  if (hours < 500) return Math.round(hours * 2);
  return Math.min(RUST_HOURS_CONTENT_CAP, Math.round(1000 + Math.log1p(hours - 500) * 780));
}

function getSteamRustSkinValue(skins) {
  if (skins == null || skins <= 0) return 0;
  return Math.min(RUST_SKIN_CONTENT_CAP, Math.round(skins * RUST_SKIN_CONTENT_VALUE));
}

function getContentValue(category, item) {
  if (category === "steam") {
    const inventory = Math.max(
      numberOrNull(item.steam_inv_value) || 0,
      numberOrNull(item.steam_steam_inv_value) || 0,
      numberOrNull(item.steam_cs2_inv_value) || 0
    );
    const library = evaluateSteamLibrary(item);
    const prime = hasCs2Prime(item) ? CS2_PRIME_CONTENT_VALUE : 0;
    const cs2Hours = getSteamCs2Hours(item);
    const cs2Medals = getSteamCs2Medals(item);
    const titleHours = getSteamTitleHours(item);
    const titleSkins = getSteamTitleSkinCount(item);
    const rustHours = getSteamRustHours(item);
    const rustSkins = getSteamRustSkinCount(item);
    const cs2HoursValue = getSteamCs2HoursValue(cs2Hours);
    const cs2MedalsValue = getSteamCs2MedalsValue(cs2Medals);
    const titleHoursValue = cs2Hours == null && rustHours == null ? getSteamTitleHoursValue(titleHours) : 0;
    const titleSkinValue = rustSkins == null ? getSteamTitleSkinValue(titleSkins) : 0;
    const rustHoursValue = getSteamRustHoursValue(rustHours);
    const rustSkinValue = getSteamRustSkinValue(rustSkins);
    return Number((inventory + library.resaleRange.median + prime + cs2HoursValue + cs2MedalsValue + titleHoursValue + titleSkinValue + rustHoursValue + rustSkinValue).toFixed(2));
  }

  if (category === "telegram") {
    const gifts = numberOrNull(item.telegram_gifts_stars) || 0;
    const stars = numberOrNull(item.telegram_stars_count) || 0;
    return Number((gifts + stars).toFixed(2));
  }

  return null;
}

function buildRiskFlags(category, item) {
  const flags = {};

  if (category === "steam") {
    flags.steam_bans = item.steam_bans || "";
    flags.trade_ban = Number(item.steam_trade_ban || 0) > 0;
    flags.community_ban = Number(item.steam_community_ban || 0) > 0;
    flags.market_restrictions = Number(item.steam_market_restrictions || 0) > 0;
  }

  if (category === "telegram") {
    const spam = numberOrNull(item.telegram_spam_block);
    // -1 = нет ограничений; положительный unix-таймстамп = действует спам-блок до этой даты.
    flags.spam_block = spam;
    flags.spam_block_active = spam != null && spam > 1_000_000;
  }

  if (item.seller) {
    flags.seller_banned = Number(item.seller.is_banned || 0) > 0;
    flags.seller_restore_percents = numberOrNull(item.seller.restore_percents);
  }

  return flags;
}

function pickFeatures(category, item) {
  const common = {
    title: item.title || item.title_en || "",
    email_provider: item.email_provider || null,
    email_type: item.email_type || null,
    seller_sold_items_count: item.seller?.sold_items_count ?? null,
    seller_active_items_count: item.seller?.active_items_count ?? null,
  };

  if (category === "steam") {
    const library = evaluateSteamLibrary(item);
    return {
      ...common,
      steam_inv_value: numberOrNull(item.steam_inv_value),
      steam_steam_inv_value: numberOrNull(item.steam_steam_inv_value),
      inventory_value: item.inventoryValue ?? null,
      steam_cs2_inv_value: numberOrNull(item.steam_cs2_inv_value),
      steam_total_games_rub: numberOrNull(item.steam_total_games_rub),
      steam_total_purchased_rub: numberOrNull(item.steam_total_purchased_rub),
      steam_total_refunds_rub: numberOrNull(item.steam_total_refunds_rub),
      steam_total_gifts_rub: numberOrNull(item.steam_total_gifts_rub),
      steam_total_ingame_rub: numberOrNull(item.steam_total_ingame_rub),
      steam_game_count: library.gameCount,
      steam_relevant_game_count: library.relevantGameCount,
      steam_library_retail_rub: library.regionalRetailRub,
      steam_library_regular_retail_rub: library.regularRetailRub,
      steam_library_current_retail_rub: library.currentRetailRub,
      steam_library_net_spend_rub: library.netPurchasedRub,
      steam_library_effective_retail_rub: library.effectiveRetailRub,
      steam_library_resale_low: library.resaleRange.low,
      steam_library_resale_median: library.resaleRange.median,
      steam_library_resale_high: library.resaleRange.high,
      steam_library_confidence: library.confidence,
      steam_library_source: library.source,
      steam_library_region: library.region,
      steam_store_priced_game_count: library.pricedGameCount,
      steam_store_sale_ratio: library.storeSaleRatio,
      steam_store_sample_coverage: library.storeSampleCoverage,
      steam_store_price_coverage: library.storePriceCoverage,
      steam_store_library_coverage: library.storeLibraryCoverage,
      steam_store_currency: library.storeCurrency,
      steam_store_observed_at: library.storeObservedAt,
      steam_level: numberOrNull(item.steam_level),
      steam_cs2_premier_elo: numberOrNull(item.steam_cs2_premier_elo),
      steam_cs2_rank_id: numberOrNull(item.steam_cs2_rank_id),
      steam_faceit_cs2_level: numberOrNull(item.steam_faceit_cs2_level),
      steam_dota2_solo_mmr: numberOrNull(item.steam_dota2_solo_mmr),
      has_cs2: Boolean(item.hasCs2),
      has_cs2_prime: hasCs2Prime(item),
      steam_cs2_hours: getSteamCs2Hours(item),
      steam_cs2_medals: getSteamCs2Medals(item),
      steam_title_hours: getSteamTitleHours(item),
      steam_title_skins: getSteamTitleSkinCount(item),
      steam_rust_hours: getSteamRustHours(item),
      steam_rust_skins: getSteamRustSkinCount(item),
      steam_rust_has_stats: hasRustStatsSignal(item),
      steam_full_access: hasTextFlag(item, /full\s*access|полный\s*доступ/i),
      steam_no_limit: hasTextFlag(item, /no\s*limit|без\s*лимит/i),
      has_dota2: Boolean(item.hasDota2),
      has_rust: hasSteamRust(item),
    };
  }

  if (category === "telegram") {
    return pickTelegramFeatures(item, common);
  }

  return common;
}

function pickTelegramFeatures(item, common) {
  const channels = numberOrNull(item.telegram_channels_count) || 0;
  const chats = numberOrNull(item.telegram_chats_count) || 0;
  const conversations = numberOrNull(item.telegram_conversations_count) || 0;
  const contacts = numberOrNull(item.telegram_contacts_count) || 0;

  return {
    ...common,
    telegram_premium: truthyFlag(item.telegram_premium),
    telegram_premium_expires: numberOrNull(item.telegram_premium_expires),
    telegram_dc_id: numberOrNull(item.telegram_dc_id),
    telegram_country: item.telegram_country || null,
    telegram_email: truthyFlag(item.telegram_email),
    telegram_password: truthyFlag(item.telegram_password),
    telegram_birthday: truthyFlag(item.telegram_birthday),
    telegram_channels_count: channels,
    telegram_chats_count: chats,
    telegram_conversations_count: conversations,
    telegram_contacts_count: contacts,
    telegram_admin_count: numberOrNull(item.telegram_admin_count) || 0,
    telegram_bots_count: numberOrNull(item.telegram_bots_count) || 0,
    telegram_stars_count: numberOrNull(item.telegram_stars_count) || 0,
    telegram_gifts_stars: numberOrNull(item.telegram_gifts_stars) || 0,
    telegram_spam_block: numberOrNull(item.telegram_spam_block),
    // Единый показатель «живости» аккаунта для бакетизации.
    telegram_activity_score: channels + chats + conversations + Math.floor(contacts / 10),
  };
}

function normalizeRow(row) {
  const item = getItem(row);
  const itemId = getItemId(row);
  if (!itemId) return { skipped: "no-id" };

  const category = getCategory(row);
  const derivedCategory = deriveCategory(category, item);
  const itemOrigin = row.item_origin ?? item.item_origin ?? null;
  const resaleOrigin =
    row.resale_item_origin ??
    item.resale_item_origin ??
    item.resaleItemOrigin ??
    item.resale_origin ??
    item.resaleOriginPhrase ??
    item.resale_origin_phrase ??
    row.item_origin_phrase ??
    item.itemOriginPhrase ??
    item.item_origin_phrase ??
    null;
  const normOrigin = normalizeOrigin(itemOrigin, resaleOrigin);
  const segmentKey = `${derivedCategory}|${normOrigin}`;
  const price = getPrice(row);
  if (price == null) return { skipped: "no-price", itemId };

  const fetchedAt = row.fetched_at ? new Date(row.fetched_at) : new Date();
  const registerAt =
    toDateFromUnix(item.steam_register_date) ||
    toDateFromUnix(item.fortnite_register_date) ||
    toDateFromUnix(item.discord_register_date) ||
    toDateFromUnix(item.instagram_register_date) ||
    toDateFromUnix(item.tiktok_create_time);
  const lastActivityAt =
    toDateFromUnix(item.steam_last_activity) ||
    toDateFromUnix(item.account_last_activity) ||
    toDateFromUnix(item.telegram_last_seen) ||
    toDateFromUnix(item.fortnite_last_activity);
  const refreshedAt = toDateFromUnix(item.refreshed_date || row.refreshed_date);
  const guaranteeDuration = numberOrNull(item.guarantee_duration) || numberOrNull(item.guarantee?.duration) || 0;

  return {
    skipped: null,
    raw: {
      itemId,
      category: getDisplayCategory(row),
      categoryPath: row.category_path || category,
      apiPath: row.api_path || null,
      itemOrigin,
      resaleOrigin,
      scanJob: row.scan_job || null,
      fetchedAt,
      raw: item,
    },
    normalized: {
      itemId,
      segmentKey,
      derivedCategory,
      normOrigin,
      price,
      rubPrice: positiveNumber(item.rub_price ?? row.rub_price),
      priceWithFee: positiveNumber(item.priceWithSellerFee ?? row.priceWithSellerFee),
      accountAgeDays: daysBetween(fetchedAt, registerAt),
      lastActivityGapDays: daysBetween(fetchedAt, lastActivityAt),
      listingFreshDays: daysBetween(fetchedAt, refreshedAt),
      contentValue: getContentValue(derivedCategory, item),
      guaranteeFlag: guaranteeDuration > 86_400 ? 1 : 0,
      riskFlags: buildRiskFlags(derivedCategory, item),
      sellerTrust: getSellerTrust(item),
      features: pickFeatures(derivedCategory, item),
      isValid: price > 0,
      updatedAt: new Date(),
    },
    snapshot: {
      itemId,
      seenAt: fetchedAt,
      price,
      refreshedDate: refreshedAt,
    },
  };
}

function buildInsert(table, columns, rows, conflictSql) {
  const values = [];
  const placeholders = rows.map((row, rowIndex) => {
    const offset = rowIndex * columns.length;
    const rowPlaceholders = columns.map((column, columnIndex) => {
      values.push(row[column]);
      return `$${offset + columnIndex + 1}`;
    });
    return `(${rowPlaceholders.join(", ")})`;
  });

  return {
    text: `INSERT INTO ${table} (${columns.map((column) => column.toLowerCase()).join(", ")}) VALUES ${placeholders.join(", ")} ${conflictSql}`,
    values,
  };
}

async function applyMigration(client) {
  const files = fs.readdirSync(CONFIG.migrationDir).filter((file) => file.endsWith(".sql")).sort();
  for (const file of files) {
    const sql = fs.readFileSync(path.join(CONFIG.migrationDir, file), "utf8");
    await client.query(sql);
  }
}

async function flushBatch(client, batch) {
  if (!batch.length) return;

  const rawRows = batch.map((row) => ({
    item_id: row.raw.itemId,
    category: row.raw.category,
    category_path: row.raw.categoryPath,
    api_path: row.raw.apiPath,
    item_origin: row.raw.itemOrigin,
    resale_item_origin: row.raw.resaleOrigin,
    scan_job: row.raw.scanJob,
    fetched_at: row.raw.fetchedAt,
    raw: JSON.stringify(row.raw.raw),
  }));

  const normalizedRows = batch.map((row) => ({
    item_id: row.normalized.itemId,
    segment_key: row.normalized.segmentKey,
    derived_category: row.normalized.derivedCategory,
    norm_origin: row.normalized.normOrigin,
    price: row.normalized.price,
    rub_price: row.normalized.rubPrice,
    price_with_fee: row.normalized.priceWithFee,
    account_age_days: row.normalized.accountAgeDays,
    last_activity_gap_days: row.normalized.lastActivityGapDays,
    listing_fresh_days: row.normalized.listingFreshDays,
    content_value: row.normalized.contentValue,
    guarantee_flag: row.normalized.guaranteeFlag,
    risk_flags: JSON.stringify(row.normalized.riskFlags),
    seller_trust: row.normalized.sellerTrust,
    features: JSON.stringify(row.normalized.features),
    is_valid: row.normalized.isValid,
    updated_at: row.normalized.updatedAt,
  }));

  const snapshotRows = batch.map((row) => ({
    item_id: row.snapshot.itemId,
    seen_at: row.snapshot.seenAt,
    price: row.snapshot.price,
    refreshed_date: row.snapshot.refreshedDate,
  }));

  await client.query("BEGIN");
  try {
    await client.query(
      buildInsert(
        "raw_items",
        ["item_id", "category", "category_path", "api_path", "item_origin", "resale_item_origin", "scan_job", "fetched_at", "raw"],
        rawRows,
        `ON CONFLICT (item_id) DO UPDATE SET
          category = EXCLUDED.category,
          category_path = EXCLUDED.category_path,
          api_path = EXCLUDED.api_path,
          item_origin = EXCLUDED.item_origin,
          resale_item_origin = EXCLUDED.resale_item_origin,
          scan_job = EXCLUDED.scan_job,
          fetched_at = EXCLUDED.fetched_at,
          raw = EXCLUDED.raw`
      )
    );

    await client.query(
      buildInsert(
        "normalized_items",
        [
          "item_id",
          "segment_key",
          "derived_category",
          "norm_origin",
          "price",
          "rub_price",
          "price_with_fee",
          "account_age_days",
          "last_activity_gap_days",
          "listing_fresh_days",
          "content_value",
          "guarantee_flag",
          "risk_flags",
          "seller_trust",
          "features",
          "is_valid",
          "updated_at",
        ],
        normalizedRows,
        `ON CONFLICT (item_id) DO UPDATE SET
          segment_key = EXCLUDED.segment_key,
          derived_category = EXCLUDED.derived_category,
          norm_origin = EXCLUDED.norm_origin,
          price = EXCLUDED.price,
          rub_price = EXCLUDED.rub_price,
          price_with_fee = EXCLUDED.price_with_fee,
          account_age_days = EXCLUDED.account_age_days,
          last_activity_gap_days = EXCLUDED.last_activity_gap_days,
          listing_fresh_days = EXCLUDED.listing_fresh_days,
          content_value = EXCLUDED.content_value,
          guarantee_flag = EXCLUDED.guarantee_flag,
          risk_flags = EXCLUDED.risk_flags,
          seller_trust = EXCLUDED.seller_trust,
          features = EXCLUDED.features,
          is_valid = EXCLUDED.is_valid,
          updated_at = EXCLUDED.updated_at`
      )
    );

    await client.query(
      buildInsert(
        "price_snapshots",
        ["item_id", "seen_at", "price", "refreshed_date"],
        snapshotRows,
        "ON CONFLICT (item_id, seen_at) DO NOTHING"
      )
    );

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }

  state.importedRaw += rawRows.length;
  state.importedNormalized += normalizedRows.length;
  state.importedSnapshots += snapshotRows.length;
}

function reportProgress(final = false) {
  const now = Date.now();
  const elapsedMs = now - state.startedAt;
  const elapsedMin = Math.max(0.01, elapsedMs / 60_000);
  const windowMs = Math.max(1000, now - state.reportWindowStartedAt);
  const windowMatched = state.matched - state.reportWindowMatchedBase;
  const speed = Math.round(state.matched / elapsedMin);
  const windowSpeed = Math.round(windowMatched / (windowMs / 60_000));

  console.log(
    [
      final ? "IMPORT FINAL" : "IMPORT",
      `read: ${state.read}`,
      `matched: ${state.matched}`,
      `raw: ${state.importedRaw}`,
      `normalized: ${state.importedNormalized}`,
      `snapshots: ${state.importedSnapshots}`,
      `bad: ${state.badLines}`,
      `skip no id: ${state.skippedNoId}`,
      `skip no price: ${state.skippedNoPrice}`,
      `speed: ${speed}/min`,
      `window: ${windowSpeed}/min`,
      `elapsed: ${Math.floor(elapsedMs / 1000)}s`,
    ].join(" | ")
  );

  if (!final) {
    state.reportWindowStartedAt = now;
    state.reportWindowMatchedBase = state.matched;
  }
}

async function importFile(client) {
  const batch = [];
  const timer = setInterval(() => reportProgress(false), CONFIG.reportEveryMs);

  const reader = readline.createInterface({
    input: fs.createReadStream(CONFIG.inputFile, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });

  try {
    for await (const line of reader) {
      if (!line.trim()) continue;
      state.read += 1;

      let row;
      try {
        row = JSON.parse(line);
      } catch {
        state.badLines += 1;
        continue;
      }

      if (!matchesFilter(row)) continue;

      const normalized = normalizeRow(row);
      if (normalized.skipped === "no-id") {
        state.skippedNoId += 1;
        continue;
      }
      if (normalized.skipped === "no-price") {
        state.skippedNoPrice += 1;
        continue;
      }

      batch.push(normalized);
      state.matched += 1;

      if (batch.length >= CONFIG.batchSize) {
        await flushBatch(client, batch.splice(0, batch.length));
      }

      if (CONFIG.limit > 0 && state.matched >= CONFIG.limit) break;
    }

    if (batch.length) {
      await flushBatch(client, batch);
    }
  } finally {
    clearInterval(timer);
  }
}

async function main() {
  if (!fs.existsSync(CONFIG.inputFile)) {
    console.error(`Input file not found: ${CONFIG.inputFile}`);
    process.exitCode = 1;
    return;
  }

  const client = new Client({ connectionString: CONFIG.databaseUrl });
  console.log("LZT light index importer");
  console.log(`database: ${CONFIG.databaseUrl.replace(/:[^:@/]+@/, ":***@")}`);
  console.log(`input: ${CONFIG.inputFile}`);
  console.log(`category: ${CONFIG.category || "all"}`);
  console.log(`batch size: ${CONFIG.batchSize}`);
  console.log(`limit: ${CONFIG.limit || "off"}`);

  await client.connect();
  try {
    await applyMigration(client);
    await importFile(client);
  } finally {
    await client.end();
    reportProgress(true);
  }
}

main().catch((error) => {
  console.error("Import failed:", error);
  process.exitCode = 1;
});
