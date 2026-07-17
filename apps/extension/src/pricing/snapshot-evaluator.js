import { CONFIG } from "../config.js";
import { evaluatePriceRange } from "./price-range.js";
import { evaluateSteamLibrary } from "./steam-library.js";
import { evaluateVirtualCurrency, virtualCurrencyFeatures } from "./virtual-currency.js";
import { evaluateCategoryValue, categoryValueFeatures } from "./category-value.js";

const BUNDLED_SNAPSHOT_PATH = "data/price-stats.snapshot.json";
const SNAPSHOT_STORAGE_KEY = "priceStatsSnapshot";
const SNAPSHOT_CHECKED_KEY = "priceStatsSnapshotCheckedAt";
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

let memorySnapshot = null;
let memoryStatsMap = null;
let memorySoldStatsMap = null;
let refreshPromise = null;


function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function clamp01(value) {
  return clamp(value, 0, 1);
}

function sigmoid(value) {
  return 1 / (1 + Math.exp(-value));
}

function geometricBlend(a, b, weightB) {
  const left = Math.max(0, Number(a) || 0);
  const right = Math.max(0, Number(b) || 0);
  const weight = clamp01(Number(weightB) || 0);
  if (left <= 0) return Math.round(right);
  if (right <= 0) return Math.round(left);
  return Math.max(0, Math.round(Math.expm1(Math.log1p(left) * (1 - weight) + Math.log1p(right) * weight)));
}

function numberOrNull(value) {
  if (value == null || (typeof value === "string" && value.trim() === "")) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function positiveNumber(value) {
  const number = numberOrNull(value);
  return number != null && number > 0 ? number : null;
}

function objectOrEmpty(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function normalizeText(value) {
  return String(value || "").trim().toLowerCase();
}

function slugCategory(value) {
  const text = normalizeText(value);
  const raw = text
    .replace(/&/g, "and")
    .replace(/[^a-z0-9а-яё]+/gi, "-")
    .replace(/^-+|-+$/g, "");

  const aliases = {
    steam: "steam",
    telegram: "telegram",
    fortnite: "fortnite",
    riot: "riot",
    valorant: "valorant",
    "league-of-legends": "league-of-legends",
    "league-of-legends-lol": "league-of-legends",
    ea: "ea",
    origin: "ea",
    ubisoft: "ubisoft",
    uplay: "ubisoft",
    minecraft: "minecraft",
    supercell: "supercell",
    roblox: "roblox",
    "world-of-tanks": "world-of-tanks",
    wot: "world-of-tanks",
    "wot-blitz": "wot-blitz",
    "epic-games": "epic-games",
    epicgames: "epic-games",
    discord: "discord",
    tiktok: "tiktok",
    instagram: "instagram",
    battlenet: "battlenet",
    "battle-net": "battlenet",
    mihoyo: "mihoyo",
    vpn: "vpn",
    warface: "warface",
    hytale: "hytale",
    tarkov: "tarkov",
    gifts: "gifts",
    rockstar: "rockstar",
    llms: "llms",
  };

  if (raw.includes("steam")) return "steam";
  if (raw.includes("telegram")) return "telegram";
  if (raw.includes("fortnite")) return "fortnite";
  if (raw.includes("valorant")) return "valorant";
  if (raw.includes("league") || raw.includes("lol")) return "league-of-legends";
  if (raw.includes("riot")) return "riot";
  if (raw.includes("epic")) return "epic-games";
  if (raw.includes("discord")) return "discord";
  if (raw.includes("tiktok")) return "tiktok";
  if (raw.includes("instagram")) return "instagram";
  if (raw.includes("roblox")) return "roblox";
  if (raw.includes("minecraft")) return "minecraft";
  if (raw.includes("tanks") || raw.includes("танк")) return "world-of-tanks";
  if (raw.includes("blitz")) return "wot-blitz";

  return aliases[raw] || raw || "unknown";
}

function originBase(value) {
  const raw = normalizeText(value);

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
  ) {
    return "retrieve";
  }
  if (raw === "personal" || raw.includes("personal") || raw.includes("личн")) return "personal";
  if (raw === "dummy") return "dummy";

  return "unknown";
}

function normalizeOrigin(itemOrigin, resaleItemOrigin) {
  const item = originBase(itemOrigin);
  const resale = originBase(resaleItemOrigin);
  const combined = `${String(itemOrigin || "")} ${String(resaleItemOrigin || "")}`.toLowerCase();

  if (item === "resale" || combined.includes("перепрод") || combined.includes("resale")) {
    const subtype =
      resale !== "unknown" && resale !== "resale"
        ? resale
        : originBase(combined.replace(/resale|перепродажа?/g, ""));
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
  const normalized = slugCategory(category);
  const steamSignals = [
    "steam_register_date",
    "steam_last_activity",
    "steam_game_count",
    "steam_level",
    "steam_inv_value",
    "steam_cs2_inv_value",
    "steam_total_games_rub",
    "steam_total_purchased_rub",
    "steam_cs2_premier_elo",
    "steam_dota2_solo_mmr",
    "steam_item_id",
  ];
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

  // An explicit category from the item API/page is authoritative. Shared
  // marketplace controls and stale cross-category fields must not turn a
  // Fortnite/Telegram/etc. listing into Steam.
  if (normalized && normalized !== "unknown") {
    if (normalized === "riot") {
      if (valorantSignals.some((key) => hasMeaningfulValue(item, key))) return "valorant";
      if (lolSignals.some((key) => hasMeaningfulValue(item, key))) return "league-of-legends";
    }
    return normalized;
  }

  // Signal inference is only a last resort when no structured category exists.
  if (valorantSignals.some((key) => hasMeaningfulValue(item, key))) return "valorant";
  if (lolSignals.some((key) => hasMeaningfulValue(item, key))) return "league-of-legends";
  if (steamSignals.some((key) => hasMeaningfulValue(item, key)) || Boolean(item.hasCs2 || item.hasDota2 || item.hasRust)) return "steam";

  return "other";
}

function toDateFromUnix(value) {
  const numeric = Number(value || 0);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  return new Date(numeric * 1000);
}

function daysBetween(later, earlier) {
  if (!later || !earlier) return null;
  return Math.max(0, Math.floor((later.getTime() - earlier.getTime()) / 86_400_000));
}

function getItemId(item) {
  const itemId = item.item_id ?? item.itemId ?? item.id;
  return itemId == null || itemId === "" ? "0" : String(itemId);
}

function getCategory(item) {
  return slugCategory(item.category_hint ?? item.categoryHint ?? item.category_path ?? item.category ?? item.category_title ?? item.categoryTitle ?? item.type);
}

function getPrice(item) {
  return positiveNumber(item.rub_price ?? item.priceWithSellerFee ?? item.price_with_seller_fee ?? item.price);
}

function getSellerTrust(item) {
  const seller = objectOrEmpty(item.seller);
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
  return `${item.title || ""} ${item.title_en || ""} ${item.description || ""}`;
}

function getSteamFullGamesList(item) {
  const fullGames = objectOrEmpty(item.steam_full_games ?? item.steamFullGames);
  return objectOrEmpty(fullGames.list);
}

function getSteamFullGame(item, appId) {
  const list = getSteamFullGamesList(item);
  return objectOrEmpty(list[String(appId)] ?? list[appId]);
}

function steamFullGamesHasCs2Prime(item) {
  const cs2 = getSteamFullGame(item, 730);
  if (!Object.keys(cs2).length) return false;
  const title = normalizeText(`${cs2.abbr || ""} ${cs2.title || ""} ${cs2.url || ""}`);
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
  return textHasPrimeOnly(text) && (getSteamCs2Medals(item) || Object.keys(getSteamFullGame(item, 730)).length > 0);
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

function hasFarmRisk(row, features) {
  const text = normalizeText(features.title || "");
  const origin = normalizeText(row.norm_origin);
  return /ферм|farm/.test(text) || origin === "brute" || origin === "resale_brute";
}

function getLegacySteamContentValue(item) {
  const inventory = numberOrNull(item.steam_inv_value) || numberOrNull(item.steam_cs2_inv_value) || 0;
  const games = numberOrNull(item.steam_total_games_rub) || 0;
  const purchased = numberOrNull(item.steam_total_purchased_rub) || 0;
  const prime = hasCs2Prime(item) ? CS2_PRIME_CONTENT_VALUE : 0;
  const cs2Hours = getSteamCs2Hours(item);
  const cs2Medals = getSteamCs2Medals(item);
  const titleHours = getSteamTitleHours(item);
  const titleSkins = getSteamTitleSkinCount(item);
  const rustHours = getSteamRustHours(item);
  const rustSkins = getSteamRustSkinCount(item);
  const cs2HoursValue = getSteamCs2HoursValue(cs2Hours);
  const cs2MedalsValue = getSteamCs2MedalsValue(cs2Medals);
  const titleHoursValue = cs2Hours == null ? getSteamTitleHoursValue(titleHours) : 0;
  const titleSkinValue = rustSkins == null ? getSteamTitleSkinValue(titleSkins) : 0;
  const rustHoursValue = getSteamRustHoursValue(rustHours);
  const rustSkinValue = getSteamRustSkinValue(rustSkins);
  return Number((inventory + games * 0.15 + purchased * 0.05 + prime + cs2HoursValue + cs2MedalsValue + titleHoursValue + titleSkinValue + rustHoursValue + rustSkinValue).toFixed(2));
}

function sumPositiveFields(item, keys) {
  return keys.reduce((sum, key) => sum + (positiveNumber(item[key]) || 0), 0);
}

function getNonSteamContentValue(category, item) {
  const categoryValue = evaluateCategoryValue(category, item);
  if (categoryValue?.resaleMedianRub) return categoryValue.resaleMedianRub;

  const genericInventory = firstPositiveField(item, [
    "inventory_value", "inventoryValue", "account_value", "accountValue",
    "content_value", "contentValue", "items_value", "itemsValue",
  ]);

  if (category === "valorant") {
    const virtualCurrency = evaluateVirtualCurrency(category, item);
    return virtualCurrency?.resaleMedianRub ||
      Math.round(
        firstPositiveField(item, ["riot_valorant_skin_count", "valorant_skin_count"]) * 90 +
        firstPositiveField(item, ["riot_valorant_knife_count", "valorant_knife_count"]) * 350 +
        firstPositiveField(item, ["riot_valorant_agent_count", "valorant_agent_count"]) * 15
      );
  }

  if (category === "league-of-legends") {
    return Math.round(
      firstPositiveField(item, ["riot_lol_skin_count", "lol_skin_count"]) * 75 +
      firstPositiveField(item, ["riot_lol_champion_count", "lol_champion_count"]) * 12 +
      firstPositiveField(item, ["riot_lol_wallet_riot", "lol_wallet_riot"]) * 0.5
    );
  }

  if (category === "fortnite") {
    const virtualCurrency = evaluateVirtualCurrency(category, item);
    return genericInventory || Math.round(
      firstPositiveField(item, ["fortnite_skin_count", "fortnite_skins_count", "fortnite_outfit_count"]) * 45 +
      firstPositiveField(item, ["fortnite_pickaxe_count"]) * 20 +
      (virtualCurrency?.resaleMedianRub || 0)
    );
  }

  if (category === "roblox") {
    return firstPositiveField(item, ["roblox_rap", "roblox_inventory_value_robux", "roblox_inventory_value"]);
  }

  if (category === "telegram") {
    return sumPositiveFields(item, ["telegram_gifts_stars", "telegram_stars_count"]);
  }

  if (category === "gifts") {
    return firstPositiveField(item, ["nominal", "face_value", "balance", "gift_value", "card_value"]);
  }

  if (category === "vpn" || category === "llms" || category === "hytale") {
    return firstPositiveField(item, ["subscription_value", "plan_value", "balance", "nominal"]);
  }

  return genericInventory || firstPositiveField(item, [
    `${String(category).replace(/-/g, "_")}_inventory_value`,
    `${String(category).replace(/-/g, "_")}_account_value`,
  ]);
}

function getContentValue(category, item, pricingModelVersion = "steam-library-v2") {
  if (category === "steam") {
    // The bundled snapshot was produced before the Steam-library rewrite. Its
    // bucket labels must be selected with the legacy transform; otherwise a new
    // content value would be compared with statistics learned from another scale.
    if (pricingModelVersion === "legacy-v1") return getLegacySteamContentValue(item);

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

  return getNonSteamContentValue(category, item) || null;
}

function buildRiskFlags(category, item) {
  const flags = {};
  const seller = objectOrEmpty(item.seller);

  if (category === "steam") {
    flags.steam_bans = item.steam_bans || "";
    flags.trade_ban = Number(item.steam_trade_ban || 0) > 0;
    flags.community_ban = Number(item.steam_community_ban || 0) > 0;
    flags.market_restrictions = Number(item.steam_market_restrictions || 0) > 0;
  }

  if (category === "telegram") {
    const spam = numberOrNull(item.telegram_spam_block);
    flags.spam_block = spam;
    flags.spam_block_active = spam != null && spam > 1_000_000;
  }

  flags.seller_banned = Number(seller.is_banned || 0) > 0;
  flags.seller_restore_percents = numberOrNull(seller.restore_percents);

  return flags;
}

const CATEGORY_FEATURE_KEYS = {
  valorant: [
    "riot_valorant_inventory_value", "riot_valorant_skin_count", "riot_valorant_knife_count",
    "riot_valorant_agent_count", "riot_valorant_level", "riot_valorant_rank",
    "riot_valorant_last_rank", "riot_valorant_previous_rank",
  ],
  "league-of-legends": [
    "riot_lol_champion_count", "riot_lol_skin_count", "riot_lol_level", "riot_lol_rank",
    "riot_lol_rank_win_rate", "riot_lol_wallet_riot",
  ],
  fortnite: [
    "fortnite_skin_count", "fortnite_skins_count", "fortnite_outfit_count", "fortnite_pickaxe_count",
    "fortnite_vbucks", "fortnite_balance", "fortnite_level", "fortnite_account_level",
    "fortnite_register_date", "fortnite_last_activity",
  ],
  roblox: [
    "roblox_robux", "roblox_balance", "roblox_rap", "roblox_inventory_value", "roblox_inventory_value_robux",
    "roblox_gamepasses_value", "roblox_gamepasses_value_robux", "roblox_all_time_donate", "roblox_alltimedonate",
    "roblox_offsale_count", "roblox_limited_count", "roblox_collectible_count", "roblox_level",
  ],
  discord: [
    "discord_register_date", "discord_nitro", "discord_nitro_expires", "discord_nitro_months", "discord_friends_count",
    "discord_servers_count", "discord_boosts_count", "discord_phone", "discord_email",
  ],
  instagram: [
    "instagram_register_date", "instagram_followers_count", "instagram_following_count",
    "instagram_posts_count", "instagram_verified",
  ],
  tiktok: [
    "tiktok_create_time", "tiktok_followers_count", "tiktok_following_count",
    "tiktok_likes_count", "tiktok_videos_count", "tiktok_verified", "tiktok_stream",
  ],
  minecraft: [
    "minecraft_rank", "minecraft_capes_count", "minecraft_hypixel_level", "minecraft_license",
    "minecraft_coins", "minecraft_inventory_value",
  ],
  supercell: [
    "supercell_trophies", "supercell_level", "supercell_gems", "supercell_account_value", "supercell_register_year",
    "brawl_stars_trophies", "brawl_stars_brawlers_count", "brawl_stars_max_power_brawlers_count",
    "brawl_stars_double_prime_count", "brawl_stars_gems", "clash_of_clans_town_hall",
  ],
  "world-of-tanks": [
    "world_of_tanks_battles", "world_of_tanks_tanks_count", "world_of_tanks_premium_tanks_count",
    "world_of_tanks_gold", "world_of_tanks_win_rate", "world_of_tanks_inventory_value",
  ],
  "wot-blitz": [
    "wot_blitz_battles", "wot_blitz_tanks_count", "wot_blitz_premium_tanks_count",
    "wot_blitz_gold", "wot_blitz_win_rate", "wot_blitz_inventory_value",
  ],
  mihoyo: [
    "mihoyo_characters_count", "mihoyo_legendary_characters_count", "mihoyo_weapons_count",
    "mihoyo_legendary_weapons_count", "mihoyo_level", "mihoyo_inventory_value",
    "mihoyo_genesis_crystals", "genshin_genesis_crystals", "honkai_oneiric_shards",
  ],
  rockstar: [
    "rockstar_games_count", "rockstar_gta_level", "rockstar_gta_money", "rockstar_inventory_value",
  ],
  tarkov: [
    "tarkov_edition", "tarkov_level", "tarkov_roubles", "tarkov_inventory_value",
  ],
  warface: [
    "warface_rank", "warface_level", "warface_weapons_count", "warface_inventory_value",
  ],
  "epic-games": [
    "epic_games_count", "epic_balance", "epic_fortnite_linked", "epic_inventory_value",
  ],
  ea: ["ea_games_count", "ea_level", "ea_inventory_value"],
  ubisoft: ["ubisoft_games_count", "ubisoft_level", "ubisoft_inventory_value"],
  battlenet: ["battlenet_games_count", "battlenet_balance", "battlenet_inventory_value"],
  vpn: ["subscription_months", "months_left", "remaining_months", "duration_months", "subscription_value", "plan"],
  llms: ["subscription_months", "months_left", "remaining_months", "duration_months", "subscription_value", "plan"],
  gifts: ["nominal", "face_value", "balance", "gift_value", "card_value", "region"],
  hytale: ["subscription_months", "months_left", "remaining_months", "edition", "subscription_value"],
};

const GENERIC_FEATURE_KEYS = [
  "inventory_value", "inventoryValue", "account_value", "accountValue", "content_value", "contentValue",
  "games_count", "game_count", "followers_count", "friends_count", "subscription_months",
  "months_left", "remaining_months", "duration_months", "balance", "nominal", "face_value",
  "market_usd_price", "market_rub_per_usd",
];

function pickCategoryFeatures(category, item) {
  const result = {};
  const keys = [...GENERIC_FEATURE_KEYS, ...(CATEGORY_FEATURE_KEYS[category] || [])];
  for (const key of keys) {
    const value = item[key];
    if (value == null || value === "") continue;
    if (typeof value === "number" && !Number.isFinite(value)) continue;
    result[key] = value;
  }
  return result;
}

function pickFeatures(category, item) {
  const seller = objectOrEmpty(item.seller);
  const common = {
    title: item.title || item.title_en || "",
    email_provider: item.email_provider || null,
    email_type: item.email_type || null,
    seller_sold_items_count: seller.sold_items_count ?? null,
    seller_active_items_count: seller.active_items_count ?? null,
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

  return {
    ...common,
    ...pickCategoryFeatures(category, item),
    ...virtualCurrencyFeatures(category, item),
    ...categoryValueFeatures(category, item),
  };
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
    telegram_activity_score: channels + chats + conversations + Math.floor(contacts / 10),
  };
}

function normalizeSnapshotItem(payload, snapshot) {
  const item = objectOrEmpty(payload.item ?? payload.raw ?? payload);
  const pricingModelVersion = String(snapshot?.pricingModelVersion || (Number(snapshot?.version) >= 2 ? "steam-library-v2" : "legacy-v1"));
  const explicitCategory = getCategory(item);
  const category = deriveCategory(explicitCategory, item);
  const categorySource = explicitCategory && explicitCategory !== "unknown"
    ? "explicit"
    : category !== "other"
      ? "inferred"
      : "unknown";
  const normOrigin = normalizeOrigin(
    item.item_origin ?? item.itemOrigin ?? item.origin ?? item.source,
    item.resale_item_origin ??
      item.resaleItemOrigin ??
      item.resale_origin ??
      item.resaleOriginPhrase ??
      item.resale_origin_phrase ??
      item.itemOriginPhrase ??
      item.item_origin_phrase
  );
  const price = getPrice(item);
  if (price == null) throw new Error("item_price_missing");

  const fetchedAt = new Date();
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
  const guaranteeDuration = numberOrNull(item.guarantee_duration) || numberOrNull(objectOrEmpty(item.guarantee).duration) || 0;

  return {
    item_id: getItemId(item),
    derived_category: category,
    category_source: categorySource,
    norm_origin: normOrigin,
    segment_key: `${category}|${normOrigin}`,
    price,
    content_value: getContentValue(category, item, pricingModelVersion),
    pricing_model_version: pricingModelVersion,
    account_age_days: daysBetween(fetchedAt, registerAt),
    last_activity_gap_days: daysBetween(fetchedAt, lastActivityAt),
    guarantee_flag: guaranteeDuration > 86_400 ? 1 : 0,
    risk_flags: buildRiskFlags(category, item),
    seller_trust: getSellerTrust(item),
    features: pickFeatures(category, item),
  };
}

function bucketNumber(value, buckets) {
  const number = numberOrNull(value);
  if (number == null) return "unknown";
  for (const bucket of buckets) {
    if (number <= bucket.max) return bucket.label;
  }
  return buckets[buckets.length - 1]?.label || "unknown";
}

function contentBucketKey(value) {
  return bucketNumber(value, [
    { max: 0, label: "content:0" },
    { max: 100, label: "content:1-100" },
    { max: 500, label: "content:101-500" },
    { max: 1500, label: "content:501-1500" },
    { max: 5000, label: "content:1501-5000" },
    { max: Number.POSITIVE_INFINITY, label: "content:5001+" },
  ]);
}

function rustHoursBucketKey(value) {
  return bucketNumber(value, [
    { max: 0, label: "rust-hours:0" },
    { max: 299, label: "rust-hours:1-299" },
    { max: 999, label: "rust-hours:300-999" },
    { max: 2499, label: "rust-hours:1000-2499" },
    { max: 4999, label: "rust-hours:2500-4999" },
    { max: Number.POSITIVE_INFINITY, label: "rust-hours:5000+" },
  ]);
}

function rustSkinsBucketKey(value) {
  return bucketNumber(value, [
    { max: 0, label: "rust-skins:0" },
    { max: 19, label: "rust-skins:1-19" },
    { max: 49, label: "rust-skins:20-49" },
    { max: 99, label: "rust-skins:50-99" },
    { max: 199, label: "rust-skins:100-199" },
    { max: Number.POSITIVE_INFINITY, label: "rust-skins:200+" },
  ]);
}

function cs2HoursBucketKey(value) {
  return bucketNumber(value, [
    { max: 0, label: "cs2-hours:0" },
    { max: 49, label: "cs2-hours:1-49" },
    { max: 199, label: "cs2-hours:50-199" },
    { max: 499, label: "cs2-hours:200-499" },
    { max: 999, label: "cs2-hours:500-999" },
    { max: Number.POSITIVE_INFINITY, label: "cs2-hours:1000+" },
  ]);
}

function cs2MedalsBucketKey(value) {
  return bucketNumber(value, [
    { max: 0, label: "cs2-medals:0" },
    { max: 2, label: "cs2-medals:1-2" },
    { max: 5, label: "cs2-medals:3-5" },
    { max: 9, label: "cs2-medals:6-9" },
    { max: Number.POSITIVE_INFINITY, label: "cs2-medals:10+" },
  ]);
}

function tgActivityBucketKey(value) {
  return bucketNumber(value, [
    { max: 0, label: "tg-act:0" },
    { max: 4, label: "tg-act:1-4" },
    { max: 19, label: "tg-act:5-19" },
    { max: Number.POSITIVE_INFINITY, label: "tg-act:20+" },
  ]);
}

function hasPositiveNumber(value) {
  const number = numberOrNull(value);
  return number != null && number > 0;
}

function buildBucketFallbackKeys(row) {
  const features = objectOrEmpty(row.features);
  const content = contentBucketKey(row.content_value);
  const age = bucketNumber(row.account_age_days, [
    { max: 30, label: "age:0-30d" },
    { max: 365, label: "age:31-365d" },
    { max: 365 * 3, label: "age:1-3y" },
    { max: 365 * 7, label: "age:3-7y" },
    { max: Number.POSITIVE_INFINITY, label: "age:7y+" },
  ]);
  const games = bucketNumber(features.steam_game_count, [
    { max: 0, label: "games:0" },
    { max: 5, label: "games:1-5" },
    { max: 20, label: "games:6-20" },
    { max: 50, label: "games:21-50" },
    { max: Number.POSITIVE_INFINITY, label: "games:51+" },
  ]);
  const category = String(row.derived_category || "").toLowerCase();
  const keys = ["segment", content, `${content}|${age}`];
  if (category === "steam") {
    keys.push(`${content}|${age}|${games}`);

    const rustHours = rustHoursBucketKey(features.steam_rust_hours);
    const rustSkins = rustSkinsBucketKey(features.steam_rust_skins);
    if (hasPositiveNumber(features.steam_rust_hours)) {
      keys.push(`${content}|${rustHours}`);
      keys.push(`${content}|${age}|${rustHours}`);
      if (hasPositiveNumber(features.steam_rust_skins)) keys.push(`${content}|${rustHours}|${rustSkins}`);
    } else if (hasPositiveNumber(features.steam_rust_skins)) {
      keys.push(`${content}|${rustSkins}`);
    }

    const cs2Hours = cs2HoursBucketKey(features.steam_cs2_hours);
    const cs2Medals = cs2MedalsBucketKey(features.steam_cs2_medals);
    if (features.has_cs2_prime) keys.push(`${content}|cs2-prime`);
    if (hasPositiveNumber(features.steam_cs2_hours)) {
      keys.push(`${content}|${cs2Hours}`);
      keys.push(`${content}|${age}|${cs2Hours}`);
      if (hasPositiveNumber(features.steam_cs2_medals)) keys.push(`${content}|${cs2Hours}|${cs2Medals}`);
    } else if (hasPositiveNumber(features.steam_cs2_medals)) {
      keys.push(`${content}|${cs2Medals}`);
    }
  }
  if (category === "telegram") {
    const premium = features.telegram_premium ? "tg-premium:1" : "tg-premium:0";
    const dcId = numberOrNull(features.telegram_dc_id);
    const dc = dcId != null && dcId > 0 ? `tg-dc:${dcId}` : "tg-dc:0";
    const activity = tgActivityBucketKey(features.telegram_activity_score);

    keys.push(`${content}|${premium}`);
    keys.push(`${content}|${dc}`);
    keys.push(`${content}|${premium}|${dc}`);
    if (activity !== "tg-act:0") {
      keys.push(`${content}|${activity}`);
      keys.push(`${content}|${premium}|${activity}`);
    }
  }
  return keys.reverse();
}

function isNarrowStatsTooLowForContent(row, stats, broadContentStats) {
  if (!broadContentStats || stats.bucketKey === broadContentStats.bucketKey || !stats.bucketKey.includes("|")) return false;
  const contentValue = numberOrNull(row.content_value) || 0;
  if (contentValue < 500 || broadContentStats.n < 100 || stats.n >= 500) return false;
  return stats.medianLog < broadContentStats.medianLog - Math.log(2.25);
}

function statsKey(segmentKey, bucketKey) {
  return `${segmentKey}\u0000${bucketKey}`;
}

function isSuspiciousSegmentOutlier(row, segmentKey, stats, map) {
  const category = String(row.derived_category || "");
  if (!category || segmentKey === `${category}|all`) return false;

  const categoryAll = map.get(statsKey(`${category}|all`, stats.bucketKey)) ||
    map.get(statsKey(`${category}|all`, "segment"));
  if (!categoryAll) return false;

  const logGap = Math.abs(Number(stats.medianLog) - Number(categoryAll.medianLog));
  const suspiciouslyFlat = Number(stats.madLog) <= 0.18;
  const hugeGap = logGap >= Math.log(8);
  return suspiciouslyFlat && hugeGap && Number(stats.n) >= 30;
}

function isUsableSnapshot(snapshot) {
  return snapshot && Number(snapshot.version) >= 1 && Number(snapshot.version) <= 3 && Array.isArray(snapshot.stats) && snapshot.stats.length > 0;
}

function generatedTime(snapshot) {
  const time = Date.parse(snapshot?.generatedAt || "");
  return Number.isFinite(time) ? time : 0;
}

function pickNewestSnapshot(a, b) {
  if (!isUsableSnapshot(a)) return isUsableSnapshot(b) ? b : null;
  if (!isUsableSnapshot(b)) return a;
  return generatedTime(a) >= generatedTime(b) ? a : b;
}

async function fetchJson(url) {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`snapshot_fetch_${response.status}`);
  return response.json();
}

async function loadBundledSnapshot() {
  return fetchJson(chrome.runtime.getURL(BUNDLED_SNAPSHOT_PATH));
}

async function loadStoredSnapshot() {
  const result = await chrome.storage.local.get(SNAPSHOT_STORAGE_KEY);
  return result[SNAPSHOT_STORAGE_KEY] || null;
}

async function refreshRemoteSnapshot() {
  const url = String(CONFIG.PRICE_STATS_SNAPSHOT_URL || "").trim();
  if (!url) return;

  const refreshMs = Number(CONFIG.PRICE_STATS_REFRESH_MS || 0);
  const checked = await chrome.storage.local.get(SNAPSHOT_CHECKED_KEY);
  if (refreshMs > 0 && Date.now() - Number(checked[SNAPSHOT_CHECKED_KEY] || 0) < refreshMs) return;

  const remote = await fetchJson(url);
  if (!isUsableSnapshot(remote)) throw new Error("snapshot_invalid");

  await chrome.storage.local.set({
    [SNAPSHOT_STORAGE_KEY]: remote,
    [SNAPSHOT_CHECKED_KEY]: Date.now(),
  });
  if (!memorySnapshot || generatedTime(remote) >= generatedTime(memorySnapshot)) {
    memorySnapshot = remote;
    memoryStatsMap = null;
    memorySoldStatsMap = null;
  }
}

function scheduleRemoteSnapshotRefresh() {
  if (refreshPromise) return refreshPromise;
  refreshPromise = refreshRemoteSnapshot()
    .catch((error) => console.log("[LZT+] snapshot refresh failed:", error))
    .finally(() => {
      refreshPromise = null;
    });
  return refreshPromise;
}

async function loadSnapshot() {
  if (memorySnapshot) {
    scheduleRemoteSnapshotRefresh();
    return memorySnapshot;
  }

  const [bundled, stored] = await Promise.all([
    loadBundledSnapshot().catch(() => null),
    loadStoredSnapshot().catch(() => null),
  ]);
  memorySnapshot = pickNewestSnapshot(stored, bundled);
  if (!memorySnapshot && String(CONFIG.PRICE_STATS_SNAPSHOT_URL || "").trim()) {
    await scheduleRemoteSnapshotRefresh();
  } else {
    scheduleRemoteSnapshotRefresh();
  }
  return memorySnapshot;
}

function mapSnapshotStats(rows) {
  const map = new Map();
  for (const row of rows || []) {
    const stat = {
      segmentKey: String(row.segmentKey || ""),
      bucketKey: String(row.bucketKey || ""),
      n: Number(row.n),
      medianLog: Number(row.medianLog),
      madLog: Number(row.madLog),
      q10Log: numberOrNull(row.q10Log),
      q25Log: numberOrNull(row.q25Log),
      q75Log: numberOrNull(row.q75Log),
      q90Log: numberOrNull(row.q90Log),
      medianTimeToSaleHours: numberOrNull(row.medianTimeToSaleHours),
    };
    if (!stat.segmentKey || !stat.bucketKey || !Number.isFinite(stat.n) || !Number.isFinite(stat.medianLog) || !Number.isFinite(stat.madLog)) continue;
    map.set(statsKey(stat.segmentKey, stat.bucketKey), stat);
  }
  return map;
}

function getStatsMap(snapshot) {
  if (!memoryStatsMap) memoryStatsMap = mapSnapshotStats(snapshot.stats);
  return memoryStatsMap;
}

function getSoldStatsMap(snapshot) {
  if (!memorySoldStatsMap) memorySoldStatsMap = mapSnapshotStats(snapshot.soldStats);
  return memorySoldStatsMap;
}

function pickStatsFromMap(row, map) {
  if (!map?.size) return null;
  const segmentKeys = [String(row.segment_key), `${row.derived_category}|all`];
  for (const segmentKey of segmentKeys) {
    const broadContentStats = map.get(statsKey(segmentKey, contentBucketKey(row.content_value)));
    for (const bucketKey of buildBucketFallbackKeys(row)) {
      const stats = map.get(statsKey(segmentKey, bucketKey));
      if (!stats) continue;
      if (isNarrowStatsTooLowForContent(row, stats, broadContentStats)) continue;
      if (isSuspiciousSegmentOutlier(row, segmentKey, stats, map)) continue;
      return stats;
    }
  }
  return null;
}

function weightedLog(activeValue, soldValue, soldWeight) {
  const active = numberOrNull(activeValue);
  const sold = numberOrNull(soldValue);
  if (active == null) return sold;
  if (sold == null) return active;
  return active * (1 - soldWeight) + sold * soldWeight;
}

function blendMarketStats(active, sold) {
  if (!sold) {
    return active ? { ...active, activeN: Number(active.n) || 0, soldN: 0, soldWeight: 0, evidenceKind: "active" } : null;
  }
  if (!active) {
    return { ...sold, activeN: 0, soldN: Number(sold.n) || 0, soldWeight: 1, evidenceKind: "sold" };
  }

  const soldN = Math.max(0, Number(sold.n) || 0);
  const activeN = Math.max(0, Number(active.n) || 0);
  const soldStrength = clamp01(Math.log1p(soldN) / Math.log1p(100));
  const soldWeight = clamp(0.35 + soldStrength * 0.4, 0.35, 0.78);
  const medianLog = weightedLog(active.medianLog, sold.medianLog, soldWeight);
  const rawQ25 = weightedLog(active.q25Log, sold.q25Log, soldWeight);
  const rawQ75 = weightedLog(active.q75Log, sold.q75Log, soldWeight);
  const q25Log = rawQ25 == null ? null : Math.min(rawQ25, medianLog);
  const q75Log = rawQ75 == null ? null : Math.max(rawQ75, medianLog);
  const rawQ10 = weightedLog(active.q10Log, sold.q10Log, soldWeight);
  const rawQ90 = weightedLog(active.q90Log, sold.q90Log, soldWeight);

  return {
    segmentKey: active.segmentKey || sold.segmentKey,
    bucketKey: active.bucketKey || sold.bucketKey,
    n: activeN + soldN,
    activeN,
    soldN,
    soldWeight,
    evidenceKind: "active+sold",
    medianLog,
    madLog: Math.max(0.08, weightedLog(active.madLog, sold.madLog, soldWeight)),
    q10Log: rawQ10 == null ? null : Math.min(rawQ10, q25Log ?? medianLog),
    q25Log,
    q75Log,
    q90Log: rawQ90 == null ? null : Math.max(rawQ90, q75Log ?? medianLog),
    medianTimeToSaleHours: sold.medianTimeToSaleHours,
  };
}

function pickStats(row, snapshot) {
  const active = pickStatsFromMap(row, getStatsMap(snapshot));
  const sold = pickStatsFromMap(row, getSoldStatsMap(snapshot));
  return blendMarketStats(active, sold);
}

function addAdjustment(adjustments, factor, weight, humanText) {
  if (!Number.isFinite(weight)) return;
  adjustments.push({ factor, weight, humanText });
}

function addTelegramAdjustments(adjustments, features, riskFlags) {
  const premium = Boolean(features.telegram_premium);
  const password2fa = Boolean(features.telegram_password);
  const admin = numberOrNull(features.telegram_admin_count) || 0;
  const channels = numberOrNull(features.telegram_channels_count) || 0;
  const contacts = numberOrNull(features.telegram_contacts_count) || 0;
  const stars = (numberOrNull(features.telegram_stars_count) || 0) + (numberOrNull(features.telegram_gifts_stars) || 0);
  const activity = numberOrNull(features.telegram_activity_score) || 0;
  const dc = numberOrNull(features.telegram_dc_id) || 0;
  const spamActive = Boolean(riskFlags.spam_block_active);

  if (premium) addAdjustment(adjustments, "telegram.premium", 0.18, "Активный Telegram Premium: заметно повышает ценность аккаунта.");
  if (admin >= 1) addAdjustment(adjustments, "telegram.admin", 0.12, "Есть админ-права в каналах/чатах: это повышает ценность.");
  else if (channels >= 3) addAdjustment(adjustments, "telegram.channels", 0.06, "Аккаунт состоит в нескольких каналах/чатах: не выглядит пустым.");
  if (contacts >= 50) addAdjustment(adjustments, "telegram.contacts", 0.05, "Много контактов: аккаунт выглядит живым.");
  if (stars >= 50) addAdjustment(adjustments, "telegram.stars", 0.05, "Есть звёзды/подарки Telegram: небольшая дополнительная ценность.");
  if (password2fa) addAdjustment(adjustments, "telegram.2fa", 0.04, "Установлен облачный пароль (2FA): аккаунт лучше защищён.");
  if (dc === 2) addAdjustment(adjustments, "telegram.region", 0.04, "Регион регистрации (DC2) в среднем ценится дороже.");
  if (spamActive) addAdjustment(adjustments, "risk.telegram-spam-block", -0.15, "Действует спам-блок Telegram: ликвидность ниже.");
  if (!premium && activity === 0 && stars === 0) {
    addAdjustment(adjustments, "telegram.empty", -0.05, "Пустой аккаунт: нет Premium, активности и звёзд — ожидание цены ниже.");
  }
}

function addNonSteamCategoryAdjustments(adjustments, category, features, contentValue) {
  if (category === "steam" || category === "telegram") return;

  const value = numberOrNull(contentValue) || 0;
  if (value >= 10_000) addAdjustment(adjustments, `${category}.content-elite`, 0.14, "У лота много ценного контента для этой категории.");
  else if (value >= 3_000) addAdjustment(adjustments, `${category}.content-high`, 0.09, "Ценный контент повышает оценку относительно пустых лотов этой категории.");
  else if (value >= 700) addAdjustment(adjustments, `${category}.content`, 0.05, "В лоте найден дополнительный контент, который повышает оценку.");

  if (category === "valorant") {
    const skins = numberOrNull(features.riot_valorant_skin_count) || 0;
    const knives = numberOrNull(features.riot_valorant_knife_count) || 0;
    const level = numberOrNull(features.riot_valorant_level) || 0;
    if (knives >= 5 || skins >= 80) addAdjustment(adjustments, "valorant.collection-high", 0.10, "Большая коллекция скинов Valorant повышает ценность аккаунта.");
    else if (knives > 0 || skins >= 20) addAdjustment(adjustments, "valorant.collection", 0.05, "Скины и ножи Valorant учтены как отдельная ценность.");
    if (level >= 200) addAdjustment(adjustments, "valorant.level", 0.04, "Высокий уровень Valorant немного повышает оценку.");
  }

  if (category === "league-of-legends") {
    const skins = numberOrNull(features.riot_lol_skin_count) || 0;
    const champions = numberOrNull(features.riot_lol_champion_count) || 0;
    if (skins >= 150) addAdjustment(adjustments, "lol.skins-high", 0.10, "Большая коллекция скинов League of Legends повышает оценку.");
    else if (skins >= 40) addAdjustment(adjustments, "lol.skins", 0.05, "Скины League of Legends учтены в оценке.");
    if (champions >= 140) addAdjustment(adjustments, "lol.champions", 0.04, "Почти полный набор чемпионов немного повышает ценность.");
  }

  if (category === "fortnite") {
    const skins = numberOrNull(features.fortnite_skin_count) || numberOrNull(features.fortnite_skins_count) || numberOrNull(features.fortnite_outfit_count) || 0;
    if (skins >= 150) addAdjustment(adjustments, "fortnite.skins-high", 0.12, "Большая коллекция косметики Fortnite повышает оценку.");
    else if (skins >= 30) addAdjustment(adjustments, "fortnite.skins", 0.06, "Косметика Fortnite учтена в оценке.");
  }

  if (category === "roblox") {
    const limiteds = numberOrNull(features.roblox_limited_count) || numberOrNull(features.roblox_collectible_count) || 0;
    if (limiteds >= 10) addAdjustment(adjustments, "roblox.limiteds-high", 0.10, "Коллекция limited-предметов Roblox повышает оценку.");
    else if (limiteds > 0) addAdjustment(adjustments, "roblox.limiteds", 0.05, "Limited-предметы Roblox учтены в оценке.");
  }

  if (["instagram", "tiktok"].includes(category)) {
    const followers = numberOrNull(features[`${category}_followers_count`]) || numberOrNull(features.followers_count) || 0;
    if (followers >= 100_000) addAdjustment(adjustments, `${category}.audience-high`, 0.15, "Крупная аудитория заметно повышает оценку аккаунта.");
    else if (followers >= 10_000) addAdjustment(adjustments, `${category}.audience`, 0.08, "Размер аудитории повышает оценку аккаунта.");
  }

  if (["vpn", "llms", "hytale"].includes(category)) {
    const months = numberOrNull(features.subscription_months) || numberOrNull(features.months_left) || numberOrNull(features.remaining_months) || 0;
    if (months >= 12) addAdjustment(adjustments, `${category}.term-high`, 0.10, "Большой оставшийся срок подписки повышает оценку.");
    else if (months >= 3) addAdjustment(adjustments, `${category}.term`, 0.05, "Оставшийся срок подписки учтён в оценке.");
  }
}

function buildAdjustments(row, stats) {
  const features = objectOrEmpty(row.features);
  const riskFlags = objectOrEmpty(row.risk_flags);
  const adjustments = [];
  const category = String(row.derived_category || "").toLowerCase();
  const sellerTrust = numberOrNull(row.seller_trust);
  const accountAgeDays = numberOrNull(row.account_age_days);
  const contentValue = numberOrNull(row.content_value);
  const cs2Elo = numberOrNull(features.steam_cs2_premier_elo) || 0;
  const faceitLevel = numberOrNull(features.steam_faceit_cs2_level) || 0;
  const dotaMmr = numberOrNull(features.steam_dota2_solo_mmr) || 0;
  const cs2Prime = Boolean(features.has_cs2_prime);
  const cs2Hours = numberOrNull(features.steam_cs2_hours) || 0;
  const cs2Medals = numberOrNull(features.steam_cs2_medals) || 0;
  const titleHours = numberOrNull(features.steam_title_hours) || 0;
  const titleSkins = numberOrNull(features.steam_title_skins) || 0;
  const rustHours = numberOrNull(features.steam_rust_hours) || 0;
  const rustSkins = numberOrNull(features.steam_rust_skins) || 0;
  const steamLevel = numberOrNull(features.steam_level) || 0;

  addAdjustment(adjustments, "market.bucket", 0, `Сравнение с похожими лотами: ${row.segment_key}, ${stats.bucketKey}, выборка ${stats.n}.`);
  if (Number(stats.soldN) > 0) {
    const saleTime = Number(stats.medianTimeToSaleHours);
    const saleTimeText = Number.isFinite(saleTime) && saleTime > 0
      ? ` Медианное время до продажи — около ${saleTime < 48 ? `${Math.round(saleTime)} ч.` : `${Math.round(saleTime / 24)} дн.`}`
      : "";
    addAdjustment(
      adjustments,
      "market.sold-evidence",
      0,
      `Учтены фактические продажи: ${Math.round(stats.soldN)}; активные предложения: ${Math.round(stats.activeN || 0)}.${saleTimeText}`
    );
  }
  if (category === "steam" && numberOrNull(features.steam_library_effective_retail_rub) > 0) {
    const retail = Math.round(numberOrNull(features.steam_library_retail_rub) || 0);
    const low = Math.round(numberOrNull(features.steam_library_resale_low) || 0);
    const high = Math.round(numberOrNull(features.steam_library_resale_high) || 0);
    const relevant = Math.round(numberOrNull(features.steam_relevant_game_count) || 0);
    const games = Math.round(numberOrNull(features.steam_game_count) || 0);
    addAdjustment(
      adjustments,
      "steam.library-range",
      0,
      `Steam-библиотека: региональная стоимость ${retail.toLocaleString("ru-RU")} ₽; вклад в цену аккаунта оценивается отдельно в ${low.toLocaleString("ru-RU")}–${high.toLocaleString("ru-RU")} ₽ (${relevant}/${games} релевантных игр). Полная цена магазина не складывается с историей покупок.`
    );
  }
  if (Number(row.guarantee_flag) > 0) addAdjustment(adjustments, "seller.guarantee", 0.04, "Есть гарантия: справедливая цена немного выше.");
  if (sellerTrust != null && sellerTrust >= 6) addAdjustment(adjustments, "seller.trust-high", 0.05, "Сильный продавец по истории продаж и восстановлений.");
  else if (sellerTrust != null && sellerTrust <= 1.5) addAdjustment(adjustments, "seller.trust-low", -0.04, "Слабый продавец: справедливая цена ниже.");
  if (accountAgeDays != null && accountAgeDays >= 365 * 7) addAdjustment(adjustments, "account.old", 0.05, "Старый аккаунт: это обычно повышает ценность.");
  if (contentValue != null && contentValue <= 0 && !cs2Prime && category !== "telegram") {
    addAdjustment(adjustments, "content.empty", -0.08, "Не найдено явной ценности инвентаря/игр: ожидание цены ниже.");
  }
  if (category === "telegram") addTelegramAdjustments(adjustments, features, riskFlags);
  addNonSteamCategoryAdjustments(adjustments, category, features, contentValue);
  if (category === "steam" && cs2Prime) {
    addAdjustment(adjustments, "steam.cs2-prime", 0.12, "Есть CS2 Prime: для пустого аккаунта это отдельная рыночная ценность.");
    if (hasFarmRisk(row, features)) {
      addAdjustment(adjustments, "risk.cs2-prime-farm", -0.1, "Похоже на ферму/брут: Prime ценен, но риск будущих банов выше.");
    }
  }
  if (category === "steam" && cs2Hours >= 1000) addAdjustment(adjustments, "steam.cs2-hours-elite", 0.10, "Много часов в CS2/Steam: аккаунт не выглядит как голая пустышка.");
  else if (category === "steam" && cs2Hours >= 500) addAdjustment(adjustments, "steam.cs2-hours-high", 0.08, "Много часов в CS2/Steam: аккаунт не выглядит как голая пустышка.");
  else if (category === "steam" && cs2Hours >= 100) addAdjustment(adjustments, "steam.cs2-hours", 0.05, "Есть заметные часы в CS2/Steam.");
  if (category === "steam" && cs2Medals >= 6) addAdjustment(adjustments, "steam.cs2-medals-high", 0.10, "Несколько медалей CS2/Steam повышают ценность аккаунта.");
  else if (category === "steam" && cs2Medals >= 3) addAdjustment(adjustments, "steam.cs2-medals", 0.06, "Медали CS2/Steam повышают ценность аккаунта.");
  if (category === "steam" && !cs2Hours && titleHours >= 100) addAdjustment(adjustments, "steam.title-hours", 0.06, "В названии есть заметные часы игры: это повышает ценность относительно пустышки.");
  if (category === "steam" && !rustSkins && titleSkins >= 20) addAdjustment(adjustments, "steam.title-skins", 0.08, "В названии указано много скинов: учитываем это как отдельный признак ценности.");
  if (category === "steam" && rustHours >= 2500) addAdjustment(adjustments, "steam.rust-hours-elite", 0.25, "Очень много часов в Rust: это отдельная ценность, не обычный Steam-пустяк.");
  else if (category === "steam" && rustHours >= 1000) addAdjustment(adjustments, "steam.rust-hours-high", 0.15, "Много часов в Rust: аккаунт заметно ценнее пустого Steam.");
  else if (category === "steam" && rustHours >= 300) addAdjustment(adjustments, "steam.rust-hours", 0.08, "Есть заметные часы Rust.");
  if (category === "steam" && rustSkins >= 100) addAdjustment(adjustments, "steam.rust-skins-elite", 0.18, "Много Rust-скинов: учитываем как сильный ценностный признак.");
  else if (category === "steam" && rustSkins >= 50) addAdjustment(adjustments, "steam.rust-skins-high", 0.10, "Есть заметное количество Rust-скинов.");
  else if (category === "steam" && rustSkins >= 20) addAdjustment(adjustments, "steam.rust-skins", 0.05, "Есть Rust-скины.");
  if (category === "steam" && features.steam_full_access) addAdjustment(adjustments, "steam.full-access", 0.12, "Full Access повышает ликвидность аккаунта.");
  if (category === "steam" && features.steam_rust_has_stats) addAdjustment(adjustments, "steam.rust-stats", 0.05, "В лоте заявлены Rust stats.");
  if (category === "steam" && features.steam_no_limit) addAdjustment(adjustments, "steam.no-limit", 0.06, "No limit снижает ограничения использования.");
  if (category === "steam" && steamLevel >= 10) addAdjustment(adjustments, "steam.level", 0.04, "Уровень Steam выше базового.");
  if (category === "steam" && cs2Elo >= 20_000) addAdjustment(adjustments, "steam.cs2-elo-elite", 0.12, "Очень высокий CS2 Premier ELO.");
  else if (category === "steam" && cs2Elo >= 15_000) addAdjustment(adjustments, "steam.cs2-elo-high", 0.08, "Высокий CS2 Premier ELO.");
  if (category === "steam" && faceitLevel >= 8) addAdjustment(adjustments, "steam.faceit-high", 0.08, "Высокий FACEIT-уровень.");
  if (category === "steam" && dotaMmr >= 5_000) addAdjustment(adjustments, "steam.dota-mmr-high", 0.08, "Высокий Dota 2 MMR.");
  if (String(riskFlags.steam_bans || "").trim()) addAdjustment(adjustments, "risk.steam-bans", -0.22, "Есть Steam-баны: справедливая цена заметно ниже.");
  if (riskFlags.trade_ban) addAdjustment(adjustments, "risk.trade-ban", -0.18, "Есть trade ban: ликвидность аккаунта ниже.");
  if (riskFlags.community_ban) addAdjustment(adjustments, "risk.community-ban", -0.15, "Есть community ban: риск выше.");
  if (riskFlags.market_restrictions) addAdjustment(adjustments, "risk.market-restrictions", -0.1, "Есть ограничения маркета Steam.");

  return adjustments;
}


function calibrateSteamLibraryEvaluation(base, row, snapshot) {
  if (row.derived_category !== "steam") return base;

  const features = objectOrEmpty(row.features);
  const libraryLow = positiveNumber(features.steam_library_resale_low);
  const libraryMedian = positiveNumber(features.steam_library_resale_median);
  const libraryHigh = positiveNumber(features.steam_library_resale_high);
  const libraryConfidence = clamp01(numberOrNull(features.steam_library_confidence) || 0);
  const retailEvidence = Math.max(
    positiveNumber(features.steam_library_retail_rub) || 0,
    positiveNumber(features.steam_library_net_spend_rub) || 0
  );

  // The bundled v1 snapshot was trained with the old Steam content transform.
  // Selecting one legacy bucket is useful market evidence, but it must not erase a
  // verified 17k+ RUB library/purchase history. When the independent library model
  // has strong evidence, keep the market centre and widen/calibrate the range with
  // the library transfer-value interval.
  if (!libraryLow || !libraryMedian || !libraryHigh || libraryConfidence < 0.45 || retailEvidence < 1_000) {
    return base;
  }

  const legacySnapshot = String(snapshot?.pricingModelVersion || "legacy-v1") === "legacy-v1";
  const libraryWeight = clamp((legacySnapshot ? 0.5 : 0.38) + libraryConfidence * 0.2, 0.45, 0.7);
  const fairPrice = geometricBlend(base.fairPrice, libraryMedian, libraryWeight);
  const lowThreshold = Math.max(1, Math.min(Number(base.lowThreshold) || libraryLow, libraryLow));
  const highThreshold = Math.max(
    fairPrice,
    Number(base.highThreshold) || 0,
    Math.round(libraryHigh * (legacySnapshot ? 0.94 : 0.86))
  );
  const p10 = Math.max(1, Math.min(Number(base.fairRange?.p10) || lowThreshold, Math.round(libraryLow * 0.68)));
  const p90 = Math.max(
    highThreshold,
    Number(base.fairRange?.p90) || 0,
    Math.round(libraryHigh * (legacySnapshot ? 1.12 : 1.04))
  );

  const price = Math.max(0, Number(row.price) || 0);
  let verdict = "normal";
  if (price < p10) verdict = "underpriced";
  else if (price < lowThreshold) verdict = "cheap";
  else if (price <= highThreshold) verdict = "normal";
  else if (price <= p90) verdict = "overpriced";
  else verdict = "very_overpriced";

  const logSpread = Math.max(Math.log1p(highThreshold) - Math.log1p(lowThreshold), 0.25);
  const robustSigma = Math.max(logSpread / 1.349, 0.08);
  const robustZ = (Math.log1p(price) - Math.log1p(fairPrice)) / robustSigma;
  const disagreement = Math.min(1, Math.abs(Math.log1p(base.fairPrice) - Math.log1p(libraryMedian)) / Math.log(4));
  const confidence = clamp01(Number(base.confidence || 0) * (0.94 - disagreement * 0.14));

  return {
    ...base,
    fairPrice,
    lowThreshold,
    highThreshold,
    fairRange: { low: lowThreshold, median: fairPrice, high: highThreshold, p10, p90 },
    verdict,
    robustZ,
    overpricedScore: clamp01(sigmoid(robustZ - 1.25)),
    underpricedScore: clamp01(sigmoid(-1.25 - robustZ)),
    confidence,
    explanations: [
      ...(base.explanations || []),
      {
        factor: "steam.library-calibration",
        direction: 1,
        weight: 0,
        text: `Старый market snapshot скорректирован независимым диапазоном Steam-библиотеки ${libraryLow.toLocaleString("ru-RU")}–${libraryHigh.toLocaleString("ru-RU")} ₽; источники не складываются, а объединяются в расширенный диапазон.`,
        humanText: `Старый market snapshot скорректирован независимым диапазоном Steam-библиотеки ${libraryLow.toLocaleString("ru-RU")}–${libraryHigh.toLocaleString("ru-RU")} ₽; источники не складываются, а объединяются в расширенный диапазон.`,
      },
    ],
  };
}

function calibrateVirtualCurrencyEvaluation(base, row) {
  if (row.derived_category === "steam") return base;

  const features = objectOrEmpty(row.features);
  const low = positiveNumber(features.virtual_currency_resale_low_rub);
  const median = positiveNumber(features.virtual_currency_resale_median_rub);
  const high = positiveNumber(features.virtual_currency_resale_high_rub);
  const confidence = clamp01(numberOrNull(features.virtual_currency_confidence) || 0);
  const replacementUsd = positiveNumber(features.virtual_currency_replacement_usd);
  const currencyCode = String(features.virtual_currency_code || "").trim();

  if (!low || !median || !high || confidence < 0.4 || !replacementUsd) return base;

  const category = String(row.derived_category || "");
  const weight = category === "valorant"
    ? clamp(0.64 + confidence * 0.18, 0.68, 0.82)
    : clamp(0.48 + confidence * 0.18, 0.52, 0.7);
  const fairPrice = geometricBlend(base.fairPrice, median, weight);
  const lowThreshold = Math.max(
    1,
    Math.round(Math.max(Number(base.lowThreshold) || 0, low * (category === "valorant" ? 0.72 : 0.68)))
  );
  const highThreshold = Math.max(
    fairPrice,
    Math.round(Math.max(Number(base.highThreshold) || 0, high * (category === "valorant" ? 0.86 : 0.82)))
  );
  const p10 = Math.max(1, Math.round(Math.max(Number(base.fairRange?.p10) || 0, low * 0.52)));
  const p90 = Math.max(highThreshold, Math.round(Math.max(Number(base.fairRange?.p90) || 0, high * 1.08)));

  const price = Math.max(0, Number(row.price) || 0);
  let verdict = "normal";
  if (price < p10) verdict = "underpriced";
  else if (price < lowThreshold) verdict = "cheap";
  else if (price <= highThreshold) verdict = "normal";
  else if (price <= p90) verdict = "overpriced";
  else verdict = "very_overpriced";

  const logSpread = Math.max(Math.log1p(highThreshold) - Math.log1p(lowThreshold), 0.25);
  const robustSigma = Math.max(logSpread / 1.349, 0.08);
  const robustZ = (Math.log1p(price) - Math.log1p(fairPrice)) / robustSigma;
  const disagreement = Math.min(1, Math.abs(Math.log1p(base.fairPrice) - Math.log1p(median)) / Math.log(6));
  const adjustedConfidence = clamp01(Number(base.confidence || 0) * (0.88 - disagreement * 0.12) + confidence * 0.18);

  return {
    ...base,
    fairPrice,
    lowThreshold,
    highThreshold,
    fairRange: { low: lowThreshold, median: fairPrice, high: highThreshold, p10, p90 },
    verdict,
    robustZ,
    overpricedScore: clamp01(sigmoid(robustZ - 1.25)),
    underpricedScore: clamp01(sigmoid(-1.25 - robustZ)),
    confidence: adjustedConfidence,
    explanations: [
      ...(base.explanations || []),
      {
        factor: "virtual-currency.calibration",
        direction: 1,
        weight: 0,
        text: `${currencyCode || "Внутриигровая валюта"}: примерная стоимость пополнения ~$${Math.round(replacementUsd).toLocaleString("ru-RU")}; для вторичного рынка учтён только переносимый диапазон ${Math.round(low).toLocaleString("ru-RU")}–${Math.round(high).toLocaleString("ru-RU")} ₽.`,
        humanText: `${currencyCode || "Внутриигровая валюта"}: примерная стоимость пополнения ~$${Math.round(replacementUsd).toLocaleString("ru-RU")}; для вторичного рынка учтён только переносимый диапазон ${Math.round(low).toLocaleString("ru-RU")}–${Math.round(high).toLocaleString("ru-RU")} ₽.`,
      },
    ],
  };
}

function calibrateCategoryValueEvaluation(base, row) {
  const features = objectOrEmpty(row.features);
  const low = positiveNumber(features.category_value_resale_low_rub);
  const median = positiveNumber(features.category_value_resale_median_rub);
  const high = positiveNumber(features.category_value_resale_high_rub);
  const confidence = clamp01(numberOrNull(features.category_value_confidence) || 0);
  const replacementUsd = positiveNumber(features.category_value_replacement_usd);
  const kind = String(features.category_value_kind || "").trim();
  if (!low || !median || !high || confidence < 0.45) return base;

  const category = String(row.derived_category || "");
  const baseFair = positiveNumber(base.fairPrice) || median;
  const ratio = Math.max(baseFair, median) / Math.max(1, Math.min(baseFair, median));
  const baseOutlier = ratio >= 8;
  const categoryWeight = {
    discord: 0.72,
    tiktok: 0.86,
    supercell: 0.84,
    roblox: 0.88,
  }[category] || 0.74;
  const weight = clamp(categoryWeight + confidence * 0.08 + (baseOutlier ? 0.06 : 0), 0.7, 0.94);
  const fairPrice = geometricBlend(baseFair, median, weight);

  const lowThreshold = Math.max(
    1,
    Math.round(baseOutlier ? low * 0.72 : Math.max(Number(base.lowThreshold) || 0, low * 0.72))
  );
  const highThreshold = Math.max(
    fairPrice,
    Math.round(baseOutlier ? high * 0.92 : Math.max(Number(base.highThreshold) || 0, high * 0.92))
  );
  const p10 = Math.max(1, Math.round(baseOutlier ? low * 0.5 : Math.max(Number(base.fairRange?.p10) || 0, low * 0.5)));
  const p90 = Math.max(highThreshold, Math.round(baseOutlier ? high * 1.12 : Math.max(Number(base.fairRange?.p90) || 0, high * 1.12)));

  const price = Math.max(0, Number(row.price) || 0);
  let verdict = "normal";
  if (price < p10) verdict = "underpriced";
  else if (price < lowThreshold) verdict = "cheap";
  else if (price <= highThreshold) verdict = "normal";
  else if (price <= p90) verdict = "overpriced";
  else verdict = "very_overpriced";

  const logSpread = Math.max(Math.log1p(highThreshold) - Math.log1p(lowThreshold), 0.25);
  const robustSigma = Math.max(logSpread / 1.349, 0.08);
  const robustZ = (Math.log1p(price) - Math.log1p(fairPrice)) / robustSigma;
  const adjustedConfidence = clamp01(Number(base.confidence || 0) * 0.55 + confidence * 0.45);

  return {
    ...base,
    fairPrice,
    lowThreshold,
    highThreshold,
    fairRange: { low: lowThreshold, median: fairPrice, high: highThreshold, p10, p90 },
    verdict,
    robustZ,
    overpricedScore: clamp01(sigmoid(robustZ - 1.25)),
    underpricedScore: clamp01(sigmoid(-1.25 - robustZ)),
    confidence: adjustedConfidence,
    explanations: [
      ...(base.explanations || []),
      {
        factor: "category-value.calibration",
        direction: 1,
        weight: 0,
        text: `${kind || "Характеристики аккаунта"}: ориентир вторичного рынка ${Math.round(low).toLocaleString("ru-RU")}–${Math.round(high).toLocaleString("ru-RU")} ₽${replacementUsd ? ` при исходной стоимости около $${Math.round(replacementUsd).toLocaleString("ru-RU")}` : ""}.`,
        humanText: `${kind || "Характеристики аккаунта"}: ориентир вторичного рынка ${Math.round(low).toLocaleString("ru-RU")}–${Math.round(high).toLocaleString("ru-RU")} ₽${replacementUsd ? ` при исходной стоимости около $${Math.round(replacementUsd).toLocaleString("ru-RU")}` : ""}.`,
      },
    ],
  };
}

function priceStage(label, before, after, kind, details = []) {
  const start = Math.max(0, Math.round(Number(before) || 0));
  const end = Math.max(0, Math.round(Number(after) || 0));
  return {
    label,
    kind,
    beforeRub: start,
    afterRub: end,
    deltaRub: end - start,
    details: details.filter(Boolean).slice(0, 3),
  };
}

function buildPriceBreakdown(marketResult, steamResult, currencyResult, categoryResult) {
  const basePrice = Math.max(0, Math.round(Number(marketResult.baseFairPrice) || Number(marketResult.fairPrice) || 0));
  const stages = [];
  const adjustmentDetails = (marketResult.adjustmentBreakdown || [])
    .slice()
    .sort((a, b) => Math.abs(Number(b.deltaRub) || 0) - Math.abs(Number(a.deltaRub) || 0))
    .map((item) => item.text);

  if (Math.abs(Number(marketResult.fairPrice) - basePrice) >= 1) {
    stages.push(priceStage("Особенности аккаунта", basePrice, marketResult.fairPrice, "adjustments", adjustmentDetails));
  }
  if (Math.abs(Number(steamResult.fairPrice) - Number(marketResult.fairPrice)) >= 1) {
    stages.push(priceStage("Steam-библиотека", marketResult.fairPrice, steamResult.fairPrice, "steam"));
  }
  if (Math.abs(Number(currencyResult.fairPrice) - Number(steamResult.fairPrice)) >= 1) {
    stages.push(priceStage("Внутриигровая валюта", steamResult.fairPrice, currencyResult.fairPrice, "virtual-currency"));
  }
  if (Math.abs(Number(categoryResult.fairPrice) - Number(currencyResult.fairPrice)) >= 1) {
    stages.push(priceStage("Инвентарь и прогресс", currencyResult.fairPrice, categoryResult.fairPrice, "category-value"));
  }

  return {
    basePrice,
    finalPrice: Math.max(0, Math.round(Number(categoryResult.fairPrice) || 0)),
    stages,
  };
}


function reliabilityReason(code, severity, text) {
  return { code, severity, text };
}

function maxIndependentConfidence(features) {
  return Math.max(
    clamp01(numberOrNull(features.steam_library_confidence) || 0),
    clamp01(numberOrNull(features.virtual_currency_confidence) || 0),
    clamp01(numberOrNull(features.category_value_confidence) || 0)
  );
}

function hasIndependentValueEvidence(features) {
  return [
    features.steam_library_resale_median,
    features.virtual_currency_resale_median_rub,
    features.category_value_resale_median_rub,
  ].some((value) => positiveNumber(value));
}

export function assessEvaluationReliability({ row, stats, result, breakdown }) {
  const reasons = [];
  const activeN = Math.max(0, Math.round(Number(stats?.activeN ?? stats?.n) || 0));
  const soldN = Math.max(0, Math.round(Number(stats?.soldN) || 0));
  const totalN = activeN + soldN || Math.max(0, Math.round(Number(stats?.n) || 0));
  const confidence = clamp01(Number(result?.confidence) || 0);
  const fairPrice = positiveNumber(result?.fairPrice) || 0;
  const low = positiveNumber(result?.fairRange?.low ?? result?.lowThreshold) || 0;
  const high = positiveNumber(result?.fairRange?.high ?? result?.highThreshold) || 0;
  const listingPrice = positiveNumber(row?.price) || 0;
  const basePrice = positiveNumber(breakdown?.basePrice) || fairPrice;
  const features = objectOrEmpty(row?.features);
  const independentConfidence = maxIndependentConfidence(features);
  const independentEvidence = hasIndependentValueEvidence(features);
  const strongIndependentEvidence = independentEvidence && independentConfidence >= 0.62;
  const rangeRatio = low > 0 && high > 0 ? high / low : Number.POSITIVE_INFINITY;
  const listingGapRatio = listingPrice > 0 && fairPrice > 0
    ? Math.max(listingPrice, fairPrice) / Math.max(1, Math.min(listingPrice, fairPrice))
    : Number.POSITIVE_INFINITY;
  const baseGapRatio = basePrice > 0 && fairPrice > 0
    ? Math.max(basePrice, fairPrice) / Math.max(1, Math.min(basePrice, fairPrice))
    : 1;
  const stageDeltas = (breakdown?.stages || []).map((stage) => Math.abs(Number(stage?.deltaRub) || 0));
  const dominantStageShare = stageDeltas.length && fairPrice > 0
    ? Math.max(...stageDeltas) / Math.max(1, fairPrice)
    : 0;

  if (row?.category_source === "unknown" || row?.derived_category === "other") {
    reasons.push(reliabilityReason("category_unknown", "critical", "Категория лота не подтверждена."));
  } else if (row?.category_source === "inferred") {
    reasons.push(reliabilityReason("category_inferred", "warning", "Категория определена только по косвенным признакам страницы."));
  }

  if (!fairPrice || !low || !high || low > fairPrice || fairPrice > high) {
    reasons.push(reliabilityReason("range_invalid", "critical", "Расчёт вернул некорректный ценовой диапазон."));
  }
  if (totalN < 5 && !strongIndependentEvidence) {
    reasons.push(reliabilityReason("market_sample_tiny", "critical", "Подходящих рыночных примеров слишком мало."));
  } else if (totalN < 20 && !strongIndependentEvidence) {
    reasons.push(reliabilityReason("market_sample_small", "warning", "Рыночная выборка слишком мала для уверенного вывода."));
  }
  if (confidence < 0.28) {
    reasons.push(reliabilityReason("confidence_critical", "critical", "Согласованность и полнота данных слишком низкие."));
  } else if (confidence < 0.5) {
    reasons.push(reliabilityReason("confidence_low", "warning", "У оценки ограниченная уверенность."));
  }
  if (rangeRatio > 20) {
    reasons.push(reliabilityReason("range_extreme", "critical", "Расчётный диапазон слишком широкий и нестабильный."));
  } else if (rangeRatio > 8) {
    reasons.push(reliabilityReason("range_wide", "warning", "Разброс цен сопоставимых лотов очень велик."));
  }
  if (listingGapRatio > 20 && !strongIndependentEvidence && (soldN < 5 || confidence < 0.62)) {
    reasons.push(reliabilityReason("listing_gap_extreme", "critical", "Ориентир отличается от цены лота более чем в 20 раз без достаточного независимого подтверждения."));
  } else if (listingGapRatio > 8 && !strongIndependentEvidence) {
    reasons.push(reliabilityReason("listing_gap_large", "warning", "Цена лота и расчётный ориентир расходятся более чем в восемь раз."));
  }
  if (baseGapRatio > 12 && independentConfidence < 0.6) {
    reasons.push(reliabilityReason("calibration_jump_extreme", "critical", "Дополнительная калибровка слишком сильно изменила рыночную базу."));
  } else if (baseGapRatio > 6 && independentConfidence < 0.72) {
    reasons.push(reliabilityReason("calibration_jump_large", "warning", "Дополнительные признаки сильно изменили рыночную базу."));
  }
  if (dominantStageShare > 0.9 && independentConfidence < 0.62) {
    reasons.push(reliabilityReason("single_factor_dominates", "warning", "Почти вся оценка зависит от одного неподтверждённого признака."));
  }
  if (soldN === 0) {
    reasons.push(reliabilityReason("no_sold_evidence", "info", "В этой выборке пока нет подтверждённых фактических продаж."));
  }

  const hasCritical = reasons.some((reason) => reason.severity === "critical");
  const warningCount = reasons.filter((reason) => reason.severity === "warning").length;
  const status = hasCritical
    ? "insufficient"
    : warningCount > 0 || confidence < 0.58
      ? "limited"
      : "reliable";

  const sampleScore = clamp01(Math.log1p(totalN) / Math.log1p(100));
  const categoryScore = row?.category_source === "explicit" ? 1 : row?.category_source === "inferred" ? 0.55 : 0;
  const soldScore = soldN > 0 ? clamp01(Math.log1p(soldN) / Math.log1p(30)) : 0;
  const independentScore = strongIndependentEvidence ? independentConfidence : independentConfidence * 0.5;
  const score = clamp01(confidence * 0.5 + sampleScore * 0.22 + categoryScore * 0.12 + soldScore * 0.08 + independentScore * 0.08);

  return {
    status,
    score: Number(score.toFixed(4)),
    showEstimate: status !== "insufficient",
    showVerdict: status === "reliable",
    reasons,
    diagnostics: {
      totalMarketExamples: totalN,
      activeListings: activeN,
      soldListings: soldN,
      rangeRatio: Number.isFinite(rangeRatio) ? Number(rangeRatio.toFixed(3)) : null,
      listingGapRatio: Number.isFinite(listingGapRatio) ? Number(listingGapRatio.toFixed(3)) : null,
      baseGapRatio: Number.isFinite(baseGapRatio) ? Number(baseGapRatio.toFixed(3)) : null,
      dominantStageShare: Number(dominantStageShare.toFixed(3)),
      independentConfidence: Number(independentConfidence.toFixed(3)),
      categorySource: row?.category_source || "unknown",
    },
  };
}

function mapEvaluation(row, stats, snapshot) {
  const compatibilityAdjustment = row.pricing_model_version === "legacy-v1"
    ? [{
        factor: "market.snapshot-compatibility",
        weight: 0,
        humanText: "Bundled snapshot использует старую шкалу content bucket. Для выбора сравнимых лотов применён совместимый legacy-transform; после пересборки snapshot будет использовать Steam library v2 напрямую.",
      }]
    : [];
  const marketResult = evaluatePriceRange(
    Number(row.price),
    stats,
    [...buildAdjustments(row, stats), ...compatibilityAdjustment]
  );
  const steamCalibrated = calibrateSteamLibraryEvaluation(marketResult, row, snapshot);
  const currencyCalibrated = calibrateVirtualCurrencyEvaluation(steamCalibrated, row);
  const result = calibrateCategoryValueEvaluation(currencyCalibrated, row);
  const breakdown = buildPriceBreakdown(marketResult, steamCalibrated, currencyCalibrated, result);
  const confidence = row.pricing_model_version === "legacy-v1"
    ? Number((result.confidence * 0.88).toFixed(4))
    : result.confidence;
  const reliability = assessEvaluationReliability({
    row,
    stats,
    result: { ...result, confidence },
    breakdown,
  });

  return {
    itemId: String(row.item_id),
    item: {
      category: row.derived_category,
      categorySource: row.category_source,
      origin: row.norm_origin,
      segmentKey: row.segment_key,
      price: numberOrNull(row.price),
      contentValue: numberOrNull(row.content_value),
      accountAgeDays: numberOrNull(row.account_age_days),
      lastActivityGapDays: numberOrNull(row.last_activity_gap_days),
      sellerTrust: numberOrNull(row.seller_trust),
      guarantee: Boolean(row.guarantee_flag),
      riskFlags: row.risk_flags ?? {},
      features: row.features ?? {},
    },
    evaluation: {
      fairPrice: result.fairPrice,
      lowThreshold: result.lowThreshold,
      highThreshold: result.highThreshold,
      fairRange: result.fairRange,
      verdict: result.verdict,
      robustZ: result.robustZ,
      overpricedScore: result.overpricedScore,
      underpricedScore: result.underpricedScore,
      confidence,
      reliability,
      publicVerdict: reliability.showVerdict ? result.verdict : reliability.status,
      bucketKey: result.bucketKey,
      bucketSize: result.bucketSize,
      marketEvidence: {
        activeListings: Math.max(0, Math.round(Number(stats.activeN) || 0)),
        soldListings: Math.max(0, Math.round(Number(stats.soldN) || 0)),
        soldWeight: clamp01(Number(stats.soldWeight) || 0),
        medianTimeToSaleHours: numberOrNull(stats.medianTimeToSaleHours),
        kind: stats.evidenceKind || "active",
      },
      breakdown,
      evaluatedAt: new Date().toISOString(),
    },
    explanations: result.explanations,
    source: "snapshot",
    snapshot: {
      generatedAt: snapshot.generatedAt,
      statsRows: snapshot.stats.length,
      soldStatsRows: Array.isArray(snapshot.soldStats) ? snapshot.soldStats.length : 0,
      version: snapshot.version,
      pricingModelVersion: snapshot.pricingModelVersion || "legacy-v1",
      compatibilityMode: row.pricing_model_version === "legacy-v1",
    },
  };
}

export async function evaluateFromSnapshot(payload) {
  try {
    const snapshot = await loadSnapshot();
    if (!isUsableSnapshot(snapshot)) {
      return { ok: false, status: 404, data: { ok: false, errors: ["snapshot_missing"] } };
    }

    const row = normalizeSnapshotItem(payload, snapshot);
    const stats = pickStats(row, snapshot);
    if (!stats) {
      return {
        ok: false,
        status: 404,
        data: {
          ok: false,
          errors: ["snapshot_stats_not_found"],
          item: {
            category: row.derived_category,
            origin: row.norm_origin,
            segmentKey: row.segment_key,
            price: row.price,
          },
        },
      };
    }

    return { ok: true, status: 200, data: { ok: true, data: mapEvaluation(row, stats, snapshot) } };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      data: {
        ok: false,
        errors: [String(error?.message || error)],
      },
    };
  }
}
