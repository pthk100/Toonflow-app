#!/usr/bin/env node
// Regression guard for the studioApprovals split-bundle defect.
//
// packages/nodeShared/src/studioApprovals.ts is compiled into two independent build outputs:
//   - the host web bundle (apps/web/src/lib/mediaCostReminder.ts -> setStudioApproval)
//   - each node UMD bundle (packages/nodeShared/src/useNodeGeneration.ts -> takeStudioApproval)
// A module-level Map in that file gives each bundle its own Map, so "Approve & render" throws
// "AICS Studio approval was not minted for this quote" before /api/ai/media/generate is sent.
// The store has to resolve through Symbol.for("mymypanda.studioApprovals") on globalThis.
//
// Usage (after `bun run build`):
//   node scripts/checks/studioApprovalsBundle.mjs [repo-root]
//   bun scripts/checks/studioApprovalsBundle.mjs [repo-root]
// Exit 0 when every built bundle carrying the setter or the reader resolves the shared key, 1 otherwise.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const MINT_ERROR = "AICS Studio approval was not minted for this quote";
const SETTER = "/api/ai/aics/approve";
const SHARED_KEY = "mymypanda.studioApprovals";
const SKIP_DIRECTORIES = new Set(["node_modules", "startupNative"]);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRECTORIES.has(name)) continue;
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) walk(path, out);
    else if (name.endsWith(".js")) out.push(path);
  }
  return out;
}

/**
 * Scan `<root>/build` for bundles that consume the studio approval store and assert they share
 * the globalThis key. Returns `{ ok, hostChunks, readers, failures }`.
 */
export function checkStudioApprovalsBundle(root = process.cwd()) {
  const buildDirectory = join(root, "build");
  let bundles;
  try {
    bundles = walk(buildDirectory);
  } catch (error) {
    return { ok: false, hostChunks: [], readers: [], failures: [`cannot scan ${buildDirectory}: ${error.message}`] };
  }
  const readers = bundles.filter(path => readFileSync(path, "utf8").includes(MINT_ERROR));
  const hostChunks = bundles.filter(path => path.includes(`${join("web", "assets")}`) && readFileSync(path, "utf8").includes(SETTER));
  const failures = [];
  const inspect = (list, label) => {
    if (!list.length) failures.push(`no ${label} found in build/`);
    for (const path of list) {
      const shown = relative(root, path);
      const source = readFileSync(path, "utf8");
      console.log(`  ${source.includes(SHARED_KEY) ? "ok  " : "FAIL"} ${shown}`);
      if (!source.includes(SHARED_KEY)) failures.push(`${shown}: carries the approval store but not Symbol.for("${SHARED_KEY}") (own module-level Map)`);
    }
  };
  console.log(`host web chunks carrying the approval setter: ${hostChunks.length}`);
  inspect(hostChunks, "host web chunk carrying the approval setter");
  console.log(`node UMD bundles carrying the approval reader: ${readers.length}`);
  inspect(readers, "node UMD bundle carrying the approval reader");
  return { ok: failures.length === 0, hostChunks, readers, failures };
}

if (import.meta.main) {
  const root = process.argv[2] ?? process.cwd();
  const result = checkStudioApprovalsBundle(root);
  if (!result.ok) {
    for (const failure of result.failures) console.error(`FAIL: ${failure}`);
    process.exit(1);
  }
  console.log("ok: studio approval store is shared across host and node bundles");
}
