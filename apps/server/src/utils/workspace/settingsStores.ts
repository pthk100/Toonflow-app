import { mkdir, readFile, writeAtomic } from "@mymypanda/file";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * ACT (AICS SaaS isolation): per-workspace client store state (`settings.stores`).
 *
 * `data/settings.json` is one install-global file. Its `stores` map is the browser's persisted pinia
 * state — `mymypanda.projectList` / `toonflow.projectList` (last-opened project name + absolute
 * directory) and `*documentLayout:<abs directory>` — so it carries tenant directory paths and project
 * names. In SaaS mode one fork instance serves every studio workspace, so serving the shared blob
 * handed tenant A's project list to tenant B's shell and let a store save from one workspace overwrite
 * the other's.
 *
 * In SaaS mode the stores live with the tenant instead: `<workspace root>/settings.json`
 * (`{ "stores": {…} }`), where the workspace root is `<data>/workspaces/<workspaceId>` — the same
 * folder `getWorkspaceRoot(req)` returns for the request's verified workspace token. The shared
 * `data/settings.json` no longer carries a `stores` key.
 *
 * Reads and writes are filtered against the workspace root as well: a store entry that references a
 * directory outside the tenant root (a pre-isolation path, another tenant's folder, the shared
 * `workspaces` parent) is dropped instead of served — such an entry could only 404/403 in the shell.
 *
 * Non-SaaS (desktop / standalone) installs keep `stores` in `settings.json`, unchanged upstream
 * behaviour.
 */

export const WORKSPACE_SETTINGS_FILE = "settings.json";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// A stored absolute filesystem path: either a known POSIX root or a Windows drive. URL paths
// (`/api/...`, `//host/...`), extensions and view ids are deliberately not matched.
const ABSOLUTE_PATH = /(?:^|[\s"'`([{,=:])((?:\/(?:Users|home|Volumes|private|var|tmp|opt|root|mnt|srv|etc|usr)\/)[^\s"'`[\]{}()<>,;]*|[A-Za-z]:[\\/][^\s"'`[\]{}()<>,;]*)/g;
const PATH_DELIMITER = /[\s"'`[\]{}()<>,;]/;

function isInside(root: string, candidate: string): boolean {
  const offset = relative(root, candidate);
  return offset === "" || (offset !== ".." && !offset.startsWith(`..${sep}`) && !isAbsolute(offset));
}

function absolutePathsIn(text: string, dataDirectory: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(ABSOLUTE_PATH)) found.push(match[1]);
  // The data directory itself may sit on a root the pattern does not list; any path under it is a
  // directory reference too (it is what the tenant roots are carved out of).
  if (dataDirectory && text.includes(dataDirectory)) {
    for (let index = text.indexOf(dataDirectory); index >= 0; index = text.indexOf(dataDirectory, index + dataDirectory.length)) {
      const rest = text.slice(index);
      const cut = rest.search(PATH_DELIMITER);
      found.push(cut === -1 ? rest : rest.slice(0, cut));
    }
  }
  return found;
}

function textReferencesOutside(text: string, workspaceRoot: string, dataDirectory: string): boolean {
  for (const candidate of absolutePathsIn(text, dataDirectory)) {
    if (!isInside(workspaceRoot, resolve(candidate))) return true;
  }
  return false;
}

function valueReferencesOutside(value: unknown, workspaceRoot: string, dataDirectory: string): boolean {
  if (typeof value === "string") return textReferencesOutside(value, workspaceRoot, dataDirectory);
  if (Array.isArray(value)) return value.some(item => valueReferencesOutside(item, workspaceRoot, dataDirectory));
  if (isRecord(value)) {
    return Object.entries(value).some(([key, item]) => textReferencesOutside(key, workspaceRoot, dataDirectory)
      || valueReferencesOutside(item, workspaceRoot, dataDirectory));
  }
  return false;
}

/**
 * Keep only the store entries that reference nothing outside `workspaceRoot`. Pure and exported for
 * the unit check; order of the kept keys is preserved.
 */
export function filterStoresForWorkspace(stores: unknown, workspaceRoot: string): Record<string, unknown> {
  if (!isRecord(stores)) return {};
  const root = resolve(workspaceRoot);
  const dataDirectory = dirname(dirname(root));
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(stores)) {
    if (textReferencesOutside(key, root, dataDirectory)) continue;
    if (valueReferencesOutside(value, root, dataDirectory)) continue;
    kept[key] = value;
  }
  return kept;
}

/** The tenant's own client stores, or `{}` when it has never saved any. */
export async function readWorkspaceStores(workspaceRoot: string): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(join(workspaceRoot, WORKSPACE_SETTINGS_FILE), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    if (error instanceof SyntaxError) {
      console.warn(`[settings.stores] ignoring unreadable ${join(workspaceRoot, WORKSPACE_SETTINGS_FILE)}: ${error.message}`);
      return {};
    }
    throw error;
  }
  return filterStoresForWorkspace(isRecord(parsed) ? parsed.stores : undefined, workspaceRoot);
}

/** Persist the tenant's client stores; anything referencing another directory is dropped. */
export async function writeWorkspaceStores(workspaceRoot: string, stores: unknown): Promise<Record<string, unknown>> {
  const filtered = filterStoresForWorkspace(stores, workspaceRoot);
  await mkdir(workspaceRoot, { recursive: true, mode: 0o700 });
  await writeAtomic(join(workspaceRoot, WORKSPACE_SETTINGS_FILE), `${JSON.stringify({ stores: filtered }, null, 2)}\n`, { mode: 0o600 });
  return filtered;
}

/** `settings` without its `stores` key (the shared-file view in SaaS mode). */
export function withoutStores(settings: Record<string, unknown>): Record<string, unknown> {
  const { stores: _stores, ...rest } = settings;
  return rest;
}
