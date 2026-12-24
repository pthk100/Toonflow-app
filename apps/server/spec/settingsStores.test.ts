import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  WORKSPACE_SETTINGS_FILE,
  filterStoresForWorkspace,
  readWorkspaceStores,
  withoutStores,
  writeWorkspaceStores,
} from "../src/utils/workspace/settingsStores";

/**
 * Per-workspace `settings.stores` (AICS SaaS isolation).
 *
 * Run: cd apps/server && bun test ./spec/settingsStores.test.ts
 */

const TENANT_A = "3bc490c2-afd9-4e95-800e-472e9b216e77";
const TENANT_B = "f4bd6cb7-be91-486f-9d58-afac2eec2b59";

const scratch = await mkdtemp(join(tmpdir(), "aics-settings-stores-"));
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

describe("per-workspace persistence", () => {
  test("write lands in <root>/settings.json; read returns the same stores", async () => {
    const root = workspaceRoot(TENANT_A);
    const stores = tenantStores(TENANT_A);
    const written = await writeWorkspaceStores(root, stores);
    expect(written).toEqual(stores);
    const raw = JSON.parse(await readFile(join(root, WORKSPACE_SETTINGS_FILE), "utf8"));
    expect(raw).toEqual({ stores });
    expect(await readWorkspaceStores(root)).toEqual(stores);
  });

  test("a save for tenant B does not change what tenant A reads back", async () => {
    const rootA = workspaceRoot(TENANT_A);
    const rootB = workspaceRoot(TENANT_B);
    const storesA = tenantStores(TENANT_A);
    await writeWorkspaceStores(rootA, storesA);
    await writeWorkspaceStores(rootB, { "mymypanda.projectList": { project: { directory: join(rootB, "Isolation B"), name: "Isolation B" } } });
    expect(await readWorkspaceStores(rootA)).toEqual(storesA);
    // A write that names another workspace's directories is filtered at the boundary, never stored.
    await writeWorkspaceStores(rootA, { ...storesA, "mymypanda.projectList": tenantStores(TENANT_B)["mymypanda.projectList"] });
    const afterForeignWrite = await readWorkspaceStores(rootA);
    expect(afterForeignWrite["mymypanda.projectList"]).toBeUndefined();
    expect(Object.values(afterForeignWrite).every(value => !JSON.stringify(value).includes(TENANT_B))).toBe(true);
    await writeWorkspaceStores(rootA, storesA);
    expect(await readWorkspaceStores(rootA)).toEqual(storesA);
  });

  test("a tenant with no file reads {}; an unreadable file reads {} instead of failing settings load", async () => {
    const root = workspaceRoot("11111111-1111-4111-8111-111111111111");
    expect(await readWorkspaceStores(root)).toEqual({});
    const corrupt = workspaceRoot("22222222-2222-4222-8222-222222222222");
    const { mkdir, writeFile } = await import("node:fs/promises");
    await mkdir(corrupt, { recursive: true });
    await writeFile(join(corrupt, WORKSPACE_SETTINGS_FILE), "{ not json");
    expect(await readWorkspaceStores(corrupt)).toEqual({});
  });

  test("withoutStores strips the key without mutating the source", () => {
    const settings = { ui: { language: "en" }, stores: { a: 1 } };
    expect(withoutStores(settings)).toEqual({ ui: { language: "en" } });
    expect(settings.stores).toEqual({ a: 1 });
  });
});
