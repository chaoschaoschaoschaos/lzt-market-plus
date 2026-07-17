# LZT Market Plus

<p align="center">
  <img src="apps/extension/icons/logo.png" alt="LZT Market Plus" width="136" />
</p>

<p align="center">
  <strong>Open-source расширение для анализа цены и рисков лотов Lolzteam Market прямо на странице товара.</strong>
</p>

LZT Market Plus распознаёт категорию и характеристики лота, сравнивает его с релевантной рыночной выборкой, показывает ориентировочный диапазон цены и объясняет, какие признаки повлияли на результат.

> Оценка является ориентировочной. Когда данных недостаточно или они противоречат друг другу, расширение скрывает числовой ориентир вместо показа потенциально абсурдной цены.

## Что получает пользователь

- рыночный ориентир, типичный и внешний диапазоны;
- понятный вердикт: ниже рынка, в обычном диапазоне или выше рынка;
- разложение оценки по факторам;
- отдельные модели для игр, инвентаря, подписок, аудитории и внутриигровых валют;
- предупреждения о гарантии, восстановлении, активности, продавце и других рисках;
- работу прямо на странице лота без обязательного сервера, Node.js или PostgreSQL.

## Демонстрация

### Steam

![Анализ Steam-лота](docs/screenshots/steam.png)

### Supercell

![Анализ Supercell-лота](docs/screenshots/supercell.png)

### TikTok

![Анализ TikTok-лота](docs/screenshots/tiktok.png)

### Telegram

![Анализ Telegram-лота](docs/screenshots/telegram.png)

### Защита от недостоверной оценки

![Недостаточно данных для надёжной оценки](docs/screenshots/guardrails.png)

## Быстрая установка расширения

1. Скачайте ZIP расширения из раздела **GitHub Releases**.
2. Распакуйте архив в отдельную папку.
3. Откройте `chrome://extensions`.
4. Включите **Режим разработчика**.
5. Нажмите **Загрузить распакованное расширение**.
6. Выберите папку, в которой находится `manifest.json`.
7. Откройте любой лот LZT Market и обновите страницу.

Для базовой snapshot-оценки API-токен не требуется. Токен LZT можно добавить в настройках для расширенного анализа; он хранится только в `chrome.storage.local` текущего профиля браузера.

## Основные возможности

### Категорийная оценка

Сначала определяется категория из структурированных данных API и элементов страницы. Затем используются только соответствующие ей рыночные данные и признаки. Случайное слово `Steam` в интерфейсе не превращает Discord, Roblox или TikTok в Steam-лот.

Поддерживаются Steam, Telegram, Fortnite, Riot/Valorant/League of Legends, EA/Origin, Ubisoft, Minecraft, Supercell, Roblox, World of Tanks, Epic Games, Discord, TikTok, Instagram, Battle.net, HoYoverse, Rockstar/Social Club, Escape from Tarkov, VPN, Warface и другие категории bundled-индекса.

### Объяснимая цена

Панель показывает не только итоговое число, но и структуру расчёта:

```text
Рыночная база
+ особенности аккаунта
+ вклад инвентаря или игровой валюты
- поправки за риски
= итоговый ориентир
```

Один слабый признак не может бесконтрольно увеличить оценку. Крупный инвентарь, VP, Robux или Steam-библиотека учитываются только при достаточном качестве исходного сигнала.

### Защита от недостоверных результатов

Числовая оценка скрывается, когда:

- выборка слишком мала;
- категория не определена надёжно;
- рыночный диапазон нестабилен;
- один неподтверждённый признак формирует почти всю стоимость;
- модель расходится с ценой лота в десятки раз без независимых подтверждений.

Подробнее: [`docs/RELIABILITY_GUARDRAILS.md`](docs/RELIABILITY_GUARDRAILS.md).

### Steam и внутриигровые валюты

Для Steam используется смешанный якорь из рыночной статистики, истории покупок и best-effort storefront-цен выбранных игр. Обычная и скидочная стоимость не смешиваются, возвраты уменьшают покупательную историю, а магазинная стоимость библиотеки не переносится в цену аккаунта один к одному.

Поддерживаются VP, V-Bucks, Robux, RP, Supercell Gems, WoT Gold, Genesis Crystals и GTA$. Валюта сначала переводится в приблизительную стоимость пополнения в USD/RUB, после чего применяется консервативный коэффициент вторичного рынка.

Документация:

- [`docs/STEAM_LIBRARY_VALUATION.md`](docs/STEAM_LIBRARY_VALUATION.md)
- [`docs/VIRTUAL_CURRENCY_VALUATION.md`](docs/VIRTUAL_CURRENCY_VALUATION.md)
- [`docs/PRICING_MODEL.md`](docs/PRICING_MODEL.md)

## Как работает проект

```mermaid
flowchart LR
  A[Страница или API лота] --> B[Определение категории]
  B --> C[Извлечение признаков]
  C --> D[Рыночный snapshot или локальный API]
  D --> E[Категорийная модель цены]
  E --> F[Guardrails надежности]
  F --> G[Диапазон, факторы и предупреждения]
```

Расширение работает автономно на bundled snapshot. Дополнительные API, PostgreSQL и индексатор нужны только для обновления рыночных данных, накопления фактических продаж и локального live-анализа.

## Архитектура

```text
apps/
  extension/       Chrome MV3, интерфейс и автономная snapshot-оценка
  api/             локальный HTTP API, health/readiness и live evaluation
  indexer/         сбор, нормализация, статистика, sold data и snapshot

packages/
  pricing-core/    канонические формулы и диапазоны
  market-client/   LZT API transport и rate-limit handling
  shared/          общие типы
  db/              PostgreSQL migrations

tests/             unit, regression, fixtures и smoke tests
docs/              архитектура, модель, benchmark и эксплуатация
```

Подробнее: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Разработка

### Требования

- Node.js 22+
- pnpm 9.15.4
- PostgreSQL 17 — только для полного data pipeline
- Chrome/Chromium — для расширения

### Проверка исходников

```powershell
corepack pnpm install --frozen-lockfile
corepack pnpm check:public
corepack pnpm check
```

### Локальный pricing pipeline

```powershell
docker compose up -d postgres
$env:DATABASE_URL="postgres://lzt:lzt@127.0.0.1:5432/lzt_market_plus"
$env:LZT_TOKENS="token1,token2"
pnpm dev:indexer
```

Полная последовательность: [`docs/LOCAL_PRICE_PIPELINE.md`](docs/LOCAL_PRICE_PIPELINE.md).

### Benchmark фактических продаж

```powershell
node scripts/benchmark-pricing.mjs --input data/benchmark/holdout.jsonl
```

Отчёт включает MdAPE, MAPE, абсолютную ошибку, попадание продажи в диапазон, сравнение с ценой продавца и разбивку по категориям. Защита от утечки разрешает использовать только продажи, завершённые после даты snapshot.

Синтетический пример проверяет pipeline, но не используется как доказательство точности:

```powershell
npm run benchmark:example
```

Методика: [`docs/BENCHMARKING.md`](docs/BENCHMARKING.md).

## Безопасность и приватность

- токены и cookies не встроены в исходный код;
- токен расширения хранится локально в Chrome;
- Steam Store enrichment не получает LZT-токен, Steam cookies или содержимое страницы;
- проект не выполняет автоматические покупки;
- приватные HTML-страницы и реальные учётные данные запрещено коммитить.

Подробнее: [`SECURITY.md`](SECURITY.md).

## Ограничения

- активная цена объявления не равна фактической цене продажи;
- качество оценки зависит от размера и актуальности выборки;
- скрытые или неполные характеристики снижают уверенность;
- магазинная стоимость цифрового контента не равна ликвидной цене аккаунта;
- фактическая продажа может выйти за прогнозный диапазон.


## Участие в разработке

Смотрите [`CONTRIBUTING.md`](CONTRIBUTING.md). Ошибки оценки лучше сопровождать ссылкой на публичный лот, фактической категорией, ценой страницы и скриншотом панели без приватных данных.

## Лицензия

MIT — [`LICENSE`](LICENSE).
