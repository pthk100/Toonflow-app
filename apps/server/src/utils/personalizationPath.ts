import { join } from "node:path";

/**
 * ACT (AICS SaaS isolation): path resolution and switch rules for the personalization documents
 * (`memory` → `memories/memory.md`, `agents` → `AGENTS.md`).
 *
 * Kept free of `conf`, express and the filesystem so the unit check
 * (`spec/personalization.test.ts`) can exercise it without opening the live data directory —
 * `utils/personalization.ts` adds the reads, writes, locks and symlink checks on top.
 */

export type PersonalizationDocument = "memory" | "agents";

/** Where each document lives, relative to the directory that owns it (the base directory). */
export const PERSONALIZATION_DOCUMENTS: Record<PersonalizationDocument, string> = {
  memory: "memories/memory.md",
  agents: "AGENTS.md",
};

const WORKSPACE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Which directory owns the personalization documents.
 *
 * - Non-SaaS installs (desktop / standalone): the shared data directory `<data>`, unchanged
 *   (`<data>/memories/memory.md`, `<data>/AGENTS.md`).
 * - SaaS mode (`TOONFLOW_AUTH=disabled`, one fork serving every studio workspace): the caller's
 *   tenant root `<data>/workspaces/<workspaceId>`, so every workspace token reads and writes its
 *   own memory + AGENTS.md and a save from one tenant never changes what another reads, nor the
 *   install-global files. The workspace id comes only from the verified control-plane answer
 *   (`createSaasAuth` → request context), never from a query, body or header; the uuid check is
 *   belt and braces against a traversal shape. With SaaS on and no verified identity the call is
 *   refused (fail closed) instead of falling back to the shared data directory.
 */
export function personalizationBaseDirectory(options: { dataDirectory: string; saas: boolean; workspaceId: string | null }): string {
  if (!options.saas) return options.dataDirectory;
  const workspaceId = options.workspaceId;
  if (!workspaceId || !WORKSPACE_ID.test(workspaceId)) {
    throw Object.assign(new Error("this route requires a verified workspace token (SaaS mode)"), {
      status: 401, code: "unauthenticated", aicsError: "unauthenticated",
    });
  }
  return join(options.dataDirectory, "workspaces", workspaceId);
}

/** The absolute path of `document` for the given scope; throws 400 on an unknown document. */
export function personalizationDocumentPath(
  options: { dataDirectory: string; saas: boolean; workspaceId: string | null; document: PersonalizationDocument },
): string {
  if (!Object.hasOwn(PERSONALIZATION_DOCUMENTS, options.document)) throw Object.assign(new Error("个性化文档类型无效"), { status: 400 });
  return join(personalizationBaseDirectory(options), PERSONALIZATION_DOCUMENTS[options.document]);
}

/** Upstream's memory switch rule: on unless `personalization.memoryEnabled === false`. */
export function memoryEnabled(value: unknown) {
  return !value || typeof value !== "object" || Array.isArray(value) || (value as Record<string, unknown>).memoryEnabled !== false;
}
