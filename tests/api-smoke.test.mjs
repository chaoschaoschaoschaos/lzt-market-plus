import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : null;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function waitForHealth(baseUrl, process) {
  let lastError;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (process.exitCode != null) throw new Error(`API exited with code ${process.exitCode}`);
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return response;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw lastError || new Error("API did not become healthy");
}

test("API exposes liveness and validates requests before database access", { timeout: 10_000 }, async (t) => {
  const port = await freePort();
  assert.ok(port);
  const child = spawn(process.execPath, ["apps/api/dist/server.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      API_HOST: "127.0.0.1",
      API_PORT: String(port),
      DATABASE_URL: "postgres://invalid:invalid@127.0.0.1:1/invalid",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  t.after(async () => {
    if (child.exitCode == null) child.kill("SIGTERM");
    await new Promise((resolve) => child.once("exit", resolve));
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  const health = await waitForHealth(baseUrl, child);
  assert.deepEqual(await health.json(), { ok: true });

  const invalidId = await fetch(`${baseUrl}/v1/items/not-a-number/price`);
  assert.equal(invalidId.status, 400);
  assert.deepEqual(await invalidId.json(), { ok: false, error: "invalid_item_id" });

  const invalidPrice = await fetch(`${baseUrl}/v1/evaluations?minPrice=abc`);
  assert.equal(invalidPrice.status, 400);
  assert.deepEqual(await invalidPrice.json(), { ok: false, error: "invalid_minPrice" });

  assert.equal(stderr, "");
});
