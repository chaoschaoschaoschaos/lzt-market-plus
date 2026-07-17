import { readdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { resolve } from "node:path";

const files = (await readdir(resolve("tests")))
  .filter((name) => name.endsWith(".test.mjs") && name !== "api-smoke.test.mjs")
  .sort()
  .map((name) => resolve("tests", name));

const child = spawn(process.execPath, ["--test", ...files], { stdio: "inherit" });
child.on("exit", (code) => process.exit(code ?? 1));
