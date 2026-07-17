import test from "node:test";
import assert from "node:assert/strict";
import { evaluateCategoryValue } from "../apps/extension/src/pricing/category-value.js";

test("Discord Nitro is valued as a subscription, not a social audience", () => {
  const value = evaluateCategoryValue("discord", {
    title: "Discord Nitro Full 3 months + 2 Boost | SALESS",
    discord_nitro_months: 3,
    discord_boosts_count: 2,
    market_rub_per_usd: 78,
  });
  assert.equal(value.details.months, 3);
  assert.equal(value.details.boosts, 2);
  assert.ok(value.resaleMedianRub >= 80 && value.resaleMedianRub <= 250);
});

test("TikTok 1000 followers materially lifts the account anchor", () => {
  const value = evaluateCategoryValue("tiktok", {
    title: "TikTok Германия 1000+ подписчиков + Стрим",
    tiktok_followers_count: 1000,
    tiktok_stream: true,
    market_rub_per_usd: 78,
  });
  assert.equal(value.details.followers, 1000);
  assert.ok(value.resaleMedianRub >= 1_000);
});

test("Brawl Stars progress produces a bounded range, not a six-figure estimate", () => {
  const value = evaluateCategoryValue("supercell", {
    title: "Brawl stars 40 бравлеров макс силы 368 гемов 3 двойных прайма",
    brawl_stars_brawlers_count: 40,
    brawl_stars_max_power_brawlers_count: 40,
    supercell_gems: 368,
    brawl_stars_double_prime_count: 3,
    supercell_register_year: 2022,
    market_rub_per_usd: 78,
  });
  assert.ok(value.resaleMedianRub >= 3_000 && value.resaleMedianRub <= 15_000);
  assert.ok(value.resaleHighRub < 25_000);
});

test("Roblox inventory and historical Robux spending produce a usable account range", () => {
  const value = evaluateCategoryValue("roblox", {
    roblox_robux: 1,
    roblox_inventory_value_robux: 85_217,
    roblox_rap: 189,
    roblox_gamepasses_value_robux: 10_731,
    roblox_all_time_donate: 150_694,
    roblox_offsale_count: 457,
    market_rub_per_usd: 77.92,
  });
  assert.ok(value.replacementUsd > 2_000);
  assert.ok(value.resaleMedianRub >= 4_000);
  assert.ok(value.resaleHighRub < 25_000);
});
