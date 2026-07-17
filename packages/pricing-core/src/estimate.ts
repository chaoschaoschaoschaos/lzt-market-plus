import type { PriceRange, Verdict } from "@lzt-market-plus/shared";

export interface PriceAdjustment {
  factor: string;
  weight: number;
  humanText: string;
}

export interface PriceBucketStats {
  bucketKey: string;
  n: number;
  medianLog: number;
  madLog: number;
  q10Log?: number | null;
  q25Log?: number | null;
  q75Log?: number | null;
  q90Log?: number | null;
}

export interface EvaluatePriceInput {
  price: number;
  stats: PriceBucketStats;
  adjustments?: readonly PriceAdjustment[];
  kBase?: number;
  zHigh?: number;
  zLow?: number;
}

export interface PriceExplanation {
  factor: string;
  direction: -1 | 1;
  weight: number;
  humanText: string;
}

export interface ExplainablePriceEstimate {
  baseFairPrice: number;
  adjustmentBreakdown: Array<{
    factor: string;
    weight: number;
    deltaRub: number;
    afterRub: number;
    text: string;
  }>;
  fairPrice: number;
  fairRange: PriceRange;
  lowThreshold: number;
  highThreshold: number;
  verdict: Verdict;
  robustZ: number;
  overpricedScore: number;
  underpricedScore: number;
  confidence: number;
  bucketKey: string;
  bucketSize: number;
  explanations: PriceExplanation[];
}

const EPS = 1e-9;
const NORMAL_QUANTILE_Z = 0.67448975;
const OUTER_QUANTILE_Z = 1.28155157;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function finiteOrNull(value: number | null | undefined): number | null {
  return value != null && Number.isFinite(value) ? value : null;
}

function sigmoid(value: number): number {
  return 1 / (1 + Math.exp(-value));
}

function sampleWidening(sampleSize: number): number {
  if (sampleSize >= 100) return 1;
  if (sampleSize >= 50) return 1.07;
  if (sampleSize >= 30) return 1.14;
  if (sampleSize >= 10) return 1.25;
  return 1.38;
}

function buildLogQuantiles(stats: PriceBucketStats): {
  q10: number;
  q25: number;
  median: number;
  q75: number;
  q90: number;
  hasObservedQuantiles: boolean;
} {
  const median = stats.medianLog;
  const sigma = Math.max(1.4826 * Math.max(stats.madLog, 0), 0.08);
  const widen = sampleWidening(stats.n);
  const observedQ10 = finiteOrNull(stats.q10Log);
  const observedQ25 = finiteOrNull(stats.q25Log);
  const observedQ75 = finiteOrNull(stats.q75Log);
  const observedQ90 = finiteOrNull(stats.q90Log);
  const hasObservedQuantiles =
    observedQ10 != null && observedQ25 != null && observedQ75 != null && observedQ90 != null;

  const rawQ25 = observedQ25 ?? median - NORMAL_QUANTILE_Z * sigma * widen;
  const rawQ75 = observedQ75 ?? median + NORMAL_QUANTILE_Z * sigma * widen;
  const q25 = clamp(rawQ25, median - 0.9, median);
  const q75 = clamp(rawQ75, median, median + 0.9);

  const rawQ10 = observedQ10 ?? median - OUTER_QUANTILE_Z * sigma * widen;
  const rawQ90 = observedQ90 ?? median + OUTER_QUANTILE_Z * sigma * widen;
  const q10 = clamp(rawQ10, median - 1.5, q25);
  const q90 = clamp(rawQ90, q75, median + 1.5);

  return { q10, q25, median, q75, q90, hasObservedQuantiles };
}

function confidenceFromStats(
  stats: PriceBucketStats,
  quantiles: ReturnType<typeof buildLogQuantiles>
): number {
  const sampleComponent = clamp01(Math.log1p(Math.max(stats.n, 0)) / Math.log1p(150));
  const iqr = Math.max(0, quantiles.q75 - quantiles.q25);
  const spreadComponent = clamp01(1 - iqr / 1.5);
  const quantileComponent = quantiles.hasObservedQuantiles ? 1 : 0.68;
  return clamp01(sampleComponent * 0.55 + spreadComponent * 0.25 + quantileComponent * 0.2);
}

function fromLog(value: number): number {
  return Math.max(0, Math.round(Math.expm1(value)));
}

export function evaluatePrice(input: EvaluatePriceInput): ExplainablePriceEstimate {
  const adjustments = input.adjustments ?? [];
  const adjustmentLog = adjustments.reduce((sum, adjustment) => sum + adjustment.weight, 0);
  const quantiles = buildLogQuantiles(input.stats);
  const baseFairPrice = fromLog(quantiles.median);
  let runningLog = quantiles.median;
  const adjustmentBreakdown = adjustments
    .filter((adjustment) => Number.isFinite(adjustment.weight) && Math.abs(adjustment.weight) > EPS)
    .map((adjustment) => {
      const before = fromLog(runningLog);
      runningLog += adjustment.weight;
      const after = fromLog(runningLog);
      return {
        factor: adjustment.factor,
        weight: adjustment.weight,
        deltaRub: after - before,
        afterRub: after,
        text: adjustment.humanText,
      };
    });
  const q10Log = quantiles.q10 + adjustmentLog;
  const q25Log = quantiles.q25 + adjustmentLog;
  const fairLog = quantiles.median + adjustmentLog;
  const q75Log = quantiles.q75 + adjustmentLog;
  const q90Log = quantiles.q90 + adjustmentLog;
  const actualLog = Math.log1p(Math.max(input.price, 0));
  const robustSigma = Math.max(1.4826 * Math.max(input.stats.madLog, 0), 0.08);
  const robustZ = (actualLog - fairLog) / (robustSigma + EPS);
  const zHigh = input.zHigh ?? 1.25;
  const zLow = input.zLow ?? -1.25;

  let verdict: Verdict = "normal";
  if (actualLog < q10Log) verdict = "underpriced";
  else if (actualLog < q25Log) verdict = "cheap";
  else if (actualLog <= q75Log) verdict = "normal";
  else if (actualLog <= q90Log) verdict = "overpriced";
  else verdict = "very_overpriced";

  const fairPrice = fromLog(fairLog);
  const lowThreshold = fromLog(q25Log);
  const highThreshold = fromLog(q75Log);

  return {
    baseFairPrice,
    adjustmentBreakdown,
    fairPrice,
    lowThreshold,
    highThreshold,
    fairRange: {
      low: lowThreshold,
      median: fairPrice,
      high: highThreshold,
      p10: fromLog(q10Log),
      p90: fromLog(q90Log),
    },
    verdict,
    robustZ,
    overpricedScore: clamp01(sigmoid(robustZ - zHigh)),
    underpricedScore: clamp01(sigmoid(zLow - robustZ)),
    confidence: confidenceFromStats(input.stats, quantiles),
    bucketKey: input.stats.bucketKey,
    bucketSize: input.stats.n,
    explanations: adjustments.map((adjustment) => ({
      factor: adjustment.factor,
      direction: adjustment.weight >= 0 ? 1 : -1,
      weight: adjustment.weight,
      humanText: adjustment.humanText,
    })),
  };
}
