#!/usr/bin/env node
/**
 * AICS SaaS isolation — seed each workspace's own preference document from the install-global one.
 *
 * Before this change `GET /api/settings/get` served `data/settings.json` to every workspace token, so
 * the install's `ui`, `general`, `privacy`, `helloCompleted`, `mediaCostReminders`, `agentNodeTools`
 * and `documentExtensions` were what every tenant saw. The SaaS routes now serve only
 * `<data>/workspaces/<ws>/settings.json` (personal fields only, `ui.language` seeded `en`), so an
 * install that already carries prefs must hand them to its workspaces once:
 *
 *   <data>/settings.json        = { settings: { ui: { language: "en" }, privacy: {…}, customProviders: […], … } }
 *   <data>/workspaces/<ws>/settings.json  += { ui: {…}, privacy: {…}, … }     (personal fields only)
 *
 * Install-level fields (`customProviders`, `mediaProviderConfigs`, `mymypandaProvider`, `mcp`,
 * `ffmpeg`, `desktop*`, `disabledProviders`, `agentSystemPrompt`, `personalization`, …) are never
 * copied — a workspace token does not receive them any more. The shared file itself is left as it is
 * (standalone installs still read it).
 *
 * Idempotent: a workspace that already has a field keeps its own value; a field already present
 * everywhere is skipped, and once nothing is missing the script reports `nothing-to-migrate`.
 * Existing workspace files are backed up once as `settings.json.before-prefs`.
 *
 * `stores` is not seeded here — `aics-migrate-settings-stores.mjs` owns the project list, because
 * its directory paths have to be re-pointed to the workspace root first.
 *
 * Usage:
 *   node scripts/aics-migrate-workspace-settings.mjs [--data-dir <abs data dir>] [--dry]
 */
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Same whitelist as apps/server/src/utils/workspace/workspaceSettings.ts (PERSONAL_SETTINGS_FIELDS),
// minus `stores` (owned by aics-migrate-settings-stores.mjs).
const PREF_FIELDS = ["ui", "general", "privacy", "helloCompleted", "mediaCostReminders", "agentNodeTools", "documentExtensions"];
const SETTINGS_FILE = "settings.json";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function parseArgs(argv) {
  const options = { dry: false };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--dry") { options.dry = true; continue; }
    if (arg === "--data-dir") { options.dataDir = argv[++index]; continue; }
    throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function ordered(fields) {
  const document = {};
  for (const key of PREF_FIELDS) if (Object.hasOwn(fields, key)) document[key] = fields[key];
  return document;
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw new Error(`cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function writeAtomic(path, text) {
  const temporary = `${path}.tmp-${process.pid}`;
  await writeFile(temporary, text, { mode: 0o600 });
  await rename(temporary, path);
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const options = parseArgs(process.argv.slice(2));
const dataDir = resolve(options.dataDir ?? process.env.TOONFLOW_DATA_DIR ?? join(repoRoot, "data"));
if (!existsSync(dataDir)) throw new Error(`data dir not found: ${dataDir}`);

const settingsFile = join(dataDir, SETTINGS_FILE);
const workspacesParent = join(dataDir, "workspaces");
const document = await readJson(settingsFile);
if (!document || !isRecord(document.settings)) {
  console.log(`no settings in ${settingsFile} — nothing to migrate`);
  process.exit(0);
}
const seed = ordered(document.settings);
const seedKeys = Object.keys(seed);
if (!seedKeys.length) {
  console.log("nothing-to-migrate: no personal preference fields in data/settings.json");
  process.exit(0);
}
console.log(`install-global preference fields: ${seedKeys.join(", ")}`);

const workspaceIds = existsSync(workspacesParent)
  ? (await readdir(workspacesParent, { withFileTypes: true })).filter(entry => entry.isDirectory() && UUID.test(entry.name)).map(entry => entry.name).sort()
  : [];
if (!workspaceIds.length) {
  console.log(`no workspace roots under ${workspacesParent} — nothing to seed`);
  process.exit(0);
}

let written = 0;
let upToDate = 0;
for (const workspaceId of workspaceIds) {
  const root = join(workspacesParent, workspaceId);
  const file = join(root, SETTINGS_FILE);
  const existingRaw = await readJson(file);
  const existing = ordered(isRecord(existingRaw) ? existingRaw : {});
  // `stores` is the other script's business, but it lives in the same file: never drop it.
  const existingStores = isRecord(existingRaw) && Object.hasOwn(existingRaw, "stores") ? existingRaw.stores : undefined;
  const missing = {};
  for (const key of seedKeys) if (!Object.hasOwn(existing, key)) missing[key] = seed[key];
  if (!Object.keys(missing).length) {
    upToDate++;
    console.log(`workspace ${workspaceId}: up to date (${Object.keys(existing).join(", ") || "nothing"})`);
    continue;
  }
  const merged = ordered({ ...existing, ...missing });
  if (existingStores !== undefined) merged.stores = existingStores;
  console.log(`workspace ${workspaceId}: seeding ${Object.keys(missing).join(", ")}${Object.keys(existing).length ? ` (keeping ${Object.keys(existing).join(", ")})` : ""}`);
  if (options.dry) continue;
  await mkdir(root, { recursive: true, mode: 0o700 });
  if (existingRaw !== null) {
    const backup = `${file}.before-prefs`;
    if (!existsSync(backup)) await copyFile(file, backup);
  }
  await writeAtomic(file, `${JSON.stringify(merged, null, 2)}\n`);
  written++;
}
if (options.dry) {
  console.log("dry run — nothing written");
  process.exit(0);
}
console.log(`seeded ${written} workspace(s); ${upToDate} already had every field`);
