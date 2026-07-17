# LZT Market Plus Extension

Chrome/Chromium MV3-расширение для LZT Market.

## Price Intelligence

На странице лота расширение:

1. Получает item payload через background service worker.
2. Нормализует категорию и origin.
3. Вычисляет category-specific features.
4. Выбирает похожий бакет из bundled/remote snapshot.
5. Показывает median, Q25–Q75, Q10–Q90, confidence и explanations.

Для Steam отдельно отображаются:

- обычная стоимость замены библиотеки;
- текущая стоимость с учётом наблюдаемых скидок;
- число игр с найденной ценой и покрытие библиотеки;
- чистая история покупок после возвратов;
- количество и доля релевантных игр;
- консервативный диапазон вклада библиотеки в цену аккаунта;
- инвентарь, Prime, игровые часы, ранги и риски.

Полная стоимость игр не показывается как цена аккаунта и не складывается с purchase history.

### Steam Store enrichment

Расширение извлекает `appid` из `steam_full_games`, выбирает до 24 игр и запрашивает
публичные storefront-данные `store.steampowered.com/api/appdetails`. Ответы кэшируются
на 24 часа. Обычная и скидочная цены хранятся отдельно; временная скидка влияет на
долгосрочный якорь ограниченно. Store-запросы не используют cookies или Steam login,
а любая ошибка приводит к fallback на агрегаты LZT без поломки панели.

## Остальные модули

| Модуль | Назначение |
|---|---|
| Снайпер | Сохраняет фильтр, периодически ищет новые лоты и отправляет уведомление; автопокупки нет |
| Панель продавца | Быстрые действия со своим лотом |
| Trust Lens | Контекст продавца: продажи, активные лоты, restore percent |
| Коды покупок | Удобное получение доступных кодов купленного лота |

## Установка

1. Откройте `chrome://extensions`.
2. Включите Developer mode.
3. Нажмите Load unpacked.
4. Выберите `apps/extension`.
5. Откройте options page и сохраните LZT API token.

Токен хранится в `chrome.storage.local`. В исходном коде token отсутствует.

## Snapshot и local API

Production manifest работает с локальным snapshot без обязательного сервера.
`manifest.dev.json` разрешает localhost для разработки с API fallback.

Настройки находятся в `src/config.js`:

- `PRICE_STATS_SNAPSHOT_URL` — optional remote snapshot;
- `PRICE_STATS_REFRESH_MS` — период проверки;
- `ENABLE_LOCAL_API_FALLBACK` — local API fallback;
- `LOCAL_API_BASE` — адрес API;
- `ENABLE_STEAM_STORE_PRICES` — live Store enrichment;
- `STEAM_STORE_MAX_GAMES` — максимальный размер выборки;
- `STEAM_STORE_CACHE_TTL_MS` — срок хранения Store-ответа.

## Rate limits

Все LZT API-запросы централизованы в service worker, проходят через очередь и cache.
Расширение не пытается обходить rate limits и не делает массовую оценку всех карточек
листинга одновременно.

## Диагностика

- Content script: DevTools страницы, фильтр `[LZT+]`.
- Service worker: `chrome://extensions` → LZT Market Plus → Service worker.
- При отсутствии статистики панель показывает причину вместо выдуманной оценки.

## Структура pricing runtime

```text
src/pricing/
  snapshot-evaluator.js  normalization, bucket selection, explanations
  price-range.js         Q10/Q25/median/Q75/Q90 runtime
  steam-library.js       Steam library valuation runtime
  steam-store-client.js  live regular/current Store prices and cache
```

Каноническая TypeScript-модель находится в `packages/pricing-core`; parity проверяется
автотестами.
