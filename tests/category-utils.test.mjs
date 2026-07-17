import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";

const source = await readFile(
  new URL("../apps/extension/src/content/category-utils.js", import.meta.url),
  "utf8"
);

const context = { window: { LZTPlus: { modules: {} } }, console };
vm.runInNewContext(source, context);
const category = context.window.LZTPlus.categoryIntel;

test("structured API category wins over stale cross-category signals", () => {
  assert.equal(category.fromApiItem({ category_title: "Fortnite", steam_level: 50 }), "fortnite");
  assert.equal(category.fromApiItem({ category: { slug: "telegram" }, steam_game_count: 100 }), "telegram");
  assert.equal(category.fromApiItem({ riot_valorant_skin_count: 20, steam_level: 5 }), "valorant");
});

test("page detection uses title/structured nodes and ignores arbitrary body text", () => {
  const titleNode = { innerText: "Telegram Premium account", textContent: "Telegram Premium account" };
  const fakeDocument = {
    title: "Telegram Premium account",
    body: { innerText: "Steam Steam Steam" },
    querySelectorAll: () => [],
    querySelector: (selector) => selector === "h1" ? titleNode : null,
  };
  assert.equal(category.fromPage(fakeDocument, { pathname: "/247000000/" }), "telegram");
});

test("all bundled market categories have human-facing profiles", () => {
  const expected = [
    "steam", "telegram", "fortnite", "riot", "valorant", "league-of-legends",
    "ea", "ubisoft", "minecraft", "supercell", "roblox", "world-of-tanks",
    "wot-blitz", "epic-games", "discord", "tiktok", "instagram", "battlenet",
    "gifts", "hytale", "llms", "mihoyo", "rockstar", "tarkov", "vpn", "warface",
  ];
  for (const key of expected) {
    const profile = category.profile(key);
    assert.equal(profile.key, key);
    assert.ok(profile.label);
    assert.ok(profile.comparison);
    assert.ok(profile.valueTitle);
  }
});
