import { mkdir, readFile, readFileSync, writeAtomic } from "@mymypanda/file";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * ACT (AICS SaaS isolation): the per-workspace settings document.
 *
 * `data/settings.json` is one install-global file: `ui`, `general`, `privacy`, the client stores
 * (`mymypanda.projectList`, `*documentLayout:<abs directory>`), the provider configuration
 * (`customProviders`, `mediaProviderConfigs`, `mymypandaProvider`, `mymypandaAccount`), `mcp`,
 * `ffmpeg`, `desktop*`, … In SaaS mode one fork instance serves every studio workspace, so serving
 * that document to a workspace token handed tenant A's project list and directory paths to tenant
 * B's shell, let one tenant's save overwrite what another tenant reads back, and would hand out
 * provider credentials if the operator ever configured one through the fork.
 *
 * In SaaS mode the client preference fields are therefore per workspace:
 *
 *   <workspace root>/settings.json   = { ui, general, privacy, stores, helloCompleted,
 *                                        mediaCostReminders, agentNodeTools, documentExtensions }
 *
 * where the workspace root is `<data>/workspaces/<workspaceId>` — the folder
 * `getWorkspaceRoot(req)` returns for the request's verified workspace token. The whitelist is the
 * same one multiTenant mode saves per account (`PERSONAL_SETTINGS_FIELDS`); install-level fields
 * are never read from or written to this file, so a tenant save cannot touch the shared
 * `data/settings.json` and the shared file is never served to a workspace token.
 *
 * `ui.language` is seeded `en` for a workspace that has never saved: the fork's install default is
 * Chinese and the AICS canvas ships en/th only, so a new tenant must not start on the Chinese UI.
 *
 * Reads and writes are filtered against the workspace root as well: a store entry that references a
 * directory outside the tenant root (a pre-isolation path, another tenant's folder, the shared
 * `workspaces` parent) is dropped instead of served — such an entry could only 404/403 in the shell.
 *
 * Non-SaaS (desktop / standalone / multiTenant) installs keep the shared `settings.json` (or the
 * per-account row) unchanged.
 */

/**
 * The settings fields a workspace (or, in multiTenant mode, an account) owns.
 *
 * `personalization` joins the whitelist because its only setting (`memoryEnabled`) gates the
 * per-workspace memory + AGENTS.md documents (`utils/personalization.ts`): with the documents
 * scoped per workspace, the switch that turns memory on/off has to be per workspace too, or one
 * tenant would be flipping another tenant's memory. In multiTenant mode memory stays off
 * regardless of the stored value (`isMemoryEnabled()` refuses when `isEnabled()`).
 */
export const PERSONAL_SETTINGS_FIELDS = [
  "ui",
  "general",
  "privacy",
  "personalization",
  "stores",
  "helloCompleted",
  "mediaCostReminders",
  "agentNodeTools",
  "documentExtensions",
] as const;

/** Defaults a workspace starts from before it has saved anything of its own. */
const DEFAULT_UI_SETTINGS = { language: "en" } as const;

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

/** The personal-preference fields of `settings`, in a fixed order; everything else is dropped. */
export function pickWorkspaceSettings(settings: unknown): Record<string, unknown> {
  if (!isRecord(settings)) return {};
  const ordered: Record<string, unknown> = {};
  for (const key of PERSONAL_SETTINGS_FIELDS) if (Object.hasOwn(settings, key)) ordered[key] = settings[key];
  return ordered;
}

/** What is on disk for this workspace: its own personal fields, or `{}` when it has never saved. */
async function readWorkspaceSettingsFile(workspaceRoot: string): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(join(workspaceRoot, WORKSPACE_SETTINGS_FILE), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    if (error instanceof SyntaxError) {
      console.warn(`[settings.workspace] ignoring unreadable ${join(workspaceRoot, WORKSPACE_SETTINGS_FILE)}: ${error.message}`);
      return {};
    }
    throw error;
  }
  // Unknown keys in the file (an install-level field written by hand, a retired field) are ignored.
  return pickWorkspaceSettings(parsed);
}

/**
 * The workspace's own `personalization` block, read synchronously.
 *
 * `isMemoryEnabled()` (`utils/personalization.ts`) is a synchronous gate called on every agent turn
 * (`agent/runtime/resources.ts`, `agent/tools/memory.ts`), so the per-workspace setting cannot be
 * awaited there. A missing or unreadable file means "no preference saved": the upstream default
 * (memory enabled) applies. Standalone installs read the shared `data/settings.json` instead.
 */
export function readWorkspacePersonalizationBlockSync(workspaceRoot: string): unknown {
  let text: string;
  try {
    text = readFileSync(join(workspaceRoot, WORKSPACE_SETTINGS_FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) {
      console.warn(`[settings.workspace] ignoring unreadable ${join(workspaceRoot, WORKSPACE_SETTINGS_FILE)}: ${error.message}`);
      return undefined;
    }
    throw error;
  }
  return isRecord(parsed) ? parsed.personalization : undefined;
}

/**
 * The caller's settings document: its own saved preferences over the defaults, stores filtered to
 * its root. Pure read — never touches the install-global file.
 */
export async function readWorkspaceSettings(workspaceRoot: string): Promise<Record<string, unknown>> {
  const stored = await readWorkspaceSettingsFile(workspaceRoot);
  const storedUi = isRecord(stored.ui) ? stored.ui : {};
  return pickWorkspaceSettings({
    ...stored,
    ui: { ...DEFAULT_UI_SETTINGS, ...storedUi },
    stores: filterStoresForWorkspace(stored.stores, workspaceRoot),
  });
}

/**
 * Persist the caller's personal settings; anything outside the whitelist is dropped and stores
 * naming another directory are filtered. A save that carries no `stores` key at all leaves the
 * workspace's stores in place (the web client always sends them; a settings-only client must not
 * wipe the project list).
 */
export async function writeWorkspaceSettings(workspaceRoot: string, settings: unknown): Promise<Record<string, unknown>> {
  const picked = pickWorkspaceSettings(settings);
  let stores: unknown = picked.stores;
  if (!Object.hasOwn(picked, "stores")) {
    const existing = await readWorkspaceSettingsFile(workspaceRoot);
    if (Object.hasOwn(existing, "stores")) stores = existing.stores;
  }
  const document = stores === undefined ? picked : pickWorkspaceSettings({ ...picked, stores: filterStoresForWorkspace(stores, workspaceRoot) });
  await mkdir(workspaceRoot, { recursive: true, mode: 0o700 });
  await writeAtomic(join(workspaceRoot, WORKSPACE_SETTINGS_FILE), `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 });
  return document;
}
