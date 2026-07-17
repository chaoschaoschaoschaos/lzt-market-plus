import test from "node:test";
import assert from "node:assert/strict";

import { parseRateLimit, TokenPool } from "../packages/market-client/dist/index.js";

test("TokenPool fails fast when every credential is disabled", async () => {
  const pool = new TokenPool([
    {
      id: "disabled",
      token: "secret",
      enabled: false,
      nextAvailableAt: new Date(0),
      requestCount: 0,
      errorCount: 0,
    },
  ]);

  await assert.rejects(() => pool.acquire(), /No enabled API credentials/);
});

test("TokenPool acquires the enabled credential and applies cooldown", async () => {
  const first = {
    id: "first",
    token: "one",
    enabled: true,
    nextAvailableAt: new Date(0),
    requestCount: 0,
    errorCount: 0,
  };
  const second = {
    id: "second",
    token: "two",
    enabled: true,
    nextAvailableAt: new Date(Date.now() + 60_000),
    requestCount: 0,
    errorCount: 0,
  };
  const pool = new TokenPool([first, second]);

  assert.equal((await pool.acquire()).id, "first");
  pool.cooldown("first", new Date(Date.now() + 60_000));
  assert.equal(pool.enabledCount, 2);
});

test("parseRateLimit accepts headers and response metadata", () => {
  const fromHeaders = parseRateLimit(
    new Headers({
      "x-ratelimit-limit": "120",
      "x-ratelimit-remaining": "37",
      "x-ratelimit-reset": "2000000000",
      "x-ratelimit-bucket": "search",
    }),
    {}
  );
  assert.equal(fromHeaders?.bucket, "search");
  assert.equal(fromHeaders?.limit, 120);
  assert.equal(fromHeaders?.remaining, 37);
  assert.equal(fromHeaders?.resetAt?.toISOString(), "2033-05-18T03:33:20.000Z");

  const fromBody = parseRateLimit(new Headers(), {
    system_info: { rate_limit: { bucket: "get", limit: 300, remaining: 299 } },
  });
  assert.deepEqual(fromBody, { bucket: "get", limit: 300, remaining: 299 });
});
