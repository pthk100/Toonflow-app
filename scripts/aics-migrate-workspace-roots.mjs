#!/usr/bin/env node
/**
 * AICS SaaS isolation — move each bound project folder under its studio workspace root and write
 * the per-workspace pointer file, so a token-authenticated fork request finds the project where
 * the isolated code now looks for it.
 *
 *   before:  <data>/aicsProjects.json = { "<data>/workspaces/<Name>": { projectId, title } }
 *            <data>/workspaces/<Name>/
 *   after:   <data>/workspaces/<Name>  →  <data>/workspaces/<workspaceId>/<Name>/
 *            <data>/workspaces/<workspaceId>/aicsProjects.json =
 *              { "<data>/workspaces/<workspaceId>/<Name>": { projectId, title } }
 *
 * The legacy `<data>/aicsProjects.json` is LEFT IN PLACE (the control plane still reads it until its
 * own card I2 switches to the per-workspace file) and is backed up as `aicsProjects.json.bak` on the
 * first run. Folders under `<data>/workspaces/` that are not in the legacy bindings are untouched;
 * in SaaS mode they are simply no longer reachable, because the root is `<data>/workspaces/<ws>`.
 *
 * The script is idempotent: a binding already migrated (folder at the new path, entry in the
 * per-workspace file) is reported `already-migrated` and nothing is written. It never overwrites or
 * deletes a folder: if both the old and the new path hold content it stops with an error.
 *
 * Usage:
 *   node scripts/aics-migrate-workspace-roots.mjs \
 *     --map ad2f9da5-9054-4637-9de2-6290f85e3ec0=3bc490c2-afd9-4e95-800e-472e9b216e77 \
 *     [--data-dir <abs data dir>] [--dry]
 *
 * `--map <projectId>=<workspaceId>` may be repeated (one per project that must move). The workspace
 * id is the studio workspace (v1/whoami `workspace_id`) that owns the project.
 */
import { lstat, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function parseArgs(argv) {
  const options = { maps: new Map(), dry: false };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--dry") { options.dry = true; continue; }
    if (arg === "--data-dir") { options.dataDir = argv[++index]; continue; }
    if (arg === "--map") {
      const value = argv[++index] ?? "";
      const [projectId, workspaceId] = value.split("=");
      if (!UUID.test(projectId ?? "") || !UUID.test(workspaceId ?? "")) {
        throw new Error(`--map must be <projectId>=<workspaceId> (uuids): got ${value}`);
      }
      options.maps.set(projectId, workspaceId);
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const options = parseArgs(process.argv.slice(2));
const dataDir = resolve(options.dataDir ?? process.env.TOONFLOW_DATA_DIR ?? join(repoRoot, "data"));
if (!existsSync(dataDir)) throw new Error(`data dir not found: ${dataDir}`);
const workspacesDir = resolve(dataDir, "workspaces");
const legacyPath = resolve(dataDir, "aicsProjects.json");

async function readJson(path) {
  const text = await readFile(path, "utf8").catch((error) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (text === undefined) return undefined;
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${path} is not an object`);
  return parsed;
}

async function writeJsonAtomic(path, value) {
  const temporary = `${path}.tmp-${process.pid}`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(temporary, path);
}

/** Back up a file once — a later run never replaces the original with a migrated copy. */
async function backupOnce(path) {
  const backup = `${path}.bak`;
  if (existsSync(backup) || !existsSync(path)) return null;
  await writeFile(backup, await readFile(path), { flag: "wx" });
  return backup;
}

async function isDirectory(path) {
  return lstat(path).then((info) => info.isDirectory(), (error) => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
}

const legacy = await readJson(legacyPath);
if (!legacy) {
  console.log(`no legacy pointer file at ${legacyPath} — nothing to migrate`);
  process.exit(0);
}
if (Object.keys(legacy).length === 0) {
  console.log(`${legacyPath} has no bindings — nothing to migrate`);
  process.exit(0);
}
if (options.maps.size === 0) {
  throw new Error("no --map <projectId>=<workspaceId> given; refusing to guess which workspace owns a project");
}

const legacyBackup = options.dry ? null : await backupOnce(legacyPath);
if (legacyBackup) console.log(`backup: ${legacyBackup}`);

let moved = 0;
let migrated = 0;
let skipped = 0;

for (const [directory, binding] of Object.entries(legacy)) {
  const entry = binding && typeof binding === "object" ? binding : {};
  const projectId = typeof entry.projectId === "string" ? entry.projectId : "";
  const title = typeof entry.title === "string" ? entry.title : "";
  if (!projectId) { console.log(`skip  ${directory}: no projectId`); skipped++; continue; }
  const workspaceId = options.maps.get(projectId);
  if (!workspaceId) {
    console.log(`skip  ${directory}: project ${projectId} has no workspace mapping (pass --map ${projectId}=<workspaceId>)`);
    skipped++;
    continue;
  }
  const source = resolve(directory);
  const offset = relative(workspacesDir, source);
  if (offset === ".." || offset.startsWith(`..${sep}`) || isAbsolute(offset)) {
    throw new Error(`legacy binding ${source} is not under ${workspacesDir}`);
  }
  const workspaceRoot = resolve(workspacesDir, workspaceId);
  const destination = resolve(workspaceRoot, offset);
  const sourceExists = await isDirectory(source);
  const destinationExists = await isDirectory(destination);
  const perWorkspacePath = resolve(workspaceRoot, "aicsProjects.json");
  const perWorkspace = (await readJson(perWorkspacePath)) ?? {};
  const alreadyBound = perWorkspace[destination]?.projectId === projectId;
  const staleKeys = Object.keys(perWorkspace).filter((key) => resolve(key) === source && key !== destination);

  if (sourceExists && destinationExists) {
    throw new Error(`refusing to merge: both ${source} and ${destination} exist — resolve by hand`);
  }
  let action;
  if (sourceExists && !destinationExists) {
    action = "move";
  } else if (!sourceExists && destinationExists) {
    action = alreadyBound && staleKeys.length === 0 ? "already-migrated" : "bind";
  } else {
    console.log(`skip  ${source}: folder is missing at both ${source} and ${destination}`);
    skipped++;
    continue;
  }

  console.log(`${options.dry ? "dry   " : action.padEnd(6)} ${source} → ${destination}  (project ${projectId}, workspace ${workspaceId})`);
  if (action === "already-migrated") { migrated++; continue; }
  if (options.dry) continue;

  await mkdir(workspaceRoot, { mode: 0o700, recursive: true });
  if (action === "move") await rename(source, destination);

  await backupOnce(perWorkspacePath);
  for (const key of staleKeys) delete perWorkspace[key];
  perWorkspace[destination] = { projectId, title };
  await writeJsonAtomic(perWorkspacePath, perWorkspace);
  console.log(`       wrote ${perWorkspacePath}`);
  if (action === "move") moved++; else migrated++;
}

console.log(`done: ${moved} moved, ${migrated} already migrated, ${skipped} skipped. Legacy ${legacyPath} left in place.`);
