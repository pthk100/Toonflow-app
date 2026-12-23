/**
 * Canvas documents are opaque to the platform: one JSON document per project at a key the server can
 * derive and authorise. This module is the only place that key shape is built.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class DocumentKeyError extends Error {
  readonly code = "invalid_document_key";
  constructor(message: string) {
    super(message);
    this.name = "DocumentKeyError";
  }
}

export function canvasDocumentKey(workspaceId: string, projectId: string): string {
  if (!UUID.test(workspaceId)) throw new DocumentKeyError(`workspaceId must be a lowercase uuid: ${workspaceId}`);
  if (!UUID.test(projectId)) throw new DocumentKeyError(`projectId must be a lowercase uuid: ${projectId}`);
  return `ws/${workspaceId}/projects/${projectId}/canvas.json`;
}

/**
 * The saved canvas carries a revision so the control plane can reject a stale client overwrite.
 * A document without a revision is not a document we accept.
 */
export interface CanvasDocument {
  revision: number;
  updatedAt: string;
  nodes: unknown[];
  edges: unknown[];
}

export function assertCanvasDocument(value: unknown): asserts value is CanvasDocument {
  const doc = value as Partial<CanvasDocument> | null;
  if (!doc || typeof doc !== "object") throw new DocumentKeyError("canvas document must be an object");
  if (!Number.isSafeInteger(doc.revision) || (doc.revision as number) < 0) {
    throw new DocumentKeyError("canvas document needs a non-negative integer revision");
  }
  if (!Array.isArray(doc.nodes) || !Array.isArray(doc.edges)) {
    throw new DocumentKeyError("canvas document needs nodes[] and edges[]");
  }
}
