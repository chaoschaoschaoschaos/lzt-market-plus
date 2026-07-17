export function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

export function mean(values) {
  const filtered = values.filter(Number.isFinite);
  if (!filtered.length) return null;
  return filtered.reduce((sum, value) => sum + value, 0) / filtered.length;
}

export function percentile(values, p) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  if (sorted.length === 1) return sorted[0];
  const position = Math.max(0, Math.min(1, p)) * (sorted.length - 1);
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sorted[lower];
  const weight = position - lower;
  return sorted[lower] * (1 - weight) + sorted[upper] * weight;
}

export function summarizeRows(rows) {
  const valid = rows.filter((row) =>
    Number.isFinite(row.actualPrice) && row.actualPrice > 0 &&
    Number.isFinite(row.predictedPrice) && row.predictedPrice > 0
  );

  const absoluteErrors = valid.map((row) => Math.abs(row.predictedPrice - row.actualPrice));
  const percentageErrors = valid.map((row) => Math.abs(row.predictedPrice - row.actualPrice) / row.actualPrice);
  const signedPercentageErrors = valid.map((row) => (row.predictedPrice - row.actualPrice) / row.actualPrice);
  const logErrors = valid.map((row) => Math.abs(Math.log1p(row.predictedPrice) - Math.log1p(row.actualPrice)));

  const fairCoverageRows = valid.filter((row) => Number.isFinite(row.fairLow) && Number.isFinite(row.fairHigh));
  const outerCoverageRows = valid.filter((row) => Number.isFinite(row.outerLow) && Number.isFinite(row.outerHigh));
  const baselineRows = valid.filter((row) => Number.isFinite(row.askPrice) && row.askPrice > 0);
  const baselinePercentageErrors = baselineRows.map((row) => Math.abs(row.askPrice - row.actualPrice) / row.actualPrice);

  const within = (threshold) => valid.filter((row) =>
    Math.abs(row.predictedPrice - row.actualPrice) / row.actualPrice <= threshold
  ).length / Math.max(valid.length, 1);

  return {
    count: valid.length,
    syntheticCount: valid.filter((row) => row.synthetic).length,
    medianAbsoluteErrorRub: median(absoluteErrors),
    meanAbsoluteErrorRub: mean(absoluteErrors),
    medianAbsolutePercentageError: median(percentageErrors),
    meanAbsolutePercentageError: mean(percentageErrors),
    p90AbsolutePercentageError: percentile(percentageErrors, 0.90),
    medianSignedPercentageError: median(signedPercentageErrors),
    meanAbsoluteLogError: mean(logErrors),
    within20Percent: within(0.20),
    within35Percent: within(0.35),
    within50Percent: within(0.50),
    fairRangeCoverage: fairCoverageRows.length
      ? fairCoverageRows.filter((row) => row.actualPrice >= row.fairLow && row.actualPrice <= row.fairHigh).length / fairCoverageRows.length
      : null,
    fairRangeCount: fairCoverageRows.length,
    outerRangeCoverage: outerCoverageRows.length
      ? outerCoverageRows.filter((row) => row.actualPrice >= row.outerLow && row.actualPrice <= row.outerHigh).length / outerCoverageRows.length
      : null,
    outerRangeCount: outerCoverageRows.length,
    baselineCount: baselineRows.length,
    baselineMedianAbsolutePercentageError: median(baselinePercentageErrors),
    modelImprovementVsAskMedian: baselineRows.length
      ? median(baselinePercentageErrors) - median(
          baselineRows.map((row) => Math.abs(row.predictedPrice - row.actualPrice) / row.actualPrice)
        )
      : null,
  };
}

export function groupRows(rows, keyFn, minimum = 1) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyFn(row) || "unknown";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.entries()]
    .filter(([, group]) => group.length >= minimum)
    .map(([key, group]) => ({ key, ...summarizeRows(group) }))
    .sort((a, b) => b.count - a.count || String(a.key).localeCompare(String(b.key)));
}

export function formatPercent(value, digits = 1) {
  return Number.isFinite(value) ? `${(value * 100).toFixed(digits)}%` : "—";
}

export function formatRub(value) {
  return Number.isFinite(value) ? `${Math.round(value).toLocaleString("ru-RU")} ₽` : "—";
}
