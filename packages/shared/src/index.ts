export type MarketCategory =
  | "steam"
  | "telegram"
  | "fortnite"
  | "riot"
  | "valorant"
  | "league-of-legends"
  | "ea"
  | "ubisoft"
  | "minecraft"
  | "supercell"
  | "roblox"
  | "world-of-tanks"
  | "wot-blitz"
  | "epic-games"
  | "discord"
  | "tiktok"
  | "instagram"
  | "battlenet"
  | "gifts"
  | "hytale"
  | "llms"
  | "mihoyo"
  | "rockstar"
  | "tarkov"
  | "vpn"
  | "warface"
  | "other";

export type Verdict = "underpriced" | "cheap" | "normal" | "overpriced" | "very_overpriced" | "suspicious";

export interface LightListing {
  itemId: string;
  category: MarketCategory;
  title: string;
  priceRub: number;
  sellerId?: string;
  publishedAt?: Date;
  fetchedAt: Date;
  raw: unknown;
}

export interface PriceRange {
  low: number;
  median: number;
  high: number;
  p10?: number;
  p90?: number;
}

export interface PriceReason {
  code: string;
  message: string;
  severity: "info" | "warning" | "danger";
}

export interface PriceEstimate {
  itemId: string;
  currentPrice: number;
  fairRange: PriceRange;
  deltaFromMedian: number;
  confidence: number;
  verdict: Verdict;
  reasons: PriceReason[];
  computedAt: Date;
  bucketKey?: string;
  bucketSize?: number;
  overpricedScore?: number;
  underpricedScore?: number;
}
