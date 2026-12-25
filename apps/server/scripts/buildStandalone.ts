import { $ } from "bun";
import { existsSync, readdir, rm } from "@mymypanda/file";
import { resolve } from "node:path";
import { checkStudioApprovalsBundle } from "../../../scripts/checks/studioApprovalsBundle.mjs";

const projectDir = resolve(import.meta.dirname, "../../..");

// ACT: Bun 1.3.14 在 Linux 的 --filter 会误读小驼峰目录；修复后可复用根目录的批量构建命令。
for (const group of ["nodes", "tools", "ext"]) {
  const groupDirectory = resolve(projectDir, "packages", group);
  await rm(resolve(projectDir, "build", group), { recursive: true, force: true });
  for (const entry of await readdir(groupDirectory, { withFileTypes: true })) {
    if (!entry.isDirectory() || !existsSync(resolve(groupDirectory, entry.name, "package.json"))) continue;
    await $`${process.execPath} run build`
      .cwd(resolve(groupDirectory, entry.name))
      .env({ ...process.env, NODE_ENV: "production" });
  }
}

await $`${process.execPath} run build`.cwd(resolve(projectDir, "apps/web"));
const serverTask = process.argv.includes("--assets-only") ? "build:modules" : "build";
await $`${process.execPath} run ${serverTask}`.cwd(resolve(projectDir, "apps/server"));

// ACT: the studio approval store is compiled into the web chunk and every node UMD; a module-level
// Map gives each bundle its own copy and breaks "Approve & render" at runtime, so assert the built
// bundles share the globalThis key before the build is declared good.
const approvalBundle = checkStudioApprovalsBundle(projectDir);
if (!approvalBundle.ok) {
  for (const failure of approvalBundle.failures) console.error(`studioApprovals bundle check: ${failure}`);
  process.exit(1);
}
