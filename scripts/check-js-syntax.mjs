import { readdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { extname, resolve } from "node:path";

const defaultRoots = ["apps/extension/src", "apps/indexer/src"];
const roots = process.argv.slice(2).length ? process.argv.slice(2) : defaultRoots;
const files = [];

async function collect(path) {
  const entries = await readdir(path, { withFileTypes: true });
  for (const entry of entries) {
    const child = resolve(path, entry.name);
    if (entry.isDirectory()) await collect(child);
    else if (entry.isFile() && extname(entry.name) === ".js") files.push(child);
  }
}

for (const root of roots) await collect(resolve(root));
files.sort();

let failed = false;
for (const file of files) {
  const result = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
  if (result.status !== 0) {
    failed = true;
    process.stderr.write(result.stderr || result.stdout || `Syntax check failed: ${file}\n`);
  }
}

if (failed) process.exit(1);
console.log(`JavaScript syntax OK (${files.length} files).`);
