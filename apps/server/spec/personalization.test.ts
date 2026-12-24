import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PERSONALIZATION_DOCUMENTS,
  memoryEnabled,
  personalizationBaseDirectory,
  personalizationDocumentPath,
} from "../src/utils/personalizationPath";
import { WORKSPACE_SETTINGS_FILE, readWorkspacePersonalizationBlockSync } from "../src/utils/workspace/workspaceSettings";

/**
 * Per-workspace personalization documents in SaaS mode (AICS isolation):
 * `/api/settings/personalization/get|save` and the agent's global memory / AGENTS.md read
 * `<data>/workspaces/<ws>/memories/memory.md` and `<data>/workspaces/<ws>/AGENTS.md` for the
 * caller's verified workspace, never the install-global `<data>/memories` / `<data>/AGENTS.md`.
 *
 * Run: cd apps/server && bun test ./spec/personalization.test.ts
 */

const TENANT_A = "3bc490c2-afd9-4e95-800e-472e9b216e77";
const TENANT_B = "f4bd6cb7-be91-486f-9d58-afac2eec2b59";

const scratch = await mkdtemp(join(tmpdir(), "aics-personalization-"));
afterAll(() => rm(scratch, { recursive: true, force: true }));

const dataDirectory = join(scratch, "data");

describe("personalization path resolution — SaaS mode", () => {
  test("memory and AGENTS.md resolve under the caller's tenant root", () => {
    expect(personalizationDocumentPath({ dataDirectory, saas: true, workspaceId: TENANT_A, document: "memory" }))
      .toBe(join(dataDirectory, "workspaces", TENANT_A, "memories", "memory.md"));
    expect(personalizationDocumentPath({ dataDirectory, saas: true, workspaceId: TENANT_A, document: "agents" }))
      .toBe(join(dataDirectory, "workspaces", TENANT_A, "AGENTS.md"));
  });

  test("two workspaces get two distinct documents, and neither is the install-global path", () => {
    for (const document of ["memory", "agents"] as const) {
      const a = personalizationDocumentPath({ dataDirectory, saas: true, workspaceId: TENANT_A, document });
      const b = personalizationDocumentPath({ dataDirectory, saas: true, workspaceId: TENANT_B, document });
      expect(a).not.toBe(b);
      // the install-global files are `<data>/memories/memory.md` and `<data>/AGENTS.md`
      expect(a).not.toBe(join(dataDirectory, PERSONALIZATION_DOCUMENTS[document]));
      expect(a.startsWith(join(dataDirectory, "workspaces", TENANT_A))).toBe(true);
      expect(b.startsWith(join(dataDirectory, "workspaces", TENANT_B))).toBe(true);
    }
  });

  test("no verified workspace id is refused (fail closed, never the shared data dir)", () => {
    for (const workspaceId of [null, "", "..", "../../etc", "not-a-uuid", `${TENANT_A}/../${TENANT_B}`]) {
      expect(() => personalizationBaseDirectory({ dataDirectory, saas: true, workspaceId })).toThrow();
      try {
        personalizationBaseDirectory({ dataDirectory, saas: true, workspaceId });
      } catch (error) {
        expect((error as { status?: number }).status).toBe(401);
        expect((error as { aicsError?: string }).aicsError).toBe("unauthenticated");
      }
    }
  });

  test("the workspace id must be a real uuid before it is joined into a path", () => {
    expect(personalizationBaseDirectory({ dataDirectory, saas: true, workspaceId: TENANT_A }))
      .toBe(join(dataDirectory, "workspaces", TENANT_A));
    expect(() => personalizationBaseDirectory({ dataDirectory, saas: true, workspaceId: `${TENANT_A}/..` })).toThrow();
  });
});

describe("personalization path resolution — non-SaaS installs stay on the shared data dir", () => {
  test("standalone keeps `<data>/memories/memory.md` and `<data>/AGENTS.md`", () => {
    expect(personalizationDocumentPath({ dataDirectory, saas: false, workspaceId: null, document: "memory" }))
      .toBe(join(dataDirectory, "memories", "memory.md"));
    expect(personalizationDocumentPath({ dataDirectory, saas: false, workspaceId: null, document: "agents" }))
      .toBe(join(dataDirectory, "AGENTS.md"));
  });

  test("an unknown document is refused 400", () => {
    expect(() => personalizationDocumentPath({ dataDirectory, saas: true, workspaceId: TENANT_A, document: "settings" as never }))
      .toThrow();
  });
});

describe("isMemoryEnabled's rule and the per-workspace switch", () => {
  test("on unless personalization.memoryEnabled is exactly false", () => {
    expect(memoryEnabled(undefined)).toBe(true);
    expect(memoryEnabled({})).toBe(true);
    expect(memoryEnabled({ memoryEnabled: true })).toBe(true);
    expect(memoryEnabled({ memoryEnabled: "false" })).toBe(true);
    expect(memoryEnabled({ memoryEnabled: false })).toBe(false);
    expect(memoryEnabled([])).toBe(true);
  });

  test("the switch is read from the workspace's own settings.json, not another workspace's", async () => {
    const rootA = join(dataDirectory, "workspaces", TENANT_A);
    const rootB = join(dataDirectory, "workspaces", TENANT_B);
    await mkdir(rootA, { recursive: true });
    await writeFile(join(rootA, WORKSPACE_SETTINGS_FILE), JSON.stringify({ personalization: { memoryEnabled: false } }));
    // B never saved: no file → upstream default (memory on)
    expect(memoryEnabled(readWorkspacePersonalizationBlockSync(rootA))).toBe(false);
    expect(memoryEnabled(readWorkspacePersonalizationBlockSync(rootB))).toBe(true);
    // an install-level field in B's file cannot carry the switch over from A's document
    await mkdir(rootB, { recursive: true });
    await writeFile(join(rootB, WORKSPACE_SETTINGS_FILE), JSON.stringify({ ui: { language: "th" }, mcp: { token: "x" } }));
    expect(memoryEnabled(readWorkspacePersonalizationBlockSync(rootB))).toBe(true);
    expect(memoryEnabled(readWorkspacePersonalizationBlockSync(rootA))).toBe(false);
  });

  test("an unreadable workspace settings file does not throw", async () => {
    const root = join(dataDirectory, "workspaces", "66666666-6666-4666-8666-666666666666");
    await mkdir(root, { recursive: true });
    await writeFile(join(root, WORKSPACE_SETTINGS_FILE), "{ not json");
    expect(memoryEnabled(readWorkspacePersonalizationBlockSync(root))).toBe(true);
  });
});
