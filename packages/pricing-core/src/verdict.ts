import type { PriceRange, Verdict } from "@lzt-market-plus/shared";

export function priceDeltaFromMedian(currentPrice: number, median: number): number {
  if (!Number.isFinite(currentPrice) || !Number.isFinite(median) || median <= 0) return 0;
  return currentPrice / median - 1;
}

export function classifyPrice(currentPrice: number, range: PriceRange): Verdict {
  const delta = priceDeltaFromMedian(currentPrice, range.median);

  if (range.p10 != null && currentPrice < range.p10 * 0.85) return "suspicious";
  if (delta <= -0.35) return "underpriced";
  if (delta <= -0.2) return "cheap";
  if (delta >= 0.75) return "very_overpriced";
  if (delta >= 0.25) return "overpriced";
  return "normal";
}

export function confidenceFromSampleSize(sampleSize: number): number {
  if (sampleSize <= 0) return 0;
  if (sampleSize >= 100) return 0.95;
  if (sampleSize >= 50) return 0.85;
  if (sampleSize >= 20) return 0.7;
  if (sampleSize >= 10) return 0.5;
  return 0.25;
}
