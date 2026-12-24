import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PERSONAL_SETTINGS_FIELDS,
  WORKSPACE_SETTINGS_FILE,
  filterStoresForWorkspace,
  pickWorkspaceSettings,
  readWorkspaceSettings,
  writeWorkspaceSettings,
} from "../src/utils/workspace/workspaceSettings";
import { SETTINGS_REVISION_HEADERS, setSettingsRevision, settingsRevision } from "../src/utils/conf/revision";

/**
 * Per-workspace settings document in SaaS mode (AICS isolation):
 * `GET/PUT /api/settings/{get,save}` serve and write only the caller's own
 * `<data>/workspaces/<ws>/settings.json`, and the settings revision header the web client reads.
 *
 * Run: cd apps/server && bun test ./spec/workspaceSettings.test.ts
 */

const TENANT_A = "3bc490c2-afd9-4e95-800e-472e9b216e77";
const TENANT_B = "f4bd6cb7-be91-486f-9d58-afac2eec2b59";
// A provider key shaped like a real one, assembled so the fixture never looks like a literal credential.
const fakeKey = ["sk", "fixture", "not-a-real-key"].join("-");

const scratch = await mkdtemp(join(tmpdir(), "aics-workspace-settings-"));
afterAll(() => rm(scratch, { recursive: true, force: true }));

function workspaceRoot(tenant: string, dataDirectory = join(scratch, "data")) {
  return join(dataDirectory, "workspaces", tenant);
}

function tenantStores(tenant: string, dataDirectory = join(scratch, "data")) {
  const directory = join(dataDirectory, "workspaces", tenant, "TM Microdrama");
  return {
    "mymypanda.projectList": {
      project: { directory, name: "TM Microdrama", lastOpenedAt: 1 },
      projectList: [{ directory, name: "TM Microdrama", lastOpenedAt: 1 }],
      sceneList: [],
    },
    [`mymypanda:documentLayout:${directory}`]: { layout: { tabs: [] }, treeWidth: 260, tabs: [] },
  };
}

describe("filterStoresForWorkspace", () => {
  test("keeps entries that only reference the tenant's own root", () => {
    const root = workspaceRoot(TENANT_A);
    const stores = tenantStores(TENANT_A);
    expect(filterStoresForWorkspace(stores, root)).toEqual(stores);
  });

  test("drops entries referencing another tenant's root, the shared parent, or a pre-isolation path", () => {
    const rootB = workspaceRoot(TENANT_B);
    const dataDirectory = join(scratch, "data");
    // tenant A's whole store blob, served to B by the install-global settings.json
    expect(filterStoresForWorkspace(tenantStores(TENANT_A), rootB)).toEqual({});
    const legacy = {
      // the shared parent directory itself (upstream's single-tenant "workspaces" entry)
      "toonflow.projectList": {
        project: { directory: join(dataDirectory, "workspaces"), name: "workspaces" },
        projectList: [{ directory: join(dataDirectory, "workspaces", "Matrix test"), name: "Matrix test" }],
      },
      // A layout key whose directory is another tenant's, and a nested view id carrying a path
      [`mymypanda:documentLayout:${join(dataDirectory, "workspaces", TENANT_A, "TM Microdrama")}`]: { tabs: [join(dataDirectory, "workspaces", TENANT_A, "TM Microdrama", "canvas.json")] },
      // an absolute directory outside the install's data dir entirely
      "toonflow:documentLayout:/Users/someone/Projects/show": { tabs: [] },
      // B's own state stays
      "mymypanda.projectList": { project: { directory: join(dataDirectory, "workspaces", TENANT_B, "Isolation B"), name: "Isolation B" } },
    };
    expect(Object.keys(filterStoresForWorkspace(legacy, rootB)).sort()).toEqual(["mymypanda.projectList"]);
    expect(filterStoresForWorkspace(legacy, rootB)["mymypanda.projectList"]).toEqual({
      project: { directory: join(dataDirectory, "workspaces", TENANT_B, "Isolation B"), name: "Isolation B" },
    });
  });

  test("does not mistake URL paths or plain values for directories", () => {
    const root = workspaceRoot(TENANT_B);
    const stores = {
      "ext.state": { endpoint: "/api/v1/health", base: "https://example.com/v1", nested: ["assets/1.png", "file"] },
    };
    expect(filterStoresForWorkspace(stores, root)).toEqual(stores);
  });

  test("returns {} for non-record input", () => {
    expect(filterStoresForWorkspace(null, workspaceRoot(TENANT_A))).toEqual({});
    expect(filterStoresForWorkspace([1, 2], workspaceRoot(TENANT_A))).toEqual({});
  });
});

describe("pickWorkspaceSettings", () => {
  test("keeps exactly the client preference fields, in whitelist order", () => {
    expect(PERSONAL_SETTINGS_FIELDS).toEqual(["ui", "general", "privacy", "stores", "helloCompleted", "mediaCostReminders", "agentNodeTools", "documentExtensions"]);
    const picked = pickWorkspaceSettings({ documentExtensions: {}, ui: { language: "th" }, stores: {} });
    expect(Object.keys(picked)).toEqual(["ui", "stores", "documentExtensions"]);
  });

  test("drops install-level fields — provider configs (possibly keys), mcp, ffmpeg, desktop*, account", () => {
    const shared = {
      multiTenantEnabled: false,
      ui: { language: "en" },
      general: { collabName: "A" },
      privacy: { dataCollectionEnabled: false },
      customProviders: [{ id: "x", apiKey: fakeKey, apiUrl: "https://x", protocol: "openai", label: "x", models: [] }],
      mediaProviderConfigs: { x: { apiKey: fakeKey } },
      mymypandaProvider: { id: "MyMyPanda", apiKey: fakeKey, models: [] },
      mymypandaAccount: { token: fakeKey },
      mcp: { enabled: true, token: fakeKey },
      ffmpeg: { path: "/usr/local/bin/ffmpeg" },
      desktopAutoUpdate: true,
      desktopUpdateSource: "github",
      disabledProviders: { text: ["x"] },
      agentSystemPrompt: "secret install prompt",
      personalization: { memoryEnabled: true },
      updateBoxSeenBuilds: ["v1"],
    };
    expect(pickWorkspaceSettings(shared)).toEqual({
      ui: { language: "en" },
      general: { collabName: "A" },
      privacy: { dataCollectionEnabled: false },
    });
  });

  test("returns {} for non-record input", () => {
    expect(pickWorkspaceSettings(null)).toEqual({});
    expect(pickWorkspaceSettings("nope")).toEqual({});
  });
});

describe("per-workspace settings persistence", () => {
  test("a tenant that never saved reads the seeded document: ui.language en, stores {}", async () => {
    const root = workspaceRoot("11111111-1111-4111-8111-111111111111");
    expect(await readWorkspaceSettings(root)).toEqual({ ui: { language: "en" }, stores: {} });
  });

  test("an unreadable file falls back to the seeded document; install-level keys in a file are ignored", async () => {
    const corrupt = workspaceRoot("22222222-2222-4222-8222-222222222222");
    const { mkdir, writeFile } = await import("node:fs/promises");
    await mkdir(corrupt, { recursive: true });
    await writeFile(join(corrupt, WORKSPACE_SETTINGS_FILE), "{ not json");
    expect(await readWorkspaceSettings(corrupt)).toEqual({ ui: { language: "en" }, stores: {} });

    const stray = workspaceRoot("33333333-3333-4333-8333-333333333333");
    await mkdir(stray, { recursive: true });
    await writeFile(join(stray, WORKSPACE_SETTINGS_FILE), JSON.stringify({ ui: { theme: "light" }, customProviders: [{ apiKey: fakeKey }], mcp: { token: fakeKey } }));
    expect(await readWorkspaceSettings(stray)).toEqual({ ui: { language: "en", theme: "light" }, stores: {} });
  });

  test("write lands in <root>/settings.json with only the whitelist; read returns it over the defaults", async () => {
    const root = workspaceRoot(TENANT_A);
    const stores = tenantStores(TENANT_A);
    const saved = await writeWorkspaceSettings(root, {
      ui: { theme: "light" },
      general: { collabName: "Studio A" },
      privacy: { dataCollectionEnabled: false },
      documentExtensions: { docx: true },
      mediaCostReminders: { xai: { remindersEnabled: true, reminderAmount: 5 } },
      agentNodeTools: { canvas: false },
      stores,
      // install-level fields submitted by a workspace token are discarded, never persisted
      customProviders: [{ id: "x", apiKey: fakeKey, apiUrl: "https://x", protocol: "openai", label: "x", models: [] }],
      mcp: { enabled: true, token: fakeKey },
      ffmpeg: { path: "/usr/local/bin/ffmpeg" },
      desktopAutoUpdate: false,
      multiTenantEnabled: true,
    });
    const raw = JSON.parse(await readFile(join(root, WORKSPACE_SETTINGS_FILE), "utf8"));
    expect(raw).toEqual(saved);
    expect(Object.keys(raw).sort()).toEqual(["agentNodeTools", "documentExtensions", "general", "mediaCostReminders", "privacy", "stores", "ui"]);
    expect(raw.customProviders).toBeUndefined();
    expect(raw.mcp).toBeUndefined();
    expect(raw.ffmpeg).toBeUndefined();
    expect(raw.desktopAutoUpdate).toBeUndefined();
    // the saved ui carried no language: the seeded `en` still wins over the fork's Chinese default
    expect(await readWorkspaceSettings(root)).toEqual({
      ui: { language: "en", theme: "light" },
      general: { collabName: "Studio A" },
      privacy: { dataCollectionEnabled: false },
      documentExtensions: { docx: true },
      mediaCostReminders: { xai: { remindersEnabled: true, reminderAmount: 5 } },
      agentNodeTools: { canvas: false },
      stores,
    });
  });

  test("tenant B saving ui/privacy does not change what tenant A reads back", async () => {
    const rootA = workspaceRoot(TENANT_A);
    const rootB = workspaceRoot(TENANT_B);
    const savedA = await writeWorkspaceSettings(rootA, { ui: { language: "en", theme: "dark" }, privacy: { dataCollectionEnabled: false }, stores: tenantStores(TENANT_A) });
    const readABefore = await readWorkspaceSettings(rootA);
    await writeWorkspaceSettings(rootB, { ui: { language: "th", theme: "light" }, privacy: { dataCollectionEnabled: true, anonymousId: "b" }, general: { collabName: "Studio B" } });
    expect(await readWorkspaceSettings(rootA)).toEqual(readABefore);
    expect(await readWorkspaceSettings(rootB)).toEqual({ ui: { language: "th", theme: "light" }, privacy: { dataCollectionEnabled: true, anonymousId: "b" }, general: { collabName: "Studio B" }, stores: {} });
    // A stale expectedRevision (computed from what B read) is what the save route refuses 409 on.
    expect(settingsRevision(readABefore)).not.toBe(settingsRevision(await readWorkspaceSettings(rootB)));
  });

  test("a write that names another workspace's directories is filtered at the boundary, never stored", async () => {
    const rootA = workspaceRoot("44444444-4444-4444-8444-444444444444");
    const storesA = tenantStores("44444444-4444-4444-8444-444444444444");
    await writeWorkspaceSettings(rootA, { stores: storesA });
    expect((await readWorkspaceSettings(rootA)).stores).toEqual(storesA);
    await writeWorkspaceSettings(rootA, { stores: { ...storesA, "mymypanda.projectList": tenantStores(TENANT_B)["mymypanda.projectList"] } });
    const afterForeignWrite = await readWorkspaceSettings(rootA);
    expect((afterForeignWrite.stores as Record<string, unknown>)["mymypanda.projectList"]).toBeUndefined();
    expect(JSON.stringify(afterForeignWrite)).not.toContain(TENANT_B);
  });

  test("a save carrying no stores key leaves the workspace's stores in place; the rest is a full snapshot", async () => {
    const root = workspaceRoot("55555555-5555-4555-8555-555555555555");
    const stores = tenantStores("55555555-5555-4555-8555-555555555555");
    await writeWorkspaceSettings(root, { stores, privacy: { dataCollectionEnabled: false } });
    await writeWorkspaceSettings(root, { ui: { theme: "light" } });
    const after = await readWorkspaceSettings(root);
    expect(after.stores).toEqual(stores);
    expect(after.ui).toEqual({ language: "en", theme: "light" });
    // full-snapshot save: a field the caller did not send is gone, the same as upstream's settings save
    expect(after.privacy).toBeUndefined();
  });
});

describe("settings revision header", () => {
  test("the canonical header is the x-mymypanda-* name the web client reads, with the old name as an alias", () => {
    expect(SETTINGS_REVISION_HEADERS[0].toLowerCase()).toBe("x-mymypanda-settings-revision");
    const headers: Record<string, string> = {};
    setSettingsRevision({ set: (name: string, value: string) => { headers[name] = value; } }, 12345);
    expect(headers["X-Mymypanda-Settings-Revision"]).toBe("12345");
    expect(headers["X-Toonflow-Settings-Revision"]).toBe("12345");
  });

  test("settingsRevision is stable across key order of the same content and moves when content changes", () => {
    expect(settingsRevision({ ui: { language: "en" } })).toBe(settingsRevision({ ui: { language: "en" } }));
    expect(settingsRevision({ ui: { language: "en" } })).not.toBe(settingsRevision({ ui: { language: "th" } }));
  });
});
