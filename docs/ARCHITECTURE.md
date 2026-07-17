# Архитектура

## Два режима оценки

### Snapshot mode

```text
LZT page -> extension background -> LZT item API
         -> optional Steam Store appdetails enrichment + cache
         -> bundled/remote snapshot -> extension evaluator -> price panel
```

Не требует локального сервера. Snapshot содержит только агрегированную статистику и
не содержит токены, cookies или сырые приватные payloads.

### Database/API mode

```text
LZT API -> indexer -> NDJSON -> importer -> PostgreSQL
        -> category statistics -> batch evaluator -> API -> extension/client
```

Нужен для обновления модели, поиска по оценкам и live evaluation на серверной стороне.

## Компоненты

### `apps/extension`

- Chrome MV3 service worker;
- хранение пользовательского token в `chrome.storage.local`;
- получение открытого лота;
- snapshot fallback;
- best-effort Steam Store regular/current price enrichment;
- per-country/appid Store cache without Steam cookies;
- UI verdict/range/explanations;
- дополнительные seller/trust/snipe/purchase modules.

### `apps/api`

- `/health` без БД;
- `/ready` с PostgreSQL probe;
- live normalization и evaluation;
- чтение batch evaluation;
- фильтрация и сортировка оценок;
- безопасная сериализация ошибок.

### `apps/indexer`

- light/deep collection;
- NDJSON import;
- category/origin normalization;
- feature extraction;
- robust quantiles;
- batch evaluation;
- export компактного extension snapshot.

### `packages/pricing-core`

Канонический источник формул:

- quantiles;
- robust ranges;
- verdicts;
- Steam library valuation;
- segmentation/rules.

### `packages/market-client`

- token pool;
- cooldown;
- parsing rate-limit metadata;
- fail-fast при отсутствии активных credentials.

### `packages/db`

- SQL migration;
- raw/normalized/snapshot/stat/evaluation tables.

## Границы ответственности

- Pricing core не делает HTTP-запросов.
- Extension не подключается к PostgreSQL.
- Market client не формирует UI verdict.
- Raw credentials не попадают в normalized features.
- Store retail value и marketplace account value хранятся отдельно.
- Одинаковые признаки не должны одновременно полностью входить в content value и в
  крупную post-bucket adjustment.

## Совместимость snapshots

Snapshot version 1 остаётся читаемым, но был рассчитан на старой шкале Steam
`content_value`. Extension выбирает его бакет через legacy-transform и снижает
confidence на 12%, чтобы не сравнивать новую стоимость библиотеки со статистикой
другого масштаба.

Новый exporter пишет version 2 и `pricingModelVersion: steam-library-v2`. Для обоих
форматов `q10Log`, `q25Log`, `q75Log`, `q90Log` остаются опциональными; при их
отсутствии используется bounded MAD fallback.
