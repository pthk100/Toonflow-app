/**
 * studioApprovals — split-bundle regression guard (source level).
 *
 * `packages/nodeShared/src/studioApprovals.ts` is compiled into two independent bundles: the host
 * web chunk (mediaCostReminder -> setStudioApproval) and every node UMD (useNodeGeneration ->
 * takeStudioApproval). When the store was a module-level Map each bundle got its own Map and
 * "Approve & render" threw "AICS Studio approval was not minted for this quote".
 *
 * A single import cannot catch that: it would exercise one module instance. So this test loads two
 * separate copies of the real source file into one process (exactly the split shape) and asserts
 * that a set through one copy is taken through the other, single-use.
 *
 * Run: bun test scripts/checks/studioApprovals.test.ts
 */
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const source = resolve(import.meta.dir, "../../packages/nodeShared/src/studioApprovals.ts");

test("approval set in the host copy is visible to the node copy (split-bundle shape)", async () => {
  const text = readFileSync(source, "utf8");
  const directory = mkdtempSync(join(tmpdir(), "studioApprovals-"));
  try {
    const suffix = crypto.randomUUID();
    const hostPath = join(directory, `host-${suffix}.ts`);
    const nodePath = join(directory, `node-${suffix}.ts`);
    writeFileSync(hostPath, text);
    writeFileSync(nodePath, text);
    const host: typeof import("../../packages/nodeShared/src/studioApprovals.ts") = await import(hostPath);
    const node: typeof import("../../packages/nodeShared/src/studioApprovals.ts") = await import(nodePath);
    expect(host.setStudioApproval).not.toBe(node.setStudioApproval);

    const quoteId = `quote-${crypto.randomUUID()}`;
    const approvalId = `approval-${crypto.randomUUID()}`;
    host.setStudioApproval(quoteId, approvalId);
    expect(node.takeStudioApproval(quoteId)).toBe(approvalId);
    // single-use: the node consumes the entry, a retry must not reuse the approval
    expect(node.takeStudioApproval(quoteId)).toBeUndefined();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
