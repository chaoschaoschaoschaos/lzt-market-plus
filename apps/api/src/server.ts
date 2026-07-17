import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { URL } from "node:url";
import { Client } from "pg";
import { evaluatePrice, evaluateSteamLibrary } from "@lzt-market-plus/pricing-core";

const host = process.env.API_HOST ?? "127.0.0.1";
const configuredPort = Number(process.env.API_PORT ?? 8787);
const port =
  Number.isInteger(configuredPort) && configuredPort >= 0 && configuredPort <= 65_535
    ? configuredPort
    : 8787;
const databaseUrl = process.env.DATABASE_URL ?? "postgres://lzt:lzt@127.0.0.1:5432/lzt_market_plus";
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

let clientPromise: Promise<Client> | undefined;

interface ApiError extends Error {
  statusCode?: number;
}

interface PriceAdjustment {
  factor: string;
  weight: number;
  humanText: string;
}

interface PriceBucketStats {
  bucketKey: string;
  n: number;
  medianLog: number;
  madLog: number;
  q10Log?: number | null;
  q25Log?: number | null;
  q75Log?: number | null;
  q90Log?: number | null;
  activeN?: number;
  soldN?: number;
  soldWeight?: number;
  medianTimeToSaleHours?: number | null;
  evidenceKind?: "active" | "sold" | "active+sold";
}

function httpError(statusCode: number, message: string): ApiError {
  const error = new Error(message) as ApiError;
  error.statusCode = statusCode;
  return error;
}

function numberOrNull(value: unknown): number | null {
  if (value == null || (typeof value === "string" && value.trim() === "")) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function positiveNumber(value: unknown): number | null {
  const number = numberOrNull(value);
  return number != null && number > 0 ? number : null;
}

function objectOrEmpty(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function toDateFromUnix(value: unknown): Date | null {
  const numeric = Number(value || 0);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  return new Date(numeric * 1000);
}

function daysBetween(later: Date | null, earlier: Date | null): number | null {
  if (!later || !earlier) return null;
  return Math.max(0, Math.floor((later.getTime() - earlier.getTime()) / 86_400_000));
}

function intParam(url: URL, name: string, fallback: number, max: number): number {
  const parsed = Number(url.searchParams.get(name) ?? fallback);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(Math.floor(parsed), max);
}

function optionalNumberParam(url: URL, name: string): number | null {
  const raw = url.searchParams.get(name);
  if (raw == null || raw.trim() === "") return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) throw httpError(400, `invalid_${name}`);
  return parsed;
}

function headers(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "access-control-allow-headers": "content-type",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-origin": "*",
    "content-type": "application/json; charset=utf-8",
    ...extra,
  };
}

function sendJson(response: ServerResponse, statusCode: number, payload: unknown): void {
  response.writeHead(statusCode, headers());
  response.end(JSON.stringify(payload));
}

async function readJsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 2_000_000) throw httpError(413, "payload_too_large");
    chunks.push(buffer);
  }

  if (!chunks.length) return {};

  try {
    return objectOrEmpty(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  } catch {
    throw httpError(400, "invalid_json");
  }
}

async function getClient(): Promise<Client> {
  clientPromise ??= (async () => {
    const client = new Client({ connectionString: databaseUrl });
    await client.connect();
    return client;
  })().catch((error) => {
    clientPromise = undefined;
    throw error;
  });

  return clientPromise;
}

function mapEvaluationRow(row: Record<string, unknown>) {
  return {
    itemId: String(row.item_id),
    item: {
      category: row.derived_category,
      origin: row.norm_origin,
      segmentKey: row.segment_key,
      price: numberOrNull(row.price),
      contentValue: numberOrNull(row.content_value),
      accountAgeDays: numberOrNull(row.account_age_days),
      sellerTrust: numberOrNull(row.seller_trust),
      guarantee: Boolean(row.guarantee_flag),
      riskFlags: row.risk_flags ?? {},
      features: row.features ?? {},
    },
    evaluation: row.verdict
      ? {
          fairPrice: numberOrNull(row.fair_price),
          lowThreshold: numberOrNull(row.low_threshold),
          highThreshold: numberOrNull(row.high_threshold),
          fairRange: {
            low: numberOrNull(row.low_threshold),
            median: numberOrNull(row.fair_price),
            high: numberOrNull(row.high_threshold),
            p10: numberOrNull(row.outer_low_threshold) ?? numberOrNull(row.low_threshold),
            p90: numberOrNull(row.outer_high_threshold) ?? numberOrNull(row.high_threshold),
          },
          verdict: row.verdict,
          overpricedScore: numberOrNull(row.overpriced_score),
          underpricedScore: numberOrNull(row.underpriced_score),
          confidence: numberOrNull(row.confidence),
          bucketKey: row.bucket_key,
          bucketSize: numberOrNull(row.bucket_n),
          evaluatedAt: row.evaluated_at,
        }
      : null,
  };
}

function normalizeText(value: unknown): string {
  return String(value || "").trim().toLowerCase();
}

function slugCategory(value: unknown): string {
  const text = normalizeText(value);
  const raw = text
    .replace(/&/g, "and")
    .replace(/[^a-z0-9а-яё]+/gi, "-")
    .replace(/^-+|-+$/g, "");

  const aliases: Record<string, string> = {
    "steam": "steam",
    "telegram": "telegram",
    "fortnite": "fortnite",
    "riot": "riot",
    "valorant": "valorant",
    "league-of-legends": "league-of-legends",
    "league-of-legends-lol": "league-of-legends",
    "ea": "ea",
    "origin": "ea",
    "ubisoft": "ubisoft",
    "uplay": "ubisoft",
    "minecraft": "minecraft",
    "supercell": "supercell",
    "roblox": "roblox",
    "world-of-tanks": "world-of-tanks",
    "wot": "world-of-tanks",
    "wot-blitz": "wot-blitz",
    "epic-games": "epic-games",
    "epicgames": "epic-games",
    "discord": "discord",
    "tiktok": "tiktok",
    "instagram": "instagram",
    "battlenet": "battlenet",
    "battle-net": "battlenet",
    "mihoyo": "mihoyo",
    "vpn": "vpn",
    "warface": "warface",
    "hytale": "hytale",
    "tarkov": "tarkov",
    "gifts": "gifts",
    "rockstar": "rockstar",
    "llms": "llms",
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

function originBase(value: unknown): string {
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
  ) return "retrieve";
  if (raw === "personal" || raw.includes("personal")) return "personal";
  if (raw === "dummy") return "dummy";

  return "unknown";
}

function normalizeOrigin(itemOrigin: unknown, resaleItemOrigin: unknown): string {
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

function hasMeaningfulValue(item: Record<string, unknown>, key: string): boolean {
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

function deriveCategory(category: string, item: Record<string, unknown>): string {
  const normalized = category.toLowerCase();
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

  if (normalized === "steam" || steamSignals.some((key) => hasMeaningfulValue(item, key)) || Boolean(item.hasCs2 || item.hasDota2 || item.hasRust)) {
    return "steam";
  }

  if (normalized === "riot" || normalized === "valorant" || normalized === "league-of-legends") {
    if (normalized === "valorant" || valorantSignals.some((key) => hasMeaningfulValue(item, key))) return "valorant";
    if (normalized === "league-of-legends" || lolSignals.some((key) => hasMeaningfulValue(item, key))) return "league-of-legends";
    return "riot";
  }

  return normalized;
}

function getItemId(item: Record<string, unknown>): string | null {
  const itemId = item.item_id ?? item.itemId ?? item.id;
  return itemId == null || itemId === "" ? null : String(itemId);
}

function getCategory(item: Record<string, unknown>): string {
  return slugCategory(item.category_hint ?? item.categoryHint ?? item.category_path ?? item.category ?? item.category_title ?? item.categoryTitle ?? item.type);
}

function getPrice(item: Record<string, unknown>): number | null {
  return positiveNumber(item.rub_price ?? item.priceWithSellerFee ?? item.price_with_seller_fee ?? item.price);
}

function getSellerTrust(item: Record<string, unknown>): number {
  const seller = objectOrEmpty(item.seller);
  const sold = numberOrNull(seller.sold_items_count) || 0;
  const restore = numberOrNull(seller.restore_percents) || 0;
  const bannedPenalty = Number(seller.is_banned || 0) ? -2 : 0;

  return Number((Math.log1p(sold) + restore / 25 + bannedPenalty).toFixed(4));
}

function truthyFlag(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) && value > 0;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    return normalized !== "" && normalized !== "0" && normalized !== "false" && normalized !== "no" && normalized !== "none";
  }
  return false;
}

function textHasCs2Prime(text: unknown): boolean {
  const normalized = normalizeText(text);
  if (!normalized) return false;
  if (/(без|нет|no|without|non)[\s-]*(cs\s*2|cs2|кс\s*2|кс)?[\s-]*(prime|прайм)/i.test(normalized)) return false;
  if (/(cs\s*2|cs2|кс\s*2|кс|counter[\s-]*strike).{0,40}(без|нет|no|without|non)[\s-]*(prime|прайм)/i.test(normalized)) return false;
  return /(cs\s*2|cs2|кс\s*2|кс|counter[\s-]*strike).{0,24}(prime|прайм)|(prime|прайм).{0,24}(cs\s*2|cs2|кс\s*2|кс)/i.test(normalized);
}

function getItemSearchText(item: Record<string, unknown>): string {
  return `${String(item.title || "")} ${String(item.title_en || "")} ${String(item.description || "")}`;
}

function getSteamFullGamesList(item: Record<string, unknown>): Record<string, unknown> {
  const fullGames = objectOrEmpty(item.steam_full_games ?? item.steamFullGames);
  return objectOrEmpty(fullGames.list);
}

function getSteamFullGame(item: Record<string, unknown>, appId: number): Record<string, unknown> {
  const list = getSteamFullGamesList(item);
  return objectOrEmpty(list[String(appId)] ?? list[appId]);
}

function steamFullGamesHasCs2Prime(item: Record<string, unknown>): boolean {
  const cs2 = getSteamFullGame(item, 730);
  if (!Object.keys(cs2).length) return false;
  const title = normalizeText(`${String(cs2.abbr || "")} ${String(cs2.title || "")} ${String(cs2.url || "")}`);
  return Number(cs2.is_paid || 0) > 0 || textHasCs2Prime(title);
}

function textHasPrimeOnly(text: unknown): boolean {
  return /\bprime\b|прайм/i.test(normalizeText(text));
}

function textHasCs2Context(text: unknown): boolean {
  return /(cs\s*2|cs2|кс\s*2|кс|counter[\s-]*strike)/i.test(normalizeText(text));
}

function textHasRustContext(text: unknown): boolean {
  return /\brust\b|раст/i.test(normalizeText(text));
}

function hasCs2Prime(item: Record<string, unknown>): boolean {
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

function firstPositiveField(item: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const number = positiveNumber(item[key]);
    if (number != null) return number;
  }
  return null;
}

function parseLocalizedNumber(value: unknown): number | null {
  const text = String(value || "")
    .replace(/\s+/g, "")
    .replace(",", ".");
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function getSteamCs2Hours(item: Record<string, unknown>): number | null {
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

function getSteamCs2Medals(item: Record<string, unknown>): number | null {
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

function getSteamTitleHours(item: Record<string, unknown>): number | null {
  const text = normalizeText(getItemSearchText(item));
  const match = text.match(/(\d[\d\s.,]*)\s*(?:ч|час(?:а|ов)?|h|hr|hrs)(?=\s|$|["'()+-])/i);
  const parsed = match ? parseLocalizedNumber(match[1]) : null;
  return parsed != null && parsed > 0 && parsed <= 100_000 ? parsed : null;
}

function getSteamTitleSkinCount(item: Record<string, unknown>): number | null {
  const text = normalizeText(getItemSearchText(item));
  const match = text.match(/(\d{1,4})\s*(?:скин(?:ов|а)?|skins?)/i);
  const parsed = match ? parseLocalizedNumber(match[1]) : null;
  return parsed != null && parsed > 0 && parsed <= 10_000 ? parsed : null;
}

function getSteamRustHours(item: Record<string, unknown>): number | null {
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

function getSteamRustSkinCount(item: Record<string, unknown>): number | null {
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

function hasSteamRust(item: Record<string, unknown>): boolean {
  return truthyFlag(item.hasRust) || Object.keys(getSteamFullGame(item, RUST_APP_ID)).length > 0 || textHasRustContext(getItemSearchText(item));
}

function hasTextFlag(item: Record<string, unknown>, pattern: RegExp): boolean {
  return pattern.test(normalizeText(getItemSearchText(item)));
}

function hasRustStatsSignal(item: Record<string, unknown>): boolean {
  if (!hasSteamRust(item)) return false;
  const text = normalizeText(getItemSearchText(item));
  return /\brust\s+stats?\b|\bstats?\s+rust\b|раст[^\n|]{0,32}стат(?:а|ы|истика)?|стат(?:а|ы|истика)?[^\n|]{0,32}раст/i.test(text);
}

function getSteamCs2HoursValue(hours: number | null): number {
  if (hours == null || hours < 50) return 0;
  if (hours < 200) return Math.round(hours * 1.2);
  return Math.min(CS2_HOURS_CONTENT_CAP, Math.round(240 + Math.log1p(hours - 200) * 95));
}

function getSteamCs2MedalsValue(medals: number | null): number {
  if (medals == null || medals <= 0) return 0;
  return Math.min(CS2_MEDAL_CONTENT_CAP, Math.round(medals * CS2_MEDAL_CONTENT_VALUE));
}

function getSteamTitleHoursValue(hours: number | null): number {
  if (hours == null || hours < 50) return 0;
  if (hours < 200) return Math.round(hours * 0.8);
  return Math.min(STEAM_TITLE_HOURS_CONTENT_CAP, Math.round(160 + Math.log1p(hours - 200) * 55));
}

function getSteamTitleSkinValue(skins: number | null): number {
  if (skins == null || skins <= 0) return 0;
  return Math.min(STEAM_TITLE_SKIN_CONTENT_CAP, Math.round(skins * STEAM_TITLE_SKIN_CONTENT_VALUE));
}

function getSteamRustHoursValue(hours: number | null): number {
  if (hours == null || hours < 100) return 0;
  if (hours < 500) return Math.round(hours * 2);
  return Math.min(RUST_HOURS_CONTENT_CAP, Math.round(1000 + Math.log1p(hours - 500) * 780));
}

function getSteamRustSkinValue(skins: number | null): number {
  if (skins == null || skins <= 0) return 0;
  return Math.min(RUST_SKIN_CONTENT_CAP, Math.round(skins * RUST_SKIN_CONTENT_VALUE));
}

function hasFarmRisk(row: Record<string, unknown>, features: Record<string, unknown>): boolean {
  const text = normalizeText(features.title);
  const origin = normalizeText(row.norm_origin);
  return /ферм|farm/.test(text) || origin === "brute" || origin === "resale_brute";
}

function getContentValue(category: string, item: Record<string, unknown>): number | null {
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

  if (category === "valorant") return numberOrNull(item.riot_valorant_inventory_value);

  return null;
}

function buildRiskFlags(category: string, item: Record<string, unknown>): Record<string, unknown> {
  const flags: Record<string, unknown> = {};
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

function pickFeatures(category: string, item: Record<string, unknown>): Record<string, unknown> {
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

  return common;
}

function pickTelegramFeatures(item: Record<string, unknown>, common: Record<string, unknown>): Record<string, unknown> {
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

function normalizeLiveItem(payload: Record<string, unknown>) {
  const item = objectOrEmpty(payload.item ?? payload.raw ?? payload);
  const itemId = getItemId(item) || "0";
  const category = deriveCategory(getCategory(item), item);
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
  if (price == null) throw httpError(400, "item_price_missing");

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
    item_id: itemId,
    derived_category: category,
    norm_origin: normOrigin,
    segment_key: `${category}|${normOrigin}`,
    price,
    content_value: getContentValue(category, item),
    account_age_days: daysBetween(fetchedAt, registerAt),
    last_activity_gap_days: daysBetween(fetchedAt, lastActivityAt),
    guarantee_flag: guaranteeDuration > 86_400 ? 1 : 0,
    risk_flags: buildRiskFlags(category, item),
    seller_trust: getSellerTrust(item),
    features: pickFeatures(category, item),
  };
}

function bucketNumber(value: unknown, buckets: Array<{ max: number; label: string }>): string {
  const number = numberOrNull(value);
  if (number == null) return "unknown";
  for (const bucket of buckets) {
    if (number <= bucket.max) return bucket.label;
  }
  return buckets[buckets.length - 1]?.label || "unknown";
}

function contentBucketKey(value: unknown): string {
  return bucketNumber(value, [
    { max: 0, label: "content:0" },
    { max: 100, label: "content:1-100" },
    { max: 500, label: "content:101-500" },
    { max: 1500, label: "content:501-1500" },
    { max: 5000, label: "content:1501-5000" },
    { max: Number.POSITIVE_INFINITY, label: "content:5001+" },
  ]);
}

function rustHoursBucketKey(value: unknown): string {
  return bucketNumber(value, [
    { max: 0, label: "rust-hours:0" },
    { max: 299, label: "rust-hours:1-299" },
    { max: 999, label: "rust-hours:300-999" },
    { max: 2499, label: "rust-hours:1000-2499" },
    { max: 4999, label: "rust-hours:2500-4999" },
    { max: Number.POSITIVE_INFINITY, label: "rust-hours:5000+" },
  ]);
}

function rustSkinsBucketKey(value: unknown): string {
  return bucketNumber(value, [
    { max: 0, label: "rust-skins:0" },
    { max: 19, label: "rust-skins:1-19" },
    { max: 49, label: "rust-skins:20-49" },
    { max: 99, label: "rust-skins:50-99" },
    { max: 199, label: "rust-skins:100-199" },
    { max: Number.POSITIVE_INFINITY, label: "rust-skins:200+" },
  ]);
}

function cs2HoursBucketKey(value: unknown): string {
  return bucketNumber(value, [
    { max: 0, label: "cs2-hours:0" },
    { max: 49, label: "cs2-hours:1-49" },
    { max: 199, label: "cs2-hours:50-199" },
    { max: 499, label: "cs2-hours:200-499" },
    { max: 999, label: "cs2-hours:500-999" },
    { max: Number.POSITIVE_INFINITY, label: "cs2-hours:1000+" },
  ]);
}

function cs2MedalsBucketKey(value: unknown): string {
  return bucketNumber(value, [
    { max: 0, label: "cs2-medals:0" },
    { max: 2, label: "cs2-medals:1-2" },
    { max: 5, label: "cs2-medals:3-5" },
    { max: 9, label: "cs2-medals:6-9" },
    { max: Number.POSITIVE_INFINITY, label: "cs2-medals:10+" },
  ]);
}

function tgActivityBucketKey(value: unknown): string {
  return bucketNumber(value, [
    { max: 0, label: "tg-act:0" },
    { max: 4, label: "tg-act:1-4" },
    { max: 19, label: "tg-act:5-19" },
    { max: Number.POSITIVE_INFINITY, label: "tg-act:20+" },
  ]);
}

function hasPositiveNumber(value: unknown): boolean {
  const number = numberOrNull(value);
  return number != null && number > 0;
}

function buildBucketFallbackKeys(row: Record<string, unknown>): string[] {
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

function isNarrowStatsTooLowForContent(row: Record<string, unknown>, stats: PriceBucketStats, broadContentStats: PriceBucketStats | undefined): boolean {
  if (!broadContentStats || stats.bucketKey === broadContentStats.bucketKey || !stats.bucketKey.includes("|")) return false;
  const contentValue = numberOrNull(row.content_value) || 0;
  if (contentValue < 500 || broadContentStats.n < 100 || stats.n >= 500) return false;
  return stats.medianLog < broadContentStats.medianLog - Math.log(2.25);
}

function statsKey(segmentKey: unknown, bucketKey: unknown): string {
  return `${segmentKey}\u0000${bucketKey}`;
}

function mapStatsRows(rows: Array<Record<string, unknown>>): Map<string, PriceBucketStats> {
  const map = new Map<string, PriceBucketStats>();
  for (const item of rows) {
    map.set(statsKey(item.segment_key, item.bucket_key), {
      bucketKey: String(item.bucket_key),
      n: Number(item.n),
      medianLog: Number(item.median_log),
      madLog: Number(item.mad_log),
      q10Log: numberOrNull(item.q10_log),
      q25Log: numberOrNull(item.q25_log),
      q75Log: numberOrNull(item.q75_log),
      q90Log: numberOrNull(item.q90_log),
      medianTimeToSaleHours: numberOrNull(item.median_time_to_sale_hours),
    });
  }
  return map;
}

function pickStatsFromMap(row: Record<string, unknown>, map: Map<string, PriceBucketStats>): PriceBucketStats | null {
  const bucketKeys = buildBucketFallbackKeys(row);
  const segmentKeys = [String(row.segment_key), `${row.derived_category}|all`];
  for (const segmentKey of segmentKeys) {
    const broadContentStats = map.get(statsKey(segmentKey, contentBucketKey(row.content_value)));
    for (const bucketKey of bucketKeys) {
      const stats = map.get(statsKey(segmentKey, bucketKey));
      if (!stats) continue;
      if (isNarrowStatsTooLowForContent(row, stats, broadContentStats)) continue;
      return stats;
    }
  }
  return null;
}

function blendStats(active: PriceBucketStats | null, sold: PriceBucketStats | null): PriceBucketStats | null {
  if (!sold) return active ? { ...active, activeN: active.n, soldN: 0, soldWeight: 0, evidenceKind: "active" } : null;
  if (!active) return { ...sold, activeN: 0, soldN: sold.n, soldWeight: 1, evidenceKind: "sold" };
  const soldStrength = Math.min(1, Math.log1p(Math.max(0, sold.n)) / Math.log1p(100));
  const soldWeight = Math.min(0.78, Math.max(0.35, 0.35 + soldStrength * 0.4));
  const blend = (left: number | null | undefined, right: number | null | undefined): number | null => {
    if (left == null) return right ?? null;
    if (right == null) return left;
    return left * (1 - soldWeight) + right * soldWeight;
  };
  const medianLog = blend(active.medianLog, sold.medianLog) ?? active.medianLog;
  const q25 = blend(active.q25Log, sold.q25Log);
  const q75 = blend(active.q75Log, sold.q75Log);
  return {
    bucketKey: active.bucketKey,
    n: active.n + sold.n,
    activeN: active.n,
    soldN: sold.n,
    soldWeight,
    evidenceKind: "active+sold",
    medianTimeToSaleHours: sold.medianTimeToSaleHours ?? null,
    medianLog,
    madLog: Math.max(0.08, blend(active.madLog, sold.madLog) ?? active.madLog),
    q10Log: Math.min(blend(active.q10Log, sold.q10Log) ?? medianLog, q25 ?? medianLog),
    q25Log: q25 == null ? null : Math.min(q25, medianLog),
    q75Log: q75 == null ? null : Math.max(q75, medianLog),
    q90Log: Math.max(blend(active.q90Log, sold.q90Log) ?? medianLog, q75 ?? medianLog),
  };
}

async function loadStatsForLiveItem(client: Client, row: Record<string, unknown>): Promise<PriceBucketStats | null> {
  const bucketKeys = buildBucketFallbackKeys(row);
  const segmentKeys = [String(row.segment_key), `${row.derived_category}|all`];
  const activeResult = await client.query(
    `
      SELECT segment_key, bucket_key, n, median_log, q10_log, q25_log, q75_log, q90_log, mad_log
      FROM category_features
      WHERE segment_key = ANY($1::text[])
        AND bucket_key = ANY($2::text[])
        AND n >= 30
    `,
    [segmentKeys, bucketKeys]
  );
  const active = pickStatsFromMap(row, mapStatsRows(activeResult.rows));

  const tableResult = await client.query("SELECT to_regclass('public.sold_category_features') AS name");
  if (!tableResult.rows[0]?.name) return blendStats(active, null);
  const soldResult = await client.query(
    `
      SELECT segment_key, bucket_key, n, median_log, q10_log, q25_log, q75_log, q90_log,
             mad_log, median_time_to_sale_hours
      FROM sold_category_features
      WHERE segment_key = ANY($1::text[])
        AND bucket_key = ANY($2::text[])
        AND n >= 5
    `,
    [segmentKeys, bucketKeys]
  );
  const sold = pickStatsFromMap(row, mapStatsRows(soldResult.rows));
  return blendStats(active, sold);
}

function addAdjustment(adjustments: PriceAdjustment[], factor: string, weight: number, humanText: string): void {
  if (!Number.isFinite(weight)) return;
  adjustments.push({ factor, weight, humanText });
}

function addTelegramAdjustments(
  adjustments: PriceAdjustment[],
  features: Record<string, unknown>,
  riskFlags: Record<string, unknown>
): void {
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

function buildAdjustments(row: Record<string, unknown>, stats: PriceBucketStats): PriceAdjustment[] {
  const features = objectOrEmpty(row.features);
  const riskFlags = objectOrEmpty(row.risk_flags);
  const adjustments: PriceAdjustment[] = [];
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
  if ((stats.soldN || 0) > 0) {
    addAdjustment(adjustments, "market.sold-evidence", 0, `Учтены фактические продажи: ${stats.soldN}; активные предложения: ${stats.activeN || 0}.`);
  }
  if (category === "steam" && (numberOrNull(features.steam_library_effective_retail_rub) || 0) > 0) {
    const retail = Math.round(numberOrNull(features.steam_library_retail_rub) || 0);
    const low = Math.round(numberOrNull(features.steam_library_resale_low) || 0);
    const high = Math.round(numberOrNull(features.steam_library_resale_high) || 0);
    const relevant = Math.round(numberOrNull(features.steam_relevant_game_count) || 0);
    const games = Math.round(numberOrNull(features.steam_game_count) || 0);
    addAdjustment(adjustments, "steam.library-range", 0, `Steam-библиотека: региональная стоимость ${retail.toLocaleString("ru-RU")} ₽; вклад в цену аккаунта ${low.toLocaleString("ru-RU")}–${high.toLocaleString("ru-RU")} ₽ (${relevant}/${games} релевантных игр). Полная цена магазина не складывается с историей покупок.`);
  }

  if (Number(row.guarantee_flag) > 0) addAdjustment(adjustments, "seller.guarantee", 0.04, "Есть гарантия: справедливая цена немного выше.");
  if (sellerTrust != null && sellerTrust >= 6) addAdjustment(adjustments, "seller.trust-high", 0.05, "Сильный продавец по истории продаж и восстановлений.");
  else if (sellerTrust != null && sellerTrust <= 1.5) addAdjustment(adjustments, "seller.trust-low", -0.04, "Слабый продавец: справедливая цена ниже.");
  if (accountAgeDays != null && accountAgeDays >= 365 * 7) addAdjustment(adjustments, "account.old", 0.05, "Старый аккаунт: это обычно повышает ценность.");
  if (contentValue != null && contentValue <= 0 && !cs2Prime && category !== "telegram") {
    addAdjustment(adjustments, "content.empty", -0.08, "Не найдено явной ценности инвентаря/игр: ожидание цены ниже.");
  }
  if (category === "telegram") addTelegramAdjustments(adjustments, features, riskFlags);
  if (category === "steam" && cs2Prime) {
    addAdjustment(adjustments, "steam.cs2-prime", 0.12, "Есть CS2 Prime: для пустого аккаунта это отдельная рыночная ценность.");
    if (hasFarmRisk(row, features)) addAdjustment(adjustments, "risk.cs2-prime-farm", -0.1, "Похоже на ферму/брут: Prime ценен, но риск будущих банов выше.");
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

function mapLiveEvaluation(row: Record<string, unknown>, stats: PriceBucketStats) {
  const result = evaluatePrice({ price: Number(row.price), stats, adjustments: buildAdjustments(row, stats) });

  return {
    itemId: String(row.item_id),
    item: {
      category: row.derived_category,
      origin: row.norm_origin,
      segmentKey: row.segment_key,
      price: numberOrNull(row.price),
      contentValue: numberOrNull(row.content_value),
      accountAgeDays: numberOrNull(row.account_age_days),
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
      confidence: result.confidence,
      bucketKey: result.bucketKey,
      bucketSize: result.bucketSize,
      marketEvidence: {
        activeListings: stats.activeN || 0,
        soldListings: stats.soldN || 0,
        soldWeight: stats.soldWeight || 0,
        medianTimeToSaleHours: stats.medianTimeToSaleHours ?? null,
        kind: stats.evidenceKind || "active",
      },
      breakdown: {
        basePrice: result.baseFairPrice,
        finalPrice: result.fairPrice,
        stages: result.fairPrice !== result.baseFairPrice ? [{
          label: "Особенности аккаунта",
          kind: "adjustments",
          beforeRub: result.baseFairPrice,
          afterRub: result.fairPrice,
          deltaRub: result.fairPrice - result.baseFairPrice,
          details: result.adjustmentBreakdown.map((item) => item.text).slice(0, 3),
        }] : [],
      },
      evaluatedAt: new Date().toISOString(),
    },
    explanations: result.explanations.map((item) => ({
      factor: item.factor,
      direction: item.direction,
      weight: item.weight,
      text: item.humanText,
    })),
    source: "live",
  };
}

async function evaluateLiveItem(payload: Record<string, unknown>) {
  const client = await getClient();
  const row = normalizeLiveItem(payload);
  const stats = await loadStatsForLiveItem(client, row);
  if (!stats) throw httpError(404, "stats_not_found");
  return mapLiveEvaluation(row, stats);
}

async function readItemEvaluation(itemId: string) {
  if (!/^\d+$/.test(itemId)) throw httpError(400, "invalid_item_id");

  const client = await getClient();
  const result = await client.query(
    `
      SELECT
        n.item_id,
        n.derived_category,
        n.norm_origin,
        n.segment_key,
        n.price,
        n.content_value,
        n.account_age_days,
        n.seller_trust,
        n.guarantee_flag,
        n.risk_flags,
        n.features,
        e.fair_price,
        e.low_threshold,
        e.high_threshold,
        e.outer_low_threshold,
        e.outer_high_threshold,
        e.verdict,
        e.overpriced_score,
        e.underpriced_score,
        e.confidence,
        e.bucket_key,
        e.bucket_n,
        e.evaluated_at
      FROM normalized_items n
      LEFT JOIN price_evaluations e ON e.item_id = n.item_id
      WHERE n.item_id = $1
      LIMIT 1
    `,
    [itemId]
  );

  if (!result.rows[0]) throw httpError(404, "item_not_found");

  const explanations = await client.query(
    `
      SELECT factor, direction, weight, human_text
      FROM explanations
      WHERE item_id = $1
      ORDER BY abs(weight) DESC, factor ASC
    `,
    [itemId]
  );

  return {
    ...mapEvaluationRow(result.rows[0]),
    explanations: explanations.rows.map((row) => ({
      factor: row.factor,
      direction: Number(row.direction),
      weight: numberOrNull(row.weight),
      text: row.human_text,
    })),
  };
}

function pushCondition(conditions: string[], values: unknown[], sql: string, value: unknown): void {
  values.push(value);
  conditions.push(sql.replace("?", `$${values.length}`));
}

function searchOrder(sort: string | null): string {
  if (sort === "underpriced") return "e.underpriced_score DESC, e.confidence DESC";
  if (sort === "price_asc") return "n.price ASC";
  if (sort === "price_desc") return "n.price DESC";
  if (sort === "confidence") return "e.confidence DESC";
  return "e.overpriced_score DESC, e.confidence DESC";
}

async function searchEvaluations(url: URL) {
  const conditions = ["e.item_id IS NOT NULL"];
  const values: unknown[] = [];
  const category = url.searchParams.get("category") ?? "steam";
  const verdict = url.searchParams.get("verdict");
  const origin = url.searchParams.get("origin");
  const minPrice = optionalNumberParam(url, "minPrice");
  const maxPrice = optionalNumberParam(url, "maxPrice");
  const limit = intParam(url, "limit", 25, 100);
  if (minPrice != null && maxPrice != null && minPrice > maxPrice) {
    throw httpError(400, "invalid_price_range");
  }

  pushCondition(conditions, values, "n.derived_category = ?", category);
  if (verdict) pushCondition(conditions, values, "e.verdict = ?", verdict);
  if (origin) pushCondition(conditions, values, "n.norm_origin = ?", origin);
  if (minPrice != null) pushCondition(conditions, values, "n.price >= ?", minPrice);
  if (maxPrice != null) pushCondition(conditions, values, "n.price <= ?", maxPrice);

  const client = await getClient();
  values.push(limit);
  const result = await client.query(
    `
      SELECT
        n.item_id,
        n.derived_category,
        n.norm_origin,
        n.segment_key,
        n.price,
        n.content_value,
        n.account_age_days,
        n.seller_trust,
        n.guarantee_flag,
        n.risk_flags,
        n.features,
        e.fair_price,
        e.low_threshold,
        e.high_threshold,
        e.outer_low_threshold,
        e.outer_high_threshold,
        e.verdict,
        e.overpriced_score,
        e.underpriced_score,
        e.confidence,
        e.bucket_key,
        e.bucket_n,
        e.evaluated_at
      FROM normalized_items n
      JOIN price_evaluations e ON e.item_id = n.item_id
      WHERE ${conditions.join(" AND ")}
      ORDER BY ${searchOrder(url.searchParams.get("sort"))}
      LIMIT $${values.length}
    `,
    values
  );

  return result.rows.map(mapEvaluationRow);
}

async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
  if (request.method === "OPTIONS") {
    response.writeHead(204, headers());
    response.end();
    return;
  }

  const url = new URL(request.url ?? "/", `http://${host}:${port}`);
  const parts = url.pathname.split("/").filter(Boolean);

  if (request.method === "GET" && url.pathname === "/health") {
    sendJson(response, 200, { ok: true });
    return;
  }

  if (request.method === "GET" && url.pathname === "/ready") {
    const client = await getClient();
    await client.query("SELECT 1");
    sendJson(response, 200, { ok: true, database: "ready" });
    return;
  }

  if (request.method === "GET" && parts[0] === "v1" && parts[1] === "items" && parts[2] && (parts[3] === "price" || parts[3] === "evaluation")) {
    sendJson(response, 200, { ok: true, data: await readItemEvaluation(parts[2]) });
    return;
  }

  if (request.method === "GET" && parts[0] === "v1" && parts[1] === "evaluations") {
    sendJson(response, 200, { ok: true, data: await searchEvaluations(url) });
    return;
  }

  if (request.method === "POST" && parts[0] === "v1" && parts[1] === "evaluate") {
    sendJson(response, 200, { ok: true, data: await evaluateLiveItem(await readJsonBody(request)) });
    return;
  }

  if (request.method !== "GET" && request.method !== "POST") throw httpError(405, "method_not_allowed");

  throw httpError(404, "not_found");
}

const server = createServer((request, response) => {
  handleRequest(request, response).catch((error: ApiError) => {
    const statusCode = error.statusCode ?? 500;
    if (statusCode >= 500) console.error("[api] request failed", error);
    sendJson(response, statusCode, {
      ok: false,
      error: statusCode >= 500 ? "internal_error" : error.message || "request_failed",
    });
  });
});

server.listen(port, host, () => {
  console.log(`LZT Market Plus API listening on http://${host}:${port}`);
});

function shutdown(): void {
  server.close(() => {
    void clientPromise?.then((client) => client.end()).catch(() => undefined);
  });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
