import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../apps/extension/src/content/modules/price-intel.js", import.meta.url), "utf8");

test("listing price is captured before panel insertion and locked across API enrichment", () => {
  assert.match(source, /const initialPagePrice = detectPagePrice\(anchor\);/);
  assert.match(source, /buildPageItem\(itemId, null, anchor, initialPagePrice\)/);
  assert.match(source, /buildPageItem\(itemId, item, anchor, initialPagePrice\)/);
  assert.match(source, /const displayPrice = Number\(initialPagePrice \?\?/);
  assert.match(source, /window\.__LZTP_LOCKED_LISTING_PRICE__ = initialPagePrice/);
  assert.match(source, /window\.__LZTP_FINAL_DISPLAY_PRICE__ = displayPrice/);
});

test("canonical #price node is not rejected by broad ancestor panel text", () => {
  const canonicalBlock = source.slice(
    source.indexOf("function readCanonicalMarketItemPrice"),
    source.indexOf("function parseRubPrice", source.indexOf("function readCanonicalMarketItemPrice"))
  );
  assert.doesNotMatch(canonicalBlock, /isStatsOrOwnContext\(node\)/);
  assert.match(canonicalBlock, /#price\[data-value\]/);
});
