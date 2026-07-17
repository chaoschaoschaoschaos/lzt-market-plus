# HTTP API

Локальный API обслуживает live и сохранённые оценки из PostgreSQL.

```text
http://127.0.0.1:8787
```

## Health

```http
GET /health
```

Не открывает соединение с БД.

```json
{ "ok": true }
```

## Readiness

```http
GET /ready
```

```json
{
  "ok": true,
  "database": "ready"
}
```

## Live evaluation

```http
POST /v1/evaluate
Content-Type: application/json
```

```json
{
  "item": {
    "item_id": 990010,
    "category": "steam",
    "item_origin": "resale",
    "price": 2900,
    "steam_country": "RU",
    "steam_total_games_rub": 100000,
    "steam_total_purchased_rub": 25000,
    "steam_total_refunds_rub": 5000,
    "steam_game_count": 100,
    "steam_relevant_game_count": 40
  }
}
```

Response:

```json
{
  "ok": true,
  "data": {
    "itemId": "990010",
    "item": {
      "category": "steam",
      "origin": "resale",
      "segmentKey": "steam|resale",
      "price": 2900,
      "contentValue": 5100,
      "features": {
        "steam_library_retail_rub": 100000,
        "steam_library_regular_retail_rub": 100000,
        "steam_library_current_retail_rub": 72000,
        "steam_library_net_spend_rub": 20000,
        "steam_library_effective_retail_rub": 75400,
        "steam_library_resale_low": 1500,
        "steam_library_resale_median": 3200,
        "steam_library_resale_high": 5600,
        "steam_library_confidence": 1,
        "steam_library_source": "store+transactions",
        "steam_store_priced_game_count": 20,
        "steam_store_sale_ratio": 0.72,
        "steam_store_sample_coverage": 0.8333,
        "steam_store_price_coverage": 0.7143,
        "steam_store_library_coverage": 0.2857,
        "steam_store_currency": "RUB",
        "steam_store_observed_at": "2026-07-16T09:00:00.000Z"
      }
    },
    "evaluation": {
      "fairPrice": 3100,
      "lowThreshold": 2400,
      "highThreshold": 4100,
      "fairRange": {
        "low": 2400,
        "median": 3100,
        "high": 4100,
        "p10": 1800,
        "p90": 5600
      },
      "verdict": "normal",
      "robustZ": -0.18,
      "overpricedScore": 0.19,
      "underpricedScore": 0.25,
      "confidence": 0.91,
      "bucketKey": "content:1501-5000|age:3-7y|games:51+",
      "bucketSize": 428,
      "evaluatedAt": "2026-07-16T09:00:00.000Z"
    },
    "explanations": [
      {
        "factor": "steam.library-range",
        "direction": 1,
        "weight": 0,
        "text": "Steam-библиотека учитывается диапазоном без сложения retail и purchase history."
      }
    ],
    "source": "live"
  }
}
```

Числа в примере иллюстративные. Реальный результат зависит от текущего snapshot/БД.
Поля `steam_store_*` появляются, когда клиент передал `steam_store_pricing` после
публичного Store enrichment. Сам API не требует этого объекта и сохраняет корректный
fallback на LZT aggregates.

## Stored item

```http
GET /v1/items/{item_id}/price
GET /v1/items/{item_id}/evaluation
```

Возвращает последнюю batch-оценку из `price_evaluations` вместе с нормализованными
признаками и explanations.

## Search

```http
GET /v1/evaluations?category=steam&verdict=cheap&limit=25
```

Параметры:

| Параметр | Значения |
|---|---|
| `category` | категория, default `steam` |
| `verdict` | `underpriced`, `cheap`, `normal`, `overpriced`, `very_overpriced` |
| `origin` | normalized origin |
| `minPrice`, `maxPrice` | неотрицательные числа |
| `limit` | default 25, max 100 |
| `sort` | `overpriced`, `underpriced`, `confidence`, `price_asc`, `price_desc` |

## Ошибки

```json
{
  "ok": false,
  "errors": ["stats_not_found"]
}
```

Основные статусы:

- `400` — неверные параметры или payload;
- `404` — item/statistics не найдены;
- `413` — payload больше 2 MB;
- `500` — внутренняя ошибка;
- `503` — БД не готова.
