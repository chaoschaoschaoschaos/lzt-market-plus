# Модель оценки цены

## Цель

Модель отвечает не на вопрос «сколько аккаунт обязан стоить», а на три более
проверяемых вопроса:

1. С какими лотами его корректно сравнивать?
2. Где находится типичный диапазон цен этих лотов?
3. Какие наблюдаемые факторы сдвигают диапазон вверх или вниз?

## Сегментация

```text
segment_key = derived_category + "|" + normalized_origin
```

Steam, Telegram, Riot и другие категории никогда не попадают в одну глобальную
выборку. `resale`, `brute`, `self_reg`, `personal` и другие origin также разделяются.

Для Riot выводится производная категория:

- `valorant`, если есть значимые `riot_valorant_*` поля;
- `league-of-legends`, если есть `riot_lol_*` поля;
- `riot` в остальных случаях.

## Нормализованные признаки

Общие:

- возраст аккаунта;
- давность активности;
- origin;
- гарантия;
- доверие продавца;
- email type/provider;
- risk flags.

Steam:

- инвентарь;
- диапазон вклада библиотеки;
- количество и релевантность игр;
- CS2 Prime, часы, медали, Elo, FACEIT;
- Rust hours/skins;
- Steam level;
- баны и ограничения.

Steam-библиотека рассчитывается по отдельной модели без двойного счёта:
[`STEAM_LIBRARY_VALUATION.md`](STEAM_LIBRARY_VALUATION.md).

## Content value

`content_value` нужен прежде всего для выбора похожего рыночного бакета. Для Steam:

```text
content_value = inventory
              + steam_library_resale_median
              + conservative game-specific values
```

После попадания в content bucket те же признаки не должны повторно получать большие
ручные надбавки. Поэтому логарифмические поправки за Prime, Rust, часы и уровень
ограничены и играют роль небольшого уточнения, а не второго полного расчёта стоимости.

## Рыночная статистика

Цена преобразуется:

```text
x = log1p(price)
```

Для каждого бакета сохраняются:

```text
n
median_log
q10_log
q25_log
q75_log
q90_log
mad_log
```

Квантили устойчивее среднего к дорогим выбросам и лучше описывают асимметричный рынок.

## Иерархический backoff

Наиболее узкий бакет выбирается первым, например:

```text
segment + content + age + games
segment + content + age
segment + content
segment
```

Узкий бакет отклоняется, если его медиана аномально ниже широкого content-bucket при
большой рыночной выборке. Минимальный размер для production snapshot по умолчанию — 30.

## Поправки

Поправки складываются в log-space:

```text
adjustmentLog = sum(weight_i)
adjustedQuantile = baseQuantile + adjustmentLog
```

Положительные примеры:

- гарантия;
- старый аккаунт;
- сильная история продавца;
- Prime/рейтинг/уровень как небольшой residual signal.

Отрицательные:

- trade/community ban;
- market restrictions;
- seller banned;
- spam block;
- повышенный farm/brute risk.

Каждая поправка возвращается в `explanations`. Вес `0` используется для важных
объяснений, которые уже учтены в бакете и не должны сдвигать цену повторно.

## Диапазоны

После поправок:

```text
outerLow  = adjusted Q10
normalLow = adjusted Q25
fairPrice = adjusted median
normalHigh = adjusted Q75
outerHigh = adjusted Q90
```

Вердикт:

| Условие | Verdict |
|---|---|
| price < Q10 | `underpriced` |
| Q10 <= price < Q25 | `cheap` |
| Q25 <= price <= Q75 | `normal` |
| Q75 < price <= Q90 | `overpriced` |
| price > Q90 | `very_overpriced` |

`fairRange.low/high` — типичный коридор Q25–Q75.
`fairRange.p10/p90` — внешний коридор рынка.

## Fallback без квантилей

Старые snapshots могут содержать только median и MAD. В этом случае квантили
аппроксимируются через robust sigma:

```text
sigma = max(1.4826 * MAD, 0.08)
Q25/Q75 ~= median ± 0.67449 * sigma
Q10/Q90 ~= median ± 1.28155 * sigma
```

Маленькая выборка умеренно расширяет диапазон. При этом отклонения ограничены:

```text
Q25/Q75: не дальше ±0.9 log units от median
Q10/Q90: не дальше ±1.5 log units от median
```

Это защищает интерфейс от диапазонов в десятки раз шире медианы.

## Confidence

Confidence объединяет:

- логарифмически нормализованный размер выборки;
- ширину IQR;
- наличие реальных квантилей вместо MAD fallback.

Высокий confidence означает устойчивую статистическую выборку, а не гарантию продажи
по указанной цене.

## Ограничения

- Listing price — не confirmed sale price.
- Исчезновение лота лишь косвенно указывает на продажу.
- Ручные поправки требуют периодической data-driven калибровки.
- Новые категории должны иметь собственные признаки и backoff-правила.
- ML может быть только вторым мнением, пока не доказано улучшение out-of-sample метрик
  и coverage диапазонов.
