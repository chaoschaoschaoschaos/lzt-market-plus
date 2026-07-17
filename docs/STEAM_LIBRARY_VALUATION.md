# Оценка стоимости Steam-библиотеки

## Зачем нужна отдельная модель

Стоимость игр в Steam, текущая цена аккаунта на LZT и стоимость инвентаря — разные
величины. Лицензии нельзя просто сложить и объявить результат ценой аккаунта:
покупатель получает риск восстановления, региональные ограничения, разную ценность
игр и рынок с собственной ликвидностью.

`evaluateSteamLibrary()` поэтому возвращает сразу несколько независимых показателей:

| Поле | Смысл |
|---|---|
| `regionalRetailRub` | агрегат стоимости игр из LZT payload |
| `regularRetailRub` | оценка полной стоимости замены библиотеки по обычным ценам |
| `currentRetailRub` | оценка стоимости замены с текущими скидками Steam |
| `effectiveRetailRub` | устойчивый долгосрочный якорь модели |
| `resaleRange.low/median/high` | вклад библиотеки в цену аккаунта, а не цена игр |
| `confidence` | полнота и согласованность доступных сигналов |

Каноническая реализация находится в:

```text
packages/pricing-core/src/steam-library.ts
```

Runtime-копии для расширения и индексатора генерируются из неё и проверяются на
полное совпадение автотестом.

## Источники данных

### LZT item payload

Модель читает:

- `steam_total_games_rub` — региональный агрегат стоимости игр;
- `steam_total_purchased_rub` — история покупок;
- `steam_total_refunds_rub` — возвраты;
- `steam_total_gifts_rub` и `steam_total_ingame_rub` — объясняющие сигналы;
- `steam_game_count`, `steam_relevant_game_count`;
- `steam_full_games.list` — `appid`, название и playtime;
- `steam_country` — регион аккаунта.

Стоимость Steam-инвентаря (`steam_inv_value`, `steam_cs2_inv_value` и аналоги)
учитывается отдельно и не считается стоимостью игр.

### Live Steam Store enrichment

Когда `steam_full_games.list` содержит `appid`, расширение делает best-effort запросы
к публичному storefront endpoint:

```text
https://store.steampowered.com/api/appdetails
```

Это не стабильный Steamworks-контракт, поэтому слой спроектирован как необязательное
обогащение:

1. Выбираются до 24 игр: наиболее сыгранные плюс равномерная выборка остальных.
2. Запросы группируются в небольшие batch; неполный batch дозапрашивается по одному.
3. Ответ кэшируется в `chrome.storage.local` на 24 часа по стране и `appid`.
4. Сбой, timeout, отсутствие цены или блокировка региона не ломают оценку.
5. При ошибке модель использует агрегаты LZT.
6. Cookies и Steam-сессия не читаются и не отправляются.

Настройки находятся в `apps/extension/src/config.js`:

```text
ENABLE_STEAM_STORE_PRICES
STEAM_STORE_MAX_GAMES
STEAM_STORE_BATCH_SIZE
STEAM_STORE_TIMEOUT_MS
STEAM_STORE_CACHE_TTL_MS
```

## Обычная цена и цена по скидке

Store observation хранит отдельно:

```text
regularTotalMinor / currentTotalMinor          суммы реально оценённой выборки
averageRegularMinor / averageCurrentMinor      средняя цена оценённых paid games
regularEstimatedTotalMinor                     оценка полной paid-библиотеки
currentEstimatedTotalMinor                     та же оценка с текущими скидками
saleRatio                                       current / regular
sampleCoverage                                  requested / all library games
priceCoverage                                   priced / requested
libraryCoverage                                 priced / all library games
currency, observedAt
```

Для больших библиотек используется стратифицированная выборка:

- до 25% лимита (не более 6 игр) — самые сыгранные, каждая с весом `1`;
- остальной лимит — равномерная выборка из оставшейся библиотеки;
- каждой representative-игре назначается вес
  `remainingLibrarySize / representativeSampleSize`.

Оценка полной суммы строится взвешиванием только реально распознанных paid games:

```text
estimatedRegular = sum(regularPrice_i * populationWeight_i)
estimatedCurrent = sum(currentPrice_i * populationWeight_i)
```

Бесплатные игры дают нулевой вклад. Недоступные и ответы другой валюты не
экстраполируются как платные и не считаются бесплатными: они уменьшают
`priceCoverage` и, следовательно, доверие к Store-оценке. Такой подход не умножает
среднюю цену самых сыгранных игр на всю библиотеку.

Абсолютные Store-суммы используются только для `RUB`. Для другой валюты модель не
выдумывает курс: сохраняются metadata и относительный скидочный сигнал, а абсолютным
якорем остаются RUB-агрегаты LZT.

### Смешивание Store и LZT

Надёжность Store-выборки:

```text
reliability = 0.55 * sampleCoverage
            + 0.30 * priceCoverage
            + 0.15 * libraryCoverage
```

Если есть и Store estimate, и LZT aggregate:

```text
boundedStore = clamp(storeEstimatedRegular,
                     0.40 * lztRegionalRetail,
                     3.00 * lztRegionalRetail)
storeWeight = clamp(0.12 + 0.33 * reliability, 0.12, 0.45)
regularRetail = (1 - storeWeight) * lztRegionalRetail
              + storeWeight * boundedStore
```

Даже сильно расходящаяся Store-экстраполяция не может вытеснить LZT-якорь или
увеличить его на порядок. Если агрегата LZT нет, partial Store estimate дополнительно
сжимается коэффициентом `0.55 + 0.45 * reliability`.

`currentRetail` рассчитывается отдельно по отношению estimated current/regular. Так
интерфейс показывает, сколько сопоставимая библиотека стоила бы сегодня, не подменяя
этим долгосрочную стоимость аккаунта.

## Почему распродажа не обрушает оценку аккаунта

Текущая скидка временна. Пользователь должен видеть актуальную стоимость покупки игр
сегодня, но долгосрочный рыночный вклад библиотеки не должен падать на 50–90% из-за
одной распродажи.

Влияние скидки на устойчивый якорь ограничено:

```text
longTermStoreRatio = 0.82 + 0.18 * min(saleRatio, 1)
saleAdjustedRetail = regularRetail
                   * (1 - reliability + reliability * longTermStoreRatio)
```

Даже при полностью надёжной выборке скидочная цена может сдвинуть долгосрочный якорь
максимум на 18%. При частичной выборке влияние пропорционально меньше.

## История покупок без двойного счёта

Сначала вычитаются возвраты:

```text
netPurchased = max(0, totalPurchased - totalRefunds)
```

`regularRetail` и `netPurchased` описывают пересекающуюся стоимость одной библиотеки,
поэтому они смешиваются, а не складываются:

```text
normalizedSpend = clamp(netPurchased,
                        0.15 * saleAdjustedRetail,
                        1.05 * saleAdjustedRetail)

effectiveRetail = 0.72 * saleAdjustedRetail
                + 0.28 * normalizedSpend
```

Если доступен только один сигнал, он становится якорем самостоятельно.

## Количество и качество игр

`gameCount` берётся как максимум из явного количества, `steam_full_games.total`,
числа элементов списка и доступных Store-признаков.

`relevantGameCount` предпочитает явное поле LZT. При его отсутствии используется
консервативный максимум из платных игр, игр с минимум двумя часами playtime и числа
игр с доступной Store-ценой. Результат никогда не превышает `gameCount`.

```text
relevantRatio = relevantGameCount / gameCount
countSignal = log1p(gameCount) / log1p(200)
qualitySignal = 0.7 * relevantRatio + 0.3 * countSignal
```

Большое количество бесплатных или неактивных игр само по себе не должно резко
повышать стоимость.

## Диапазон вклада библиотеки

К `effectiveRetail` применяются коэффициенты ликвидности:

```text
lowRate    = 1.2% + 1.2% * qualitySignal
medianRate = 2.8% + 2.4% * qualitySignal
highRate   = 5.2% + 3.8% * qualitySignal
```

Затем используется мягкое насыщение:

```text
softCap(x, cap) = cap * (1 - exp(-x / cap))
```

| Граница | Soft cap |
|---|---:|
| low | 22 000 ₽ |
| median | 38 000 ₽ |
| high | 65 000 ₽ |

Это не жёсткая отсечка: дорогая библиотека продолжает увеличивать оценку, но с
убывающей отдачей.

## Как диапазон аккаунта соединяется с рынком

`resaleRange.median` входит в `content_value`, который выбирает бакет похожих лотов.
Итоговая цена не равна этому числу. Она строится по фактическому распределению цен
в выбранном сегменте:

- `Q25–Q75` — типичный диапазон;
- `Q10–Q90` — внешний рыночный диапазон;
- median — центральная оценка;
- MAD — резервный устойчивый разброс для старых snapshots.

После выбора бакета игровые признаки получают только небольшие ограниченные
поправки, чтобы не посчитать одну и ту же ценность второй раз.

## Совместимость snapshots

Snapshot версии 1 был построен на старом `content_value`. Новая модель не сравнивает
свои значения с его бакетами напрямую: extension временно применяет legacy-transform
для выбора бакета и снижает confidence на 12%.

Новый exporter создаёт:

```json
{
  "version": 2,
  "pricingModelVersion": "steam-library-v2"
}
```

После пересборки статистики compatibility mode отключается автоматически.

## Что модель намеренно не делает

- не складывает обычную Store-цену, скидочную цену и историю покупок;
- не переносит 100% стоимости лицензий в цену аккаунта;
- не считает инвентарь стоимостью библиотеки;
- не конвертирует валюты по выдуманному или устаревшему курсу;
- не требует Steam cookies или авторизации;
- не блокирует интерфейс, если Store недоступен;
- не выдаёт точную цену при недостатке рыночной выборки.

## Проверки

```text
npm test
```

Тесты покрывают:

- parity core/extension/indexer;
- возвраты и отсутствие двойного счёта;
- парсинг paid/free/unavailable Store records;
- обычную и текущую цену;
- доминирующую валюту;
- sample/price/library coverage;
- масштабирование Store-выборки на полную библиотеку;
- ограниченное влияние временной скидки;
- корректный fallback без Store;
- совместимость snapshot v1.

## Калибровка на новых данных

Эвристические коэффициенты должны изменяться только после накопления наблюдений:

1. собрать цену, origin, регион, признаки библиотеки и дату;
2. отделить активные объявления от вероятно завершённых;
3. пересчитать квантили по сегментам и content buckets;
4. измерить MAE/MAPE и coverage Q25–Q75/Q10–Q90 вне обучающей выборки;
5. проверить монотонность по региону, качеству библиотеки и ликвидности;
6. выпустить новый `pricingModelVersion` и migration note.
