import type { MarketCategory } from "@lzt-market-plus/shared";

export type NormalizedOrigin =
  | "brute"
  | "phishing"
  | "stealer"
  | "self_reg"
  | "resale"
  | "resale_brute"
  | "resale_phishing"
  | "resale_stealer"
  | "resale_self_reg"
  | "resale_retrieve"
  | "resale_personal"
  | "retrieve"
  | "personal"
  | "dummy"
  | "unknown";

export type RawMarketItem = Record<string, unknown>;

const valorantSignals = [
  "riot_valorant_inventory_value",
  "riot_valorant_skin_count",
  "riot_valorant_knife_count",
  "riot_valorant_agent_count",
  "riot_valorant_level",
  "riot_valorant_rank",
  "riot_valorant_last_rank",
  "riot_valorant_previous_rank",
  "valorantInventory",
  "valorantRankTitle",
];

const lolSignals = [
  "riot_lol_champion_count",
  "riot_lol_skin_count",
  "riot_lol_level",
  "riot_lol_rank",
  "riot_lol_rank_win_rate",
  "riot_lol_wallet_riot",
  "lolInventory",
  "lolRegionPhrase",
];

function hasMeaningfulValue(item: RawMarketItem, key: string): boolean {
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

export function deriveCategory(category: MarketCategory | string, item: RawMarketItem): MarketCategory {
  const normalized = category.toLowerCase();
  const known: readonly MarketCategory[] = [
    "steam", "telegram", "fortnite", "riot", "valorant", "league-of-legends",
    "ea", "ubisoft", "minecraft", "supercell", "roblox", "world-of-tanks",
    "wot-blitz", "epic-games", "discord", "tiktok", "instagram", "battlenet",
    "gifts", "hytale", "llms", "mihoyo", "rockstar", "tarkov", "vpn",
    "warface", "other",
  ];

  // A category supplied by the item API is authoritative. Feature inference is
  // only used to split the generic Riot category or when the category is absent.
  if (known.includes(normalized as MarketCategory) && normalized !== "other") {
    if (normalized === "riot") {
      if (valorantSignals.some((key) => hasMeaningfulValue(item, key))) return "valorant";
      if (lolSignals.some((key) => hasMeaningfulValue(item, key))) return "league-of-legends";
    }
    return normalized as MarketCategory;
  }

  if (normalized === "lol" || lolSignals.some((key) => hasMeaningfulValue(item, key))) {
    return "league-of-legends";
  }
  if (valorantSignals.some((key) => hasMeaningfulValue(item, key))) return "valorant";

  return "other";
}

export function normalizeOrigin(itemOrigin?: string | null, resaleItemOrigin?: string | null): NormalizedOrigin {
  const originBase = (value?: string | null): Exclude<NormalizedOrigin, `resale_${string}`> => {
    const raw = (value || "").trim().toLowerCase();
    if (!raw) return "unknown";
    if (raw === "brute" || raw.includes("brute") || raw.includes("брут")) return "brute";
    if (raw === "phishing" || raw === "fishing" || raw.includes("phishing") || raw.includes("фиш")) return "phishing";
    if (raw === "stealer" || raw.includes("stealer") || raw.includes("стил")) return "stealer";
    if (
      raw === "autoreg" ||
      raw === "self_registration" ||
      raw === "self-registration" ||
      raw === "self-reg" ||
      raw === "self_reg" ||
      raw.includes("авторег")
    ) return "self_reg";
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
    if (raw === "personal" || raw.includes("personal") || raw.includes("личн")) return "personal";
    if (raw === "dummy") return "dummy";
    return "unknown";
  };

  const item = originBase(itemOrigin);
  const resale = originBase(resaleItemOrigin);
  const combined = `${itemOrigin || ""} ${resaleItemOrigin || ""}`.toLowerCase();

  if (item === "resale" || combined.includes("resale") || combined.includes("перепрод")) {
    const subtype = resale !== "unknown" && resale !== "resale"
      ? resale
      : originBase(combined.replace(/resale|перепродажа?/g, ""));
    if (subtype === "brute") return "resale_brute";
    if (subtype === "phishing") return "resale_phishing";
    if (subtype === "stealer") return "resale_stealer";
    if (subtype === "self_reg") return "resale_self_reg";
    if (subtype === "retrieve") return "resale_retrieve";
    if (subtype === "personal") return "resale_personal";
    return "resale";
  }

  if (item !== "unknown") return item;
  return resale;
}

export function buildSegmentKey(category: MarketCategory | string, item: RawMarketItem): string {
  const derivedCategory = deriveCategory(category, item);
  const itemOrigin = typeof item.item_origin === "string" ? item.item_origin : null;
  const resaleItemOrigin = typeof item.resale_item_origin === "string" ? item.resale_item_origin : null;
  const origin = normalizeOrigin(itemOrigin, resaleItemOrigin);

  return `${derivedCategory}|${origin}`;
}
