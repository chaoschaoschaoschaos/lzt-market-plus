#!/usr/bin/env node
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  finiteNumber,
  summarizeRows,
  groupRows,
  formatPercent,
  formatRub,
} from "./lib/benchmark-metrics.mjs";

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) continue;
    const [rawKey, inlineValue] = token.slice(2).split("=", 2);
    if (inlineValue !== undefined) args[rawKey] = inlineValue;
    else if (argv[index + 1] && !argv[index + 1].startsWith("--")) args[rawKey] = argv[++index];
    else args[rawKey] = true;
  }
  return args;
}

function usage() {
  console.log(`Usage:\n  node scripts/benchmark-pricing.mjs --input data/benchmark/holdout.jsonl [options]\n\nOptions:\n  --snapshot <path>      Snapshot used by the extension evaluator\n  --json <path>          Write machine-readable report\n  --markdown <path>      Write Markdown report\n  --allow-pre-snapshot   Include sales at or before snapshot.generatedAt\n  --min-category <n>     Minimum rows for category table (default: 5)\n`);
}

function parseJsonLines(text, sourcePath) {
  const rows = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    try {
      rows.push(JSON.parse(trimmed));
    } catch (error) {
      throw new Error(`${sourcePath}:${index + 1}: invalid JSON: ${error.message}`);
    }
  }
  return rows;
}

function normalizeRecord(record, index) {
  const item = record.item && typeof record.item === "object"
    ? { ...record.item }
    : { ...record };

  for (const key of [
    "actual_sale_price_rub", "final_price_rub", "sold_price_rub", "sold_at",
    "first_seen_at", "synthetic", "notes", "source", "item"
  ]) delete item[key];

  const actualPrice = finiteNumber(
    record.actual_sale_price_rub ?? record.final_price_rub ?? record.sold_price_rub
  );
  const askPrice = finiteNumber(record.listed_price_rub ?? record.ask_price_rub ?? item.price);
  if (askPrice && !finiteNumber(item.price)) item.price = askPrice;

  return {
    id: record.item_id ?? item.item_id ?? `row-${index + 1}`,
    item,
    actualPrice,
    askPrice,
    soldAt: record.sold_at ? new Date(record.sold_at) : null,
    synthetic: Boolean(record.synthetic),
    source: record.source || "unknown",
    notes: record.notes || "",
  };
}

function isoOrNull(date) {
  return date instanceof Date && Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function markdownTable(rows, columns) {
  if (!rows.length) return "_Нет данных._";
  const header = `| ${columns.map((column) => column.label).join(" | ")} |`;
  const divider = `| ${columns.map(() => "---").join(" | ")} |`;
  const body = rows.map((row) => `| ${columns.map((column) => column.render(row)).join(" | ")} |`).join("\n");
  return `${header}\n${divider}\n${body}`;
}

function renderMarkdown(report) {
  const overall = report.overall;
  const status = overall.count >= 100 && overall.syntheticCount === 0
    ? "достаточно для публичной предварительной оценки"
    : "пока недостаточно для заявления о точности на реальном рынке";

  const categoryTable = markdownTable(report.byCategory, [
    { label: "Категория", render: (row) => row.key },
    { label: "N", render: (row) => row.count },
    { label: "MdAPE", render: (row) => formatPercent(row.medianAbsolutePercentageError) },
    { label: "В диапазоне", render: (row) => formatPercent(row.fairRangeCoverage) },
    { label: "≤35% ошибки", render: (row) => formatPercent(row.within35Percent) },
  ]);

  return `# Benchmark модели цены\n\n` +
    `- Сгенерировано: ${report.generatedAt}\n` +
    `- Snapshot: \`${report.snapshot.path}\`\n` +
    `- Snapshot создан: ${report.snapshot.generatedAt || "не указано"}\n` +
    `- Pricing model: ${report.snapshot.pricingModelVersion || "legacy/не указано"}\n` +
    `- Валидных holdout-продаж: **${overall.count}**\n` +
    `- Синтетических строк: **${overall.syntheticCount}**\n` +
    `- Статус: **${status}**\n\n` +
    `## Основные метрики\n\n` +
    `| Метрика | Значение |\n| --- | --- |\n` +
    `| Медианная абсолютная ошибка | ${formatRub(overall.medianAbsoluteErrorRub)} |\n` +
    `| MdAPE | ${formatPercent(overall.medianAbsolutePercentageError)} |\n` +
    `| MAPE | ${formatPercent(overall.meanAbsolutePercentageError)} |\n` +
    `| 90-й процентиль ошибки | ${formatPercent(overall.p90AbsolutePercentageError)} |\n` +
    `| Ошибка ≤20% | ${formatPercent(overall.within20Percent)} |\n` +
    `| Ошибка ≤35% | ${formatPercent(overall.within35Percent)} |\n` +
    `| Ошибка ≤50% | ${formatPercent(overall.within50Percent)} |\n` +
    `| Фактическая цена внутри обычного диапазона | ${formatPercent(overall.fairRangeCoverage)} (${overall.fairRangeCount}) |\n` +
    `| Фактическая цена внутри внешнего диапазона | ${formatPercent(overall.outerRangeCoverage)} (${overall.outerRangeCount}) |\n` +
    `| MdAPE цены объявления как baseline | ${formatPercent(overall.baselineMedianAbsolutePercentageError)} |\n` +
    `| Улучшение против baseline | ${formatPercent(overall.modelImprovementVsAskMedian)} |\n\n` +
    `## По категориям\n\n${categoryTable}\n\n` +
    `## Исключённые строки\n\n` +
    `- Некорректные записи: ${report.skipped.invalid}\n` +
    `- Продажи не позже snapshot (защита от leakage): ${report.skipped.preSnapshot}\n` +
    `- Ошибка evaluator: ${report.skipped.evaluationError}\n\n` +
    `## Методика\n\n` +
    `Каждая строка содержит состояние лота в момент публикации и отдельно фактическую цену продажи. ` +
    `По умолчанию учитываются только продажи, произошедшие после даты создания snapshot. ` +
    `Это снижает риск утечки будущих данных в модель. Синтетические строки подходят только для проверки пайплайна и не должны использоваться в публичных заявлениях о точности.\n`;
}

const args = parseArgs(process.argv.slice(2));
if (!args.input || args.help) {
  usage();
  process.exit(args.help ? 0 : 1);
}

const inputPath = resolve(String(args.input));
const snapshotPath = resolve(String(args.snapshot || "apps/extension/data/price-stats.snapshot.json"));
const jsonPath = resolve(String(args.json || "reports/benchmark.json"));
const markdownPath = resolve(String(args.markdown || "reports/BENCHMARK.md"));
const minCategory = Math.max(1, Number(args["min-category"] || 5));
const allowPreSnapshot = Boolean(args["allow-pre-snapshot"]);

const [inputText, snapshotText] = await Promise.all([
  readFile(inputPath, "utf8"),
  readFile(snapshotPath, "utf8"),
]);
const snapshot = JSON.parse(snapshotText);
const snapshotGeneratedAt = snapshot.generatedAt ? new Date(snapshot.generatedAt) : null;
const rawRecords = parseJsonLines(inputText, inputPath);
const records = rawRecords.map(normalizeRecord);

// The extension evaluator loads its snapshot through chrome.runtime.getURL/fetch.
globalThis.chrome = {
  runtime: { getURL: () => "benchmark://snapshot" },
  storage: { local: { get: async () => ({}), set: async () => undefined } },
};
globalThis.fetch = async (url) => {
  if (String(url) !== "benchmark://snapshot") throw new Error(`Unexpected fetch: ${url}`);
  return { ok: true, status: 200, json: async () => snapshot };
};

const { evaluateFromSnapshot } = await import(
  `../apps/extension/src/pricing/snapshot-evaluator.js?benchmark=${Date.now()}`
);

const evaluated = [];
const skipped = { invalid: 0, preSnapshot: 0, evaluationError: 0 };
for (const record of records) {
  if (!record.actualPrice || !record.item || !finiteNumber(record.item.price)) {
    skipped.invalid += 1;
    continue;
  }
  if (!allowPreSnapshot && !(record.soldAt instanceof Date && Number.isFinite(record.soldAt.getTime()))) {
    skipped.invalid += 1;
    continue;
  }
  if (
    !allowPreSnapshot && snapshotGeneratedAt instanceof Date && Number.isFinite(snapshotGeneratedAt.getTime()) &&
    record.soldAt instanceof Date && Number.isFinite(record.soldAt.getTime()) &&
    record.soldAt <= snapshotGeneratedAt
  ) {
    skipped.preSnapshot += 1;
    continue;
  }

  try {
    const response = await evaluateFromSnapshot(record.item);
    const data = response?.data?.data;
    const evaluation = data?.evaluation;
    if (!response?.ok || !finiteNumber(evaluation?.fairPrice)) {
      skipped.evaluationError += 1;
      continue;
    }
    evaluated.push({
      id: record.id,
      category: data?.item?.category || record.item.category_hint || record.item.category || "unknown",
      origin: data?.item?.origin || "unknown",
      actualPrice: record.actualPrice,
      askPrice: record.askPrice,
      predictedPrice: finiteNumber(evaluation.fairPrice),
      fairLow: finiteNumber(evaluation.fairRange?.low ?? evaluation.lowThreshold),
      fairHigh: finiteNumber(evaluation.fairRange?.high ?? evaluation.highThreshold),
      outerLow: finiteNumber(evaluation.fairRange?.p10),
      outerHigh: finiteNumber(evaluation.fairRange?.p90),
      confidence: finiteNumber(evaluation.confidence),
      verdict: evaluation.verdict || "unknown",
      soldAt: isoOrNull(record.soldAt),
      synthetic: record.synthetic,
      source: record.source,
      notes: record.notes,
    });
  } catch (error) {
    skipped.evaluationError += 1;
    console.error(`[benchmark] ${record.id}: ${error.message}`);
  }
}

const report = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  input: { path: inputPath, totalRows: rawRecords.length },
  snapshot: {
    path: snapshotPath,
    version: snapshot.version ?? null,
    generatedAt: snapshot.generatedAt ?? null,
    pricingModelVersion: snapshot.pricingModelVersion ?? null,
  },
  leakageGuard: !allowPreSnapshot,
  skipped,
  overall: summarizeRows(evaluated),
  byCategory: groupRows(evaluated, (row) => row.category, minCategory),
  byOrigin: groupRows(evaluated, (row) => row.origin, minCategory),
  rows: evaluated,
};

await Promise.all([
  mkdir(dirname(jsonPath), { recursive: true }),
  mkdir(dirname(markdownPath), { recursive: true }),
]);
await Promise.all([
  writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8"),
  writeFile(markdownPath, renderMarkdown(report), "utf8"),
]);

console.log(`[benchmark] evaluated=${report.overall.count} invalid=${skipped.invalid} preSnapshot=${skipped.preSnapshot} errors=${skipped.evaluationError}`);
console.log(`[benchmark] MdAPE=${formatPercent(report.overall.medianAbsolutePercentageError)} fairCoverage=${formatPercent(report.overall.fairRangeCoverage)}`);
console.log(`[benchmark] JSON: ${jsonPath}`);
console.log(`[benchmark] Markdown: ${markdownPath}`);
