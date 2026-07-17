# Локальный pricing pipeline

## 1. Environment

```powershell
$env:DATABASE_URL="postgres://lzt:lzt@127.0.0.1:5432/lzt_market_plus"
$env:LZT_LIGHT_INDEX_FILE="C:\data\lzt\light-index.ndjson"
```

## 2. Import

```powershell
$env:LZT_IMPORT_CATEGORY=""
$env:LZT_IMPORT_BATCH_SIZE="500"
corepack pnpm --filter @lzt-market-plus/indexer run import:light
```

Importer применяет все `packages/db/migrations/*.sql` в лексикографическом порядке,
обновляет `raw_items` и `normalized_items`, добавляет price snapshots и рассчитывает
Steam library features.

## 3. Statistics

```powershell
$env:LZT_STATS_CATEGORY="all"
corepack pnpm --filter @lzt-market-plus/indexer run stats
```

Guardrails:

```text
LZT_STATS_MIN_FIT_PRICE=25
LZT_STATS_MAX_FIT_PRICE=500000
LZT_STATS_MIN_MAD_LOG=0.15
```

В `category_features` сохраняются `median`, Q10/Q25/Q75/Q90 и MAD в log1p-space.
Шумовые цены остаются доступными для последующей оценки, но не обучают baseline.

## 4. Batch evaluation

```powershell
$env:LZT_EVALUATE_CATEGORY="all"
$env:LZT_EVALUATE_BATCH_SIZE="1000"
corepack pnpm --filter @lzt-market-plus/indexer run evaluate
```

Результаты:

- `price_evaluations`: median, Q25/Q75 thresholds, Q10/Q90 outer thresholds,
  verdict, confidence и scores;
- `explanations`: human-readable factors.

После обновления модели evaluator нужно запустить повторно, чтобы существующие строки
получили новые диапазоны.

## 5. Extension snapshot

```powershell
$env:LZT_EXTENSION_SNAPSHOT_MIN_BUCKET_SIZE="30"
corepack pnpm --filter @lzt-market-plus/indexer run snapshot
```

Результат:

```text
apps/extension/data/price-stats.snapshot.json
```

Exporter добавляет реальные квантили. Старые version-1 snapshots без квантилей
поддерживаются через bounded MAD fallback.

## 6. API

```powershell
corepack pnpm --filter @lzt-market-plus/api run build
corepack pnpm --filter @lzt-market-plus/api run start
```

```powershell
Invoke-RestMethod http://127.0.0.1:8787/health
Invoke-RestMethod http://127.0.0.1:8787/ready
Invoke-RestMethod http://127.0.0.1:8787/v1/items/242316734/price
```

Live lot:

```powershell
$body = @{ item = @{ item_id = 1; category = "steam"; price = 2500 } } | ConvertTo-Json -Depth 20
Invoke-RestMethod -Method Post -ContentType "application/json" -Body $body http://127.0.0.1:8787/v1/evaluate
```

## 7. Validation

```powershell
corepack pnpm build
corepack pnpm check:js
corepack pnpm test
```
