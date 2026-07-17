import type { PriceRange } from "@lzt-market-plus/shared";

export function quantile(values: readonly number[], q: number): number | null {
  const sorted = values
    .filter((value) => Number.isFinite(value))
    .slice()
    .sort((a, b) => a - b);

  if (!sorted.length) return null;
  if (q <= 0) return sorted[0] ?? null;
  if (q >= 1) return sorted[sorted.length - 1] ?? null;

  const index = (sorted.length - 1) * q;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  const weight = index - lower;

  const lowerValue = sorted[lower] ?? 0;
  const upperValue = sorted[upper] ?? lowerValue;
  return lowerValue + (upperValue - lowerValue) * weight;
}

export function buildPriceRange(values: readonly number[]): PriceRange | null {
  const p10 = quantile(values, 0.1);
  const p25 = quantile(values, 0.25);
  const p50 = quantile(values, 0.5);
  const p75 = quantile(values, 0.75);
  const p90 = quantile(values, 0.9);

  if (p25 == null || p50 == null || p75 == null) return null;

  return {
    low: Math.round(p25),
    median: Math.round(p50),
    high: Math.round(p75),
    ...(p10 == null ? {} : { p10: Math.round(p10) }),
    ...(p90 == null ? {} : { p90: Math.round(p90) }),
  };
}

export function median(values: readonly number[]): number | null {
  return quantile(values, 0.5);
}

export function medianAbsoluteDeviation(values: readonly number[], center = median(values)): number | null {
  if (center == null) return null;

  const deviations = values
    .filter((value) => Number.isFinite(value))
    .map((value) => Math.abs(value - center));

  return median(deviations);
}

export interface RobustLogStats {
  n: number;
  medianLog: number;
  q10Log: number | null;
  q25Log: number | null;
  q75Log: number | null;
  q90Log: number | null;
  madLog: number;
}

export function buildRobustLogStats(prices: readonly number[]): RobustLogStats | null {
  const logs = prices.filter((price) => Number.isFinite(price) && price > 0).map((price) => Math.log1p(price));
  const medianLog = median(logs);
  if (medianLog == null) return null;

  return {
    n: logs.length,
    medianLog,
    q10Log: quantile(logs, 0.1),
    q25Log: quantile(logs, 0.25),
    q75Log: quantile(logs, 0.75),
    q90Log: quantile(logs, 0.9),
    madLog: Math.max(medianAbsoluteDeviation(logs, medianLog) ?? 0, 0.01),
  };
}
