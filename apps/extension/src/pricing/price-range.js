const EPS = 1e-9;
const NORMAL_QUANTILE_Z = 0.67448975;
const OUTER_QUANTILE_Z = 1.28155157;

function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }
function clamp01(value) { return clamp(value, 0, 1); }
function finiteOrNull(value) { return value != null && Number.isFinite(Number(value)) ? Number(value) : null; }
function sigmoid(value) { return 1 / (1 + Math.exp(-value)); }
function sampleWidening(n) { if (n >= 100) return 1; if (n >= 50) return 1.07; if (n >= 30) return 1.14; if (n >= 10) return 1.25; return 1.38; }
function fromLog(value) { return Math.max(0, Math.round(Math.expm1(value))); }

function buildLogQuantiles(stats) {
  const median = Number(stats.medianLog);
  const sigma = Math.max(1.4826 * Math.max(Number(stats.madLog) || 0, 0), 0.08);
  const widen = sampleWidening(Number(stats.n) || 0);
  const observedQ10 = finiteOrNull(stats.q10Log);
  const observedQ25 = finiteOrNull(stats.q25Log);
  const observedQ75 = finiteOrNull(stats.q75Log);
  const observedQ90 = finiteOrNull(stats.q90Log);
  const hasObservedQuantiles = observedQ10 != null && observedQ25 != null && observedQ75 != null && observedQ90 != null;
  const q25 = clamp(observedQ25 ?? median - NORMAL_QUANTILE_Z * sigma * widen, median - 0.9, median);
  const q75 = clamp(observedQ75 ?? median + NORMAL_QUANTILE_Z * sigma * widen, median, median + 0.9);
  const q10 = clamp(observedQ10 ?? median - OUTER_QUANTILE_Z * sigma * widen, median - 1.5, q25);
  const q90 = clamp(observedQ90 ?? median + OUTER_QUANTILE_Z * sigma * widen, q75, median + 1.5);
  return { q10, q25, median, q75, q90, hasObservedQuantiles };
}

export function evaluatePriceRange(price, stats, adjustments = []) {
  const adjustmentLog = adjustments.reduce((sum, adjustment) => sum + adjustment.weight, 0);
  const quantiles = buildLogQuantiles(stats);
  const baseFairPrice = fromLog(quantiles.median);
  let runningLog = quantiles.median;
  const adjustmentBreakdown = adjustments
    .filter((adjustment) => Number.isFinite(Number(adjustment.weight)) && Math.abs(Number(adjustment.weight)) > 1e-9)
    .map((adjustment) => {
      const before = fromLog(runningLog);
      runningLog += Number(adjustment.weight);
      const after = fromLog(runningLog);
      return {
        factor: adjustment.factor,
        weight: Number(adjustment.weight),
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
  const actualLog = Math.log1p(Math.max(Number(price) || 0, 0));
  const robustSigma = Math.max(1.4826 * Math.max(Number(stats.madLog) || 0, 0), 0.08);
  const robustZ = (actualLog - fairLog) / (robustSigma + EPS);
  let verdict = "normal";
  if (actualLog < q10Log) verdict = "underpriced";
  else if (actualLog < q25Log) verdict = "cheap";
  else if (actualLog <= q75Log) verdict = "normal";
  else if (actualLog <= q90Log) verdict = "overpriced";
  else verdict = "very_overpriced";
  const lowThreshold = fromLog(q25Log);
  const fairPrice = fromLog(fairLog);
  const highThreshold = fromLog(q75Log);
  const sampleComponent = clamp01(Math.log1p(Math.max(Number(stats.n) || 0, 0)) / Math.log1p(150));
  const spreadComponent = clamp01(1 - Math.max(0, quantiles.q75 - quantiles.q25) / 1.5);
  const quantileComponent = quantiles.hasObservedQuantiles ? 1 : 0.68;
  return {
    baseFairPrice,
    adjustmentBreakdown,
    fairPrice,
    lowThreshold,
    highThreshold,
    fairRange: { low: lowThreshold, median: fairPrice, high: highThreshold, p10: fromLog(q10Log), p90: fromLog(q90Log) },
    verdict,
    robustZ,
    overpricedScore: clamp01(sigmoid(robustZ - 1.25)),
    underpricedScore: clamp01(sigmoid(-1.25 - robustZ)),
    confidence: clamp01(sampleComponent * 0.55 + spreadComponent * 0.25 + quantileComponent * 0.2),
    bucketKey: stats.bucketKey,
    bucketSize: Number(stats.n),
    explanations: adjustments.map((adjustment) => ({ factor: adjustment.factor, direction: adjustment.weight >= 0 ? 1 : -1, weight: adjustment.weight, text: adjustment.humanText, humanText: adjustment.humanText })),
  };
}
