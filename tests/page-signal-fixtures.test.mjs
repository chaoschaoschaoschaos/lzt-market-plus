import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const parserSource = await readFile(
  new URL("../apps/extension/src/content/page-signal-parser.js", import.meta.url),
  "utf8"
);

function parser() {
  const context = { window: { LZTPlus: {} }, console };
  vm.createContext(context);
  vm.runInContext(parserSource, context);
  return context.window.LZTPlus.pageSignals;
}

function textFromHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, "\n")
    .replace(/&nbsp;/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

async function fixture(name) {
  const html = await readFile(new URL(`fixtures/market/${name}.html`, import.meta.url), "utf8");
  const title = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, " ").trim() || "";
  return { title, bodyText: textFromHtml(html) };
}

const signals = parser();

test("Discord fixture extracts subscription details without audience fields", async () => {
  const page = await fixture("discord-nitro");
  const result = signals.extract("discord", page.title, page.bodyText);
  assert.equal(result.discord_nitro_months, 3);
  assert.equal(result.discord_boosts_count, 2);
  assert.equal(result.discord_friends_count, 42);
  assert.equal(result.followers_count, undefined);
});

test("TikTok fixture extracts 1000+ followers and stream access", async () => {
  const page = await fixture("tiktok-followers");
  const result = signals.extract("tiktok", page.title, page.bodyText);
  assert.equal(result.tiktok_followers_count, 1000);
  assert.equal(result.tiktok_stream, true);
});

test("Supercell fixture extracts bounded progression signals", async () => {
  const page = await fixture("supercell-brawl");
  const result = signals.extract("supercell", page.title, page.bodyText);
  assert.equal(result.brawl_stars_brawlers_count, 40);
  assert.equal(result.brawl_stars_max_power_brawlers_count, 40);
  assert.equal(result.supercell_gems, 368);
  assert.equal(result.brawl_stars_double_prime_count, 3);
  assert.equal(result.supercell_register_year, 2022);
});

test("Roblox fixture extracts inventory, RAP, passes and donation history", async () => {
  const page = await fixture("roblox-inventory");
  const result = signals.extract("roblox", page.title, page.bodyText);
  assert.equal(result.roblox_inventory_value_robux, 85217);
  assert.equal(result.roblox_rap, 189);
  assert.equal(result.roblox_gamepasses_value_robux, 10731);
  assert.equal(result.roblox_all_time_donate, 150694);
  assert.equal(result.roblox_offsale_count, 457);
});

test("Valorant fixture extracts VP, skins, knives and level", async () => {
  const page = await fixture("valorant-vp");
  const result = signals.extract("valorant", page.title, page.bodyText);
  assert.equal(result.riot_valorant_inventory_value, 136040);
  assert.equal(result.riot_valorant_skin_count, 245);
  assert.equal(result.riot_valorant_knife_count, 24);
  assert.equal(result.riot_valorant_level, 376);
});
