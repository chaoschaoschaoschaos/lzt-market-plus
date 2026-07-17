import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";

const parserSource = await readFile(
  new URL("../apps/extension/src/content/page-signal-parser.js", import.meta.url),
  "utf8"
);
const source = await readFile(
  new URL("../apps/extension/src/content/modules/price-intel.js", import.meta.url),
  "utf8"
);

function detector(bodyText = "") {
  const context = {
    window: { LZTPlus: { modules: {} } },
    document: {
      body: { innerText: bodyText },
      querySelector: () => null,
      querySelectorAll: () => [],
      title: "",
    },
    location: { pathname: "/1/" },
    console,
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(parserSource, context);
  vm.runInNewContext(source, context);
  return context.window.LZTPlus.priceIntelDebug.detectVisibleCategorySignals;
}

test("Discord title extracts Nitro term and boosts without follower fields", () => {
  const result = detector()("discord", "Discord Nitro Full 3 months + 2 Boost | Email | SALESS");
  assert.equal(result.discord_nitro, true);
  assert.equal(result.discord_nitro_months, 3);
  assert.equal(result.discord_boosts_count, 2);
  assert.equal(result.discord_followers_count, undefined);
});

test("TikTok title extracts 1000+ followers and stream capability", () => {
  const result = detector()("tiktok", "TikTok Регион Германия 1000+ подписчиков + Стрим");
  assert.equal(result.tiktok_followers_count, 1000);
  assert.equal(result.tiktok_stream, true);
});

test("Brawl Stars title extracts progression signals", () => {
  const result = detector()("supercell", "Brawl stars | 40 бравлеров макс силы | 368 гемов | 3 двойных прайма | 2022 год регистрации");
  assert.equal(result.brawl_stars_brawlers_count, 40);
  assert.equal(result.brawl_stars_max_power_brawlers_count, 40);
  assert.equal(result.supercell_gems, 368);
  assert.equal(result.brawl_stars_double_prime_count, 3);
  assert.equal(result.supercell_register_year, 2022);
});

test("Roblox detail labels extract inventory, RAP, gamepasses and offsale items", () => {
  const body = `
1 Robux
Робукс
~85 217 Robux
Стоимость инвентаря
~189 Robux
RAP лимитированных вещей
10 731 Robux
Геймпассы
457
Offsale вещей
`;
  const result = detector(body)("roblox", "KORBLOX | AllTimeDonate:150694 | Premium True | 457 Offsale вещей");
  assert.equal(result.roblox_robux, 1);
  assert.equal(result.roblox_inventory_value_robux, 85217);
  assert.equal(result.roblox_rap, 189);
  assert.equal(result.roblox_gamepasses_value_robux, 10731);
  assert.equal(result.roblox_all_time_donate, 150694);
  assert.equal(result.roblox_offsale_count, 457);
});
