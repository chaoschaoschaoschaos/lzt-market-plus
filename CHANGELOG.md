# Changelog

## 0.6.3 / Extension 1.5.1

- Cleaned the public source tree and removed local-only publication materials and obsolete design prototypes.
- Simplified contributor commands so Windows users can run pnpm through Corepack without modifying `Program Files`.
- Anonymized regression examples and documentation identifiers.
- No extension runtime or pricing behavior changed.

## 0.6.1 / Extension 1.5.1

- Added reliability guardrails that hide a numeric estimate when evidence is too small, contradictory or unstable.
- Added a limited-confidence mode that shows a preliminary range without a strong cheap/expensive verdict.
- Added checks for extreme listing gaps, invalid/wide ranges, oversized calibration jumps, unknown categories and single-factor dominance.
- Added client-side fallback guardrails so local/API evaluations cannot bypass the safety layer.
- Added regression tests for absurd six-figure estimates and strong independently verified inventory values.

## 0.6.0 / Extension 1.5.0

- Added a reproducible holdout benchmark for actual sale prices.
- Added MdAPE, MAPE, range coverage, category breakdowns, leakage protection and Markdown/JSON reports.
- Added benchmark documentation and synthetic pipeline fixtures.

## 0.5.1 / Extension 1.4.1

- Исправлено позиционирование панели на страницах, где ценник расположен в DOM до заголовка.
- Панель больше не может вставиться выше названия лота.
- Приоритет остаётся за строкой действий; безопасный fallback ставится после блока заголовка.
- Добавлен регрессионный тест размещения панели.

## 0.5.0 / Extension 1.4.0

- Добавлен отдельный слой фактических продаж и миграция `0003_sold_market_evidence.sql`.
- Snapshot v3 хранит активные предложения и продажи раздельно и смешивает их с повышенным весом продаж.
- Панель показывает количество продаж/объявлений и разложение ориентира по этапам.
- Добавлен единый парсер категорийных сигналов и HTML-фикстуры Discord, TikTok, Supercell, Roblox и Valorant.
- Добавлены импорт исходов лотов и построение статистики проданных лотов.
- Добавлены регрессионные тесты рыночной базы, разложения цены и HTML-парсинга.

## 0.4.3 / Extension 1.3.3

- Discord cards now show Nitro duration, boosts, friends and servers; follower metrics are no longer used for Discord accounts.
- TikTok follower counts are extracted from listing titles such as `1000+ подписчиков` and materially affect valuation.
- Added Brawl Stars title parsing for brawlers, max-power progress, gems, double primes and registration year.
- Added a snapshot outlier guard that rejects obviously corrupt flat category segments such as the six-figure Supercell resale baseline.
- Roblox valuation now reads inventory value, RAP, gamepasses, AllTimeDonate, balance and offsale count in Robux and converts them to a bounded USD/RUB resale range.
- Added category-specific value calibration for Discord subscriptions, TikTok audiences, Brawl Stars progress and Roblox assets.

## 0.4.2 / Extension 1.3.2

- Removed redundant category-comparison explanations from the user panel.
- Removed the `Рынок сравнения` metric; category matching remains internal.
- Category cards now contain only concrete item attributes, valuation inputs and warnings.

## 0.4.1 / Extension 1.3.1

- Added category-aware virtual-currency valuation in USD and RUB.
- Added live page USD/RUB rate extraction from the listing header.
- Valorant VP inventory now calibrates the market range instead of being treated as a raw ruble amount.
- Added V-Bucks, Robux, RP, Supercell Gems, WoT Gold, MiHoYo crystals and GTA$ heuristic models.

## 0.4.0 / Extension 1.3.0

- Исправлено определение категории: расширение больше не сканирует весь текст страницы и не принимает общую кнопку Steam за категорию товара.
- Категория из API товара теперь имеет приоритет над DOM-подсказками и случайными полями другой категории.
- Добавлены понятные профили для всех категорий bundled-индекса: Steam, Telegram, Fortnite, Riot/Valorant/LoL, EA, Ubisoft, Minecraft, Supercell, Roblox, WoT/Blitz, Epic Games, Discord, TikTok, Instagram, Battle.net, HoYoverse, Rockstar, Tarkov, VPN, AI-сервисы, подарки и остальных.
- Steam-поля и Steam Store enrichment теперь запускаются только для настоящих Steam-лотов.
- Панель явно показывает текущую категорию и рынок сравнения.
- Добавлены категорийные признаки и умеренные поправки: скины/ранги Valorant и LoL, косметика Fortnite, Roblox limiteds/RAP, аудитория соцсетей, срок подписок и другие доступные поля.
- Добавлены регрессионные тесты, запрещающие перезапись Fortnite/Telegram и других категорий stale Steam-полями.

## 0.3.8 / Extension 1.2.8

- Переписан текст панели оценки на понятный пользовательский язык.
- Убраны внутренние коды сегментов, бакетов и статистические термины из основной панели.
- Проценты отклонения теперь объясняются словами: выше или ниже оценки.
- Блоки Steam-библиотеки, похожих лотов и поправок объясняют, что именно повлияло на цену.
- Индикатор confidence подписан как «Уверенность».

## 0.3.7 / Extension 1.2.7

- Fixed listing price drift after the extension panel is inserted.
- The canonical `#price[data-value]` value is captured before rendering and locked for the whole evaluation cycle.
- API enrichment and repeated DOM passes can no longer replace the buyer-visible listing price.
- Canonical price nodes are no longer rejected merely because a broad ancestor also contains the LZT+ panel.

## 0.3.6 / Extension 1.2.6

- Fixed the actual regression on a Steam regression fixture: the listing price `2 985 ₽` was already parsed correctly; the wrong value was the fair-market estimate produced by the legacy bundled snapshot.
- Increased Steam library transfer-value rates when regional game value is backed by matching purchase history and visible spend evidence.
- Added a Steam calibration layer that combines legacy market comparables with the independent library resale interval instead of letting the old snapshot erase the 17 478 ₽ library signal.
- For the regression fixture (`17 478 ₽` games, `17 478 ₽` purchases, 29 games, resale stealer, no Prime), the model now returns a normal range that includes `2 985 ₽` rather than `823–1 494 ₽ / very overpriced`.
- Added an exact regression test for the page classification, listing price and resulting range.


## 0.3.5 / Extension 1.2.5

- Fixed LZT listing price extraction to use the canonical item DOM source first: `.marketItemPrice .price.currencyPrice #price[data-value]`.
- Added debug exposure `window.__LZTP_CANONICAL_PRICE_CANDIDATES__` for verifying the exact price node used by the extension.
- Kept broad text/DOM heuristics only as fallback when the canonical LZT price node is missing.

## 0.3.4 / Extension 1.2.4

- Fixed listing price extraction on LZT item pages by reading visible text-node ranges instead of broad container text.
- Prioritizes the top-right visible RUB price with adjacent approximate USD text, e.g. `206 ₽ / ~ $2.65`.
- Excludes transaction stats, Steam library totals, LZT+ panel text, fair-value ranges and other non-listing RUB amounts from listing-price detection.
- Adds `window.__LZTP_LAST_PRICE_CANDIDATES__` debug output with scored price candidates for troubleshooting.

## 0.3.3 / Extension 1.2.3

- Fixed visible listing price detection on LZT item pages.
- The extension now prioritizes the ruble price near the item header and title, not API fallback fields or Steam/statistics blocks.
- Excludes transaction statistics, Steam library value, purchase sum and the extension's own price panel from price parsing.
- Builds the page snapshot before inserting the loading panel so the parser cannot read its own UI.

## 0.3.2 / Extension 1.2.2

- Fixed page-only Steam valuation when the LZT API token is missing or the API response lacks Steam monetary fields.
- The content script now parses visible transaction statistics such as `Общая сумма игр`, `Сумма покупок` and `Всего потрачено` from the item page before snapshot evaluation.
- Added visible-title Steam app hints for common games such as CS2, Terraria and Phasmophobia so Store enrichment can price title-listed games.
- Fixed false Rust-stats detection from the word `статус` in phrases like `БЕЗ ПРАЙМ-СТАТУСА`.
- `No Prime` / `Без прайм` now explicitly prevents CS2 Prime from being inferred from title text.

## 0.3.1 / Extension 1.2.1

- Fixed visible item price detection on LZT lot pages. The DOM listing price now wins over API fallback money fields when they disagree.
- Prefer ruble/public listing money fields (`rub_price`, `priceWithSellerFee`) before plain API `price` in API, snapshot and indexer paths.
- Hardened the content script price parser so it ignores the extension panel itself, market range text and account balance/noise blocks.

## 0.3.0 — 2026-07-16

### Steam pricing

- Added best-effort Steam Store pricing from `steam_full_games` app IDs.
- Kept regular and current sale prices as separate values.
- Added representative sampling, per-country/app cache, timeout and safe fallback.
- Added currency, priced-game count, sample coverage and library coverage metadata.
- Limited the effect of temporary discounts on the long-term library anchor.
- Added Store fields to extension, API and indexer feature output.

### Market ranges

- Added explicit snapshot model versions.
- Version-1 snapshots now use their original content transform and reduced confidence.
- Version-2 snapshots use `steam-library-v2` buckets directly.
- Fixed the snapshot validator to accept both supported versions.

### UI and quality

- Steam cards now show ordinary replacement cost, current discounted cost and coverage.
- Store cache is included in periodic and manual cache cleanup.
- Expanded the test suite from 14 to 20 tests.
- Added detailed architecture, security and valuation documentation.

## 0.2.0 — 2026-07-16

### Pricing

- Replaced double-counted Steam library formula with a blended retail/transaction anchor.
- Refunds now reduce net purchase evidence.
- Added relevant-game and game-count quality signals.
- Added diminishing resale contribution ranges with soft caps.
- Added Q10/Q25/Q75/Q90 support across core, API, indexer and extension snapshots.
- Typical range is now Q25–Q75; outer range is Q10–Q90.
- Added `cheap` verdict and bounded MAD fallback for old snapshots.
- Reduced duplicated Steam/Rust/CS2 manual adjustment weights.

### UI

- Removed WIP explanation cards.
- Added actual Steam library, market bucket and risk explanations.
- Added outer range display and support for `cheap`.

### Quality

- Added Steam model parity tests across TypeScript, extension ESM and indexer CJS.
- Expanded test suite from 9 to 14 tests.
- Added detailed Steam model and API documentation.
