// The cost dialog mints the studio approval; useNodeGeneration reads it back
// when it builds the provider request. A quote id is single-use, so consuming
// the entry here also prevents a retry from reusing an approval.
//
// The setter lives in the host web bundle (mediaCostReminder) and the reader in
// the node UMD (useNodeGeneration) — two bundles that each carry their own copy
// of this module. The map must therefore live on globalThis (same pattern as
// nodeAi's caches), or set and take would hit different Maps and every approve
// would fail with "approval was not minted for this quote".
const studioApprovalsKey = Symbol.for("mymypanda.studioApprovals");
const studioApprovalsHost = globalThis as typeof globalThis & { [studioApprovalsKey]?: Map<string, string> };
const approvals = studioApprovalsHost[studioApprovalsKey] ??= new Map<string, string>();

export function setStudioApproval(quoteId: string, approvalId: string) {
  approvals.set(quoteId, approvalId);
}

export function takeStudioApproval(quoteId: string): string | undefined {
  const approval = approvals.get(quoteId);
  if (approval !== undefined) approvals.delete(quoteId);
  return approval;
}
