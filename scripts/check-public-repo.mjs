import { readdir, readFile, stat } from "node:fs/promises";
import { extname, relative, resolve } from "node:path";

const root = resolve(process.cwd());
const required = [
  "README.md",
  "LICENSE",
  "SECURITY.md",
  "package.json",
  "apps/extension/manifest.json",
  "apps/extension/data/price-stats.snapshot.json",
];
const ignoredDirectories = new Set([".git", "node_modules", "dist", ".pnpm-store", "coverage"]);
const ignoredExtensions = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".zip", ".bundle", ".map"]);
const forbiddenFiles = new Set([".env", ".env.local", ".env.production", "credentials.json", "secrets.json"]);
const secretPatterns = [
  ["GitHub classic token", /\bghp_[A-Za-z0-9]{30,}\b/g],
  ["GitHub fine-grained token", /\bgithub_pat_[A-Za-z0-9_]{30,}\b/g],
  ["Telegram bot token", /\b\d{8,12}:[A-Za-z0-9_-]{30,}\b/g],
  ["private API key", /\bsk-[A-Za-z0-9]{20,}\b/g],
  ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/g],
  ["JWT", /\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b/g],
  ["literal bearer token", /Bearer\s+[A-Za-z0-9._-]{32,}/gi],
];

async function exists(path) {
  try {
    await stat(resolve(root, path));
    return true;
  } catch {
    return false;
  }
}

async function walk(directory) {
  const results = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && ignoredDirectories.has(entry.name)) continue;
    const absolute = resolve(directory, entry.name);
    const rel = relative(root, absolute).replaceAll("\\", "/");
    if (entry.isDirectory()) results.push(...await walk(absolute));
    else results.push({ absolute, rel });
  }
  return results;
}

const errors = [];
for (const path of required) {
  if (!await exists(path)) errors.push(`Missing required public file: ${path}`);
}

const files = await walk(root);
for (const file of files) {
  const name = file.rel.split("/").at(-1);
  if (forbiddenFiles.has(name)) {
    errors.push(`Forbidden secret file: ${file.rel}`);
    continue;
  }
  if (ignoredExtensions.has(extname(name).toLowerCase())) continue;
  const info = await stat(file.absolute);
  if (info.size > 2_000_000) continue;
  let content;
  try {
    content = await readFile(file.absolute, "utf8");
  } catch {
    continue;
  }
  for (const [label, pattern] of secretPatterns) {
    pattern.lastIndex = 0;
    if (pattern.test(content)) errors.push(`${label} pattern found in ${file.rel}`);
  }
}

const manifest = JSON.parse(await readFile(resolve(root, "apps/extension/manifest.json"), "utf8"));
if (manifest.manifest_version !== 3) errors.push("Extension manifest must use Manifest V3.");
if (!/^\d+\.\d+\.\d+$/.test(String(manifest.version || ""))) errors.push("Extension manifest version is invalid.");

if (errors.length) {
  console.error("Public repository check failed:\n");
  for (const error of errors) console.error(`- ${error}`);
  process.exitCode = 1;
} else {
  console.log(`Public repository check OK (${files.length} files scanned).`);
}
