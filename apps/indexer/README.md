# LZT Market Plus Indexer

Indexer собирает разрешённые market payloads, сохраняет NDJSON, импортирует данные в
PostgreSQL и строит статистику для pricing engine.

## Токены

Передавайте токены только через окружение:

```powershell
$env:LZT_TOKENS="token1,token2,token3"
node .\apps\indexer\src\light-index.js
```

Не вставляйте token в исходный код и не коммитьте `.env`.

## Полный pipeline

```powershell
node .\apps\indexer\src\light-index.js
node .\apps\indexer\src\import-light-index.js
node .\apps\indexer\src\compute-price-stats.js
node .\apps\indexer\src\evaluate-prices.js
node .\apps\indexer\src\export-extension-snapshot.js
```

### Light index

Пишет:

```text
data/light-index.ndjson
data/light-index-checkpoint.json
```

Checkpoint позволяет продолжить после остановки.

### Import

- применяет все SQL migrations по порядку;
- сохраняет raw payload;
- создаёт normalized item;
- рассчитывает Steam library range без двойного счёта;
- сохраняет snapshots цены и признаков.

### Statistics

Для каждого comparable bucket рассчитываются:

```text
n, median_log, q10_log, q25_log, q75_log, q90_log, mad_log
```

### Evaluation

Batch evaluator использует pricing-core, сохраняет median, типичный Q25–Q75 диапазон,
внешний Q10–Q90 диапазон, confidence, verdict и explanations.

### Snapshot export

Создаёт компактный файл:

```text
apps/extension/data/price-stats.snapshot.json
```

Snapshot не содержит tokens и raw account credentials.

## Rate limits

Collector соблюдает cooldown и `429`. Частота запросов должна соответствовать текущим
условиям LZT API. Несколько токенов используются как контролируемый pool, а не для
обхода ограничений.
