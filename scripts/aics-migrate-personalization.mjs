#!/usr/bin/env node
/**
 * AICS SaaS isolation — move the install-global personalization documents onto a workspace.
 *
 * Before this change `GET/PUT /api/settings/personalization/*` and the agent's global memory /
 * AGENTS.md read the install-global files `<data>/memories/memory.md` and `<data>/AGENTS.md` for
 * every workspace token. In SaaS mode they now resolve per workspace:
 *
 *   <data>/workspaces/<workspaceId>/memories/memory.md
 *   <data>/workspaces/<workspaceId>/AGENTS.md
 *
 * The install-global files stay in place for standalone installs, but no SaaS workspace reads them
 * any more. A workspace that had been using the global documents (the AICS demo workspace, whose
 * AGENTS.md carries the style lock / language rule / handoff rules) therefore needs the existing
 * content copied into its own tenant folder, or its agent would start with no global rules.
 *
 * The script is explicit: `--workspace <uuid>` names the workspace that owns the current global
 * documents (repeatable). It never fans the global files out to every workspace — another tenant's
 * agent must not inherit this tenant's style lock. It never overwrites an existing tenant document
 * (reported `exists`), never touches the install-global originals, and is idempotent.
 *
 * Usage:
 *   node scripts/aics-migrate-personalization.mjs --workspace <workspaceId> [--workspace ...] \
 *     [--data-dir <abs data dir>] [--dry]
 */
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function parseArgs(argv) {
  const options = { workspaces: [], dry: false };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--dry") { options.dry = true; continue; }
    if (arg === "--data-dir") { options.dataDir = argv[++index]; continue; }
    if (arg === "--workspace") {
      const value = argv[++index] ?? "";
      if (!UUID.test(value)) throw new Error(`--workspace must be a workspace uuid: got ${value}`);
      options.workspaces.push(value);
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  if (options.workspaces.length === 0) throw new Error("at least one --workspace <uuid> is required");
  return options;
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const options = parseArgs(process.argv.slice(2));
const dataDir = resolve(options.dataDir ?? process.env.TOONFLOW_DATA_DIR ?? join(repoRoot, "data"));
if (!existsSync(dataDir)) throw new Error(`data dir not found: ${dataDir}`);

const DOCUMENTS = [
  { name: "AGENTS.md", source: join(dataDir, "AGENTS.md"), relative: "AGENTS.md", mode: 0o600 },
  { name: "memories/memory.md", source: join(dataDir, "memories", "memory.md"), relative: join("memories", "memory.md"), mode: 0o600 },
];

async function contents(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

let problems = 0;
for (const workspaceId of options.workspaces) {
  const root = join(dataDir, "workspaces", workspaceId);
  console.log(`workspace ${workspaceId}  (${root})`);
  if (!options.dry && !existsSync(root)) {
    console.log("  skip: workspace root does not exist (no such tenant on this install)");
    problems++;
    continue;
  }
  for (const document of DOCUMENTS) {
    const source = await contents(document.source);
    if (source === undefined) {
      console.log(`  ${document.name}: no install-global document — nothing to migrate`);
      continue;
    }
    const target = join(root, document.relative);
    const existing = await contents(target);
    if (existing !== undefined) {
      console.log(`  ${document.name}: exists — left untouched (${existing.length} chars)`);
      continue;
    }
    if (options.dry) {
      console.log(`  ${document.name}: would copy ${source.length} chars`);
      continue;
    }
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await writeFile(target, source, { encoding: "utf8", mode: document.mode });
    const written = await contents(target);
    if (written !== source) {
      console.log(`  ${document.name}: read-back mismatch`);
      problems++;
      continue;
    }
    console.log(`  ${document.name}: copied ${source.length} chars → ${target}`);
  }
}

process.exit(problems ? 1 : 0);
