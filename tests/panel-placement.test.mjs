import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(
  new URL("../apps/extension/src/content/modules/price-intel.js", import.meta.url),
  "utf8"
);

test("price panel is never placed above the listing title", () => {
  assert.match(source, /function findListingTitleNode/);
  assert.match(source, /function isBelowListingTitle/);
  assert.match(source, /panelRect\.top >= titleRect\.bottom - 6/);
  assert.match(source, /after-title-bar/);
  assert.match(source, /Never insert the\n\s*\/\/ panel after a price fallback/);

  const fallbackBlock = source.slice(
    source.indexOf("function findReadableFallbackAnchor"),
    source.indexOf("function forceFixedPanel")
  );
  assert.doesNotMatch(fallbackBlock, /return \{ node: anchor, method: "afterend", mode: "after-anchor" \}/);
  assert.match(fallbackBlock, /anchorRect\.top >= titleRect\.bottom - 6/);
});
