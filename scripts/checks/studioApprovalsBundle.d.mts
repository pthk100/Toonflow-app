export interface StudioApprovalsBundleCheck {
  ok: boolean;
  hostChunks: string[];
  readers: string[];
  failures: string[];
}

export function checkStudioApprovalsBundle(root?: string): StudioApprovalsBundleCheck;
