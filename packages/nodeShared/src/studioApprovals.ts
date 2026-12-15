// The cost dialog mints the studio approval; useNodeGeneration reads it back
// when it builds the provider request. A quote id is single-use, so consuming
// the entry here also prevents a retry from reusing an approval.
const approvals = new Map<string, string>();

export function setStudioApproval(quoteId: string, approvalId: string) {
  approvals.set(quoteId, approvalId);
}

export function takeStudioApproval(quoteId: string): string | undefined {
  const approval = approvals.get(quoteId);
  if (approval !== undefined) approvals.delete(quoteId);
  return approval;
}
