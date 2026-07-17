# HTML-фикстуры страниц лотов

Реальные фрагменты страниц лежат в `tests/fixtures/market`. Они используются как регрессионные тесты парсера и защищают категории друг от друга.

Сейчас покрыты:

- Discord Nitro;
- TikTok с подписчиками и стримами;
- Brawl Stars / Supercell;
- Roblox с Robux, RAP, Game Pass и Offsale;
- Valorant с VP, скинами и ножами.

Новый баг парсинга должен добавляться как отдельный HTML-файл и тест в `tests/page-signal-fixtures.test.mjs`. Парсер находится в `apps/extension/src/content/page-signal-parser.js` и не должен читать произвольные рублёвые числа как категорийные признаки.
