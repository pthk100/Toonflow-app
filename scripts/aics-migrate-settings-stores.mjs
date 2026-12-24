#!/usr/bin/env node
/**
 * AICS SaaS isolation — move install-global `settings.stores` into the owning workspace.
 *
 *   before:  <data>/settings.json  = { settings: { …, stores: { "mymypanda.projectList": { project: { directory: "<data>/workspaces/TM Microdrama" }, … }, … } } }
 *   after:   <data>/settings.json      = { settings: { … } }                       (no `stores`)
 *            <data>/workspaces/<ws>/settings.json stores = { "mymypanda.projectList": { project: { directory: "<data>/workspaces/<ws>/TM Microdrama" }, … }, … }
 *
 * The workspace file is also the tenant's preference document (`ui`, `general`, `privacy`, …), so
 * the script merges `stores` into whatever is already there and never replaces the file with
 * `{ stores }` alone.
 *
 * The shared blob was written before per-workspace roots existed and carries directory paths from
 * the single-tenant layout (`<data>/workspaces/<Name>`). A store entry is assigned to a workspace
 * only when every directory it references belongs to that workspace after re-pointing:
 *
 *   - a path under `<data>/workspaces/<ws>/…` belongs to `<ws>`;
 *   - a pre-I1 path `<data>/workspaces/<Name>` is re-pointed to `<data>/workspaces/<ws>/<Name>`
 *     when exactly one workspace folder holds a sub-folder of that name;
 *   - a path owned by nobody (the shared `<data>/workspaces` parent, a folder no workspace holds, a
 *     directory outside the data dir) is dropped — and so is a list item or store entry left empty.
 *
 * The script is idempotent: once `<data>/settings.json` has no `stores`, it reports
 * `nothing-to-migrate` and writes nothing. Existing per-workspace files are merged (their entries
 * win) rather than overwritten. The shared file is backed up once as `settings.json.before-stores`.
 *
 * Usage:
 *   node scripts/aics-migrate-settings-stores.mjs [--data-dir <abs data dir>] [--dry]
 */
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ABSOLUTE_PATH = /(?:^|[\s"'`([{,=:])((?:\/(?:Users|home|Volumes|private|var|tmp|opt|root|mnt|srv|etc|usr)\/)[^\s"'`[\]{}()<>,;]*|[A-Za-z]:[\\/][^\s"'`[\]{}()<>,;]*)/g;
const PATH_DELIMITER = /[\s"'`[\]{}()<>,;]/;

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

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const options = parseArgs(process.argv.slice(2));
const dataDir = resolve(options.dataDir ?? process.env.TOONFLOW_DATA_DIR ?? join(repoRoot, "data"));
if (!existsSync(dataDir)) throw new Error(`data dir not found: ${dataDir}`);

const workspacesParent = join(dataDir, "workspaces");
const settingsFile = join(dataDir, "settings.json");

function inside(root, candidate) {
  const offset = relative(root, candidate);
  return offset === "" || (offset !== ".." && !offset.startsWith(`..${sep}`) && !isAbsolute(offset));
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function absolutePathsIn(text) {
  const found = [];
  for (const match of text.matchAll(ABSOLUTE_PATH)) found.push(match[1]);
  if (text.includes(workspacesParent)) {
    for (let index = text.indexOf(workspacesParent); index >= 0; index = text.indexOf(workspacesParent, index + workspacesParent.length)) {
      const rest = text.slice(index);
      const cut = rest.search(PATH_DELIMITER);
      found.push(cut === -1 ? rest : rest.slice(0, cut));
    }
  }
  return found.map(candidate => resolve(candidate));
}

// --- discover workspaces and the pre-I1 folder → new folder rewrite map -------------------------
const workspaceRoots = [];
if (existsSync(workspacesParent)) {
  for (const entry of await readdir(workspacesParent, { withFileTypes: true })) {
    if (!entry.isDirectory() || !UUID.test(entry.name)) continue;
    const root = join(workspacesParent, entry.name);
    const folders = (await readdir(root, { withFileTypes: true })).filter(item => item.isDirectory()).map(item => item.name);
    workspaceRoots.push({ id: entry.name, root, folders });
  }
}
const legacyRewrites = new Map(); // absolute legacy folder → absolute new folder
const legacyCandidates = new Map(); // folder name → [workspace ids]
for (const workspace of workspaceRoots) {
  for (const folder of workspace.folders) {
    const list = legacyCandidates.get(folder) ?? [];
    list.push(workspace.id);
    legacyCandidates.set(folder, list);
  }
}
for (const [folder, ids] of legacyCandidates) {
  if (ids.length === 1) legacyRewrites.set(join(workspacesParent, folder), join(workspacesParent, ids[0], folder));
}

function rewriteText(text) {
  let next = text;
  for (const [legacy, target] of legacyRewrites) {
    if (!next.includes(legacy)) continue;
    const escaped = legacy.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    next = next.replace(new RegExp(`${escaped}(?=$|[/"'\`\\s,\\]}])`, "g"), target);
  }
  return next;
}

/** Which workspace a (single) absolute path belongs to, after legacy rewrite; null when owned by none. */
function ownerOfPath(candidate) {
  const rewritten = rewriteText(candidate);
  if (rewritten !== candidate) candidate = rewritten;
  for (const workspace of workspaceRoots) if (inside(workspace.root, candidate)) return workspace.id;
  return null;
}

const DROP = Symbol("drop");

/**
 * Prune a store value: rewrite legacy paths, drop list items / object properties that reference a
 * directory owned by nobody, and collect the workspace ids the remaining paths belong to.
 */
function prune(value) {
  if (typeof value === "string") {
    const text = rewriteText(value);
    const owners = new Set();
    for (const path of absolutePathsIn(text)) {
      const owner = ownerOfPath(path);
      if (!owner) return DROP;
      owners.add(owner);
    }
    return { value: text, owners, changed: text !== value };
  }
  if (Array.isArray(value)) {
    const kept = [];
    const owners = new Set();
    let changed = false;
    let droppedAny = false;
    for (const item of value) {
      const result = prune(item);
      if (result === DROP) { droppedAny = true; changed = true; continue; }
      kept.push(result.value);
      for (const owner of result.owners) owners.add(owner);
      if (result.changed) changed = true;
    }
    return { value: kept, owners, changed, emptied: droppedAny && kept.length === 0 };
  }
  if (isRecord(value)) {
    const kept = {};
    const owners = new Set();
    let changed = false;
    for (const [key, item] of Object.entries(value)) {
      const nextKey = rewriteText(key);
      const keyOwners = new Set();
      let keyDropped = false;
      for (const path of absolutePathsIn(nextKey)) {
        const owner = ownerOfPath(path);
        if (!owner) { keyDropped = true; break; }
        keyOwners.add(owner);
      }
      if (keyDropped) { changed = true; continue; }
      const result = prune(item);
      if (result === DROP || result.emptied) { changed = true; continue; }
      kept[nextKey] = result.value;
      for (const owner of [...keyOwners, ...result.owners]) owners.add(owner);
      if (result.changed || nextKey !== key) changed = true;
    }
    const hadDirectory = typeof value.directory === "string";
    // A project/scene item whose directory was foreign is dropped whole, never left directory-less.
    if (hadDirectory && !Object.hasOwn(kept, "directory")) return DROP;
    const originallyEmpty = Object.keys(value).length === 0;
    return { value: kept, owners, changed, emptied: !originallyEmpty && Object.keys(kept).length === 0 };
  }
  return { value, owners: new Set(), changed: false };
}

if (!existsSync(settingsFile)) {
  console.log(`no settings.json at ${settingsFile} — nothing to migrate`);
  process.exit(0);
}
const document = JSON.parse(await readFile(settingsFile, "utf8"));
const shared = document?.settings;
const stores = shared?.stores;
if (!isRecord(stores)) {
  console.log("nothing-to-migrate: data/settings.json settings.stores is absent");
  process.exit(0);
}

const perWorkspace = new Map(); // workspace id → stores object
const dropped = [];
let unattributed = [];

for (const [key, entry] of Object.entries(stores)) {
  const nextKey = rewriteText(key);
  const keyOwners = new Set();
  let keyOwnerless = false;
  for (const path of absolutePathsIn(nextKey)) {
    const owner = ownerOfPath(path);
    if (!owner) { keyOwnerless = true; break; }
    keyOwners.add(owner);
  }
  if (keyOwnerless || keyOwners.size > 1) { dropped.push({ key, reason: "key references a directory owned by no single workspace" }); continue; }
  const pruned = prune(entry);
  if (pruned === DROP) { dropped.push({ key, reason: "value references a directory owned by no single workspace" }); continue; }
  if (pruned.emptied) { dropped.push({ key, reason: "no entry kept after pruning foreign directories" }); continue; }
  const owners = new Set([...keyOwners, ...pruned.owners]);
  if (owners.size === 0) { unattributed.push(key); continue; }
  if (owners.size > 1) { dropped.push({ key, reason: `references several workspaces (${[...owners].join(", ")})` }); continue; }
  const owner = [...owners][0];
  if (keyOwners.size === 1 && !keyOwners.has(owner)) { dropped.push({ key, reason: "key and value disagree on the owning workspace" }); continue; }
  const bucket = perWorkspace.get(owner) ?? {};
  bucket[nextKey] = pruned.value;
  perWorkspace.set(owner, bucket);
}

console.log(`legacy rewrite map: ${legacyRewrites.size} folder(s)`);
for (const [legacy, target] of legacyRewrites) console.log(`  ${legacy} → ${target}`);
for (const [workspaceId, entries] of perWorkspace) console.log(`workspace ${workspaceId}: ${Object.keys(entries).join(", ")}`);
for (const item of dropped) console.log(`dropped store entry ${item.key}: ${item.reason}`);
for (const key of unattributed) console.log(`dropped store entry ${key}: references no directory, cannot be attributed to a workspace`);
if (options.dry) {
  console.log("dry run — nothing written");
  process.exit(0);
}

const backup = `${settingsFile}.before-stores`;
if (!existsSync(backup)) await copyFile(settingsFile, backup);
for (const [workspaceId, entries] of perWorkspace) {
  const file = join(workspacesParent, workspaceId, "settings.json");
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  // The workspace file is the tenant's whole preferences document (ui/general/privacy/… as well as
  // stores), so merge into what is already there instead of writing `{ stores }` alone.
  let existingDocument = {};
  let existing = {};
  if (existsSync(file)) {
    const parsed = JSON.parse(await readFile(file, "utf8"));
    if (isRecord(parsed)) existingDocument = parsed;
    if (isRecord(parsed?.stores)) existing = parsed.stores;
  }
  const merged = { ...entries, ...existing };
  await writeFile(file, `${JSON.stringify({ ...existingDocument, stores: merged }, null, 2)}\n`, { mode: 0o600 });
  console.log(`wrote ${file} (${Object.keys(merged).length} stores; ${Object.keys(entries).length} migrated, ${Object.keys(existing).length} existing)`);
}
delete shared.stores;
await writeFile(settingsFile, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 });
console.log(`removed settings.stores from ${settingsFile} (backup: ${backup})`);
