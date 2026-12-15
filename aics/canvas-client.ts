/**
 * The canvas document seam for the SaaS canvas panel (ADR-0001).
 *
 * One opaque document per project: the panel loads it through the fork's
 * `/api/ai/aics/canvas` proxy (which forwards the verified workspace token to the control plane's
 * `AicsClient.getCanvas`/`putCanvas`) and saves it with the same revision compare-and-set the
 * control plane enforces (the write must carry the current revision + 1; anything else is a 409
 * `stale_revision`). A 409 is recorded on the session (`conflict`) and surfaced to the UI as a
 * typed error, never retried blind.
 *
 * The shot list is a row graph, not document state: it is read from `/api/ai/aics/canvas/shots`
 * (the control plane's shot rows) and an edit that changes it goes through `syncShots` — the
 * control plane reconciles the rows and bumps the document revision in the same call. The client
 * therefore never sends a `shots` field inside the document and never reads shots out of it.
 *
 * This module is dependency-free so the fork server, the web bundle and the node unit tests can
 * all import the same revision logic.
 */

/** The fork server's canvas document route (mounted only in SaaS mode). */
export const CANVAS_API_PATH = "/api/ai/aics/canvas";
/** The fork server's canvas shot-list route (rows are the source of truth). */
export const CANVAS_SHOTS_PATH = "/api/ai/aics/canvas/shots";

export interface CanvasDocument {
  revision: number;
  updatedAt: string;
  nodes: unknown[];
  edges: unknown[];
  [key: string]: unknown;
}

/** The opaque document as the panel holds it — revision and updatedAt are assigned by the client. */
export type CanvasDocumentInput = {
  nodes: unknown[];
  edges: unknown[];
  [key: string]: unknown;
};

export interface CanvasShotInput {
  id?: string;
  sceneId: string;
  ordinal: number;
  durationS?: number;
  prompt?: Record<string, unknown>;
  narration?: string;
}

/** A shot row as the control plane returns it — the rows, not the canvas, are authoritative. */
export interface CanvasShotRow {
  id: string;
  sceneId: string;
  ordinal: number;
  durationS: number;
  prompt?: Record<string, unknown>;
  narration?: string;
}

export interface CanvasLoaded {
  projectId: string;
  key: string;
  revision: number;
  document: CanvasDocument | null;
}

export interface CanvasShotSync {
  projectId: string;
  key: string;
  revision: number;
  shots: CanvasShotRow[];
}

export interface CanvasConflict {
  kind: "save" | "shots";
  expectedRevision: number;
  message: string;
}

export class CanvasRevisionConflictError extends Error {
  readonly status = 409;
  readonly code = "stale_revision";
  readonly expectedRevision: number;
  constructor(expectedRevision: number, message: string) {
    super(message);
    this.name = "CanvasRevisionConflictError";
    this.expectedRevision = expectedRevision;
  }
}

/** The canvas route is not mounted (the fork is running standalone, not in SaaS mode). */
export class CanvasApiUnavailableError extends Error {
  readonly code = "canvas_api_unavailable";
  constructor(message = "the canvas API is not available on this server") {
    super(message);
    this.name = "CanvasApiUnavailableError";
  }
}

export class CanvasRequestError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "CanvasRequestError";
    this.status = status;
    this.code = code;
  }
}

export interface CanvasSessionOptions {
  /** Local project directory (the fork resolves it to the bound control-plane project). */
  directory?: string;
  /** Control-plane project id, when the caller already knows it. */
  projectId?: string;
  fetchImpl?: typeof fetch;
  /** Full `Authorization: Bearer <workspace token>` header value, read per request. */
  authorization?: () => string | undefined;
  signal?: AbortSignal;
}

function newRequest(options: CanvasSessionOptions, path: string): { url: string; headers: Record<string, string> } {
  const params = new URLSearchParams();
  if (options.projectId) params.set("projectId", options.projectId);
  else if (options.directory) params.set("directory", options.directory);
  else throw new Error("a projectId or a project directory is required for the canvas API");
  const headers: Record<string, string> = { "content-type": "application/json", "x-mymypanda-workspace": "1" };
  const authorization = options.authorization?.();
  if (authorization) headers.authorization = authorization;
  return { url: `${path}?${params.toString()}`, headers };
}

export class CanvasSessionClient {
  private readonly options: CanvasSessionOptions;
  /** The server revision the next write builds on; null until the document has been loaded. */
  revision: number | null = null;
  document: CanvasDocument | null = null;
  conflict: CanvasConflict | null = null;
  onConflict?: (conflict: CanvasConflict) => void;

  constructor(options: CanvasSessionOptions) {
    this.options = options;
  }

  private async call<T>(method: "GET" | "PUT" | "POST", path: string, body?: unknown): Promise<T> {
    const { url, headers } = newRequest(this.options, path);
    const response = await (this.options.fetchImpl ?? fetch)(url, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: this.options.signal,
    });
    const payload = (await response.json().catch(() => null)) as
      | { code?: unknown; data?: (T & { code?: unknown }) | null; message?: unknown }
      | null;
    // An unmounted route answers the framework's 404 (HTML / plain text), not our envelope:
    // that is standalone mode, not a canvas error.
    if (!payload || typeof payload !== "object" || typeof payload.code !== "number") {
      if (response.status === 404) throw new CanvasApiUnavailableError();
      throw new CanvasRequestError(response.status, "invalid_response", `the canvas API answered ${response.status}`);
    }
    const message = typeof payload.message === "string" ? payload.message : "";
    const envelopeCode = payload.data && typeof payload.data === "object" && typeof payload.data.code === "string" ? payload.data.code : "";
    if (!response.ok || payload.code !== 200) {
      if (response.status === 409 || payload.code === 409) {
        const expected = this.revision === null ? 0 : this.revision + 1;
        throw { status: 409, envelopeCode, message, expected };
      }
      throw new CanvasRequestError(response.status, envelopeCode || "request_failed", message || `the canvas API answered ${response.status}`);
    }
    return payload.data as T;
  }

  /** The conflict path: record the conflict, then throw the typed error the UI handles. */
  private conflictError(kind: "save" | "shots", expectedRevision: number, message: string): CanvasRevisionConflictError {
    const conflict: CanvasConflict = { kind, expectedRevision, message: message || "the canvas changed elsewhere" };
    this.conflict = conflict;
    try {
      this.onConflict?.(conflict);
    } catch {
      // a UI listener must not mask the conflict itself
    }
    return new CanvasRevisionConflictError(expectedRevision, conflict.message);
  }

  /** Load the project's opaque document; revision 0 + null when the project has none yet. */
  async load(): Promise<CanvasLoaded> {
    const data = await this.call<Omit<CanvasLoaded, "revision"> & { revision: number }>("GET", CANVAS_API_PATH);
    this.revision = data.revision;
    this.document = data.document;
    this.conflict = null;
    return data;
  }

  /**
   * Save the canvas document. The payload carries revision = current + 1 (the control plane's CAS);
   * a 409 records `conflict` and throws CanvasRevisionConflictError without touching the revision.
   * A top-level `shots` field is never sent: the shot list lives in rows, not in the document.
   */
  async save(document: CanvasDocumentInput): Promise<CanvasDocument> {
    if (this.revision === null) throw new Error("load the canvas document before saving it");
    const expectedRevision = this.revision + 1;
    const { shots: _shots, ...opaque } = document;
    const body = { ...opaque, revision: expectedRevision, updatedAt: new Date().toISOString() };
    try {
      const data = await this.call<{ key: string; revision: number; document: CanvasDocument }>("PUT", CANVAS_API_PATH, body);
      this.revision = data.revision;
      this.document = data.document;
      this.conflict = null;
      return data.document;
    } catch (error) {
      if (isConflictMarker(error)) throw this.conflictError("save", expectedRevision, (error as { message?: string }).message ?? "");
      throw error;
    }
  }

  /** The project's shot rows — the only source for the canvas shot list. */
  async getShots(): Promise<CanvasShotRow[]> {
    const data = await this.call<{ shots: CanvasShotRow[] }>("GET", CANVAS_SHOTS_PATH);
    return data.shots;
  }

  /**
   * A canvas edit that changes the shot list: the control plane reconciles the rows and bumps the
   * document revision in one call. The returned rows win, and the bumped revision is adopted so the
   * next document save builds on it rather than on a stale one.
   */
  async syncShots(shots: CanvasShotInput[]): Promise<CanvasShotRow[]> {
    if (this.revision === null) throw new Error("load the canvas document before editing the shot list");
    const expectedRevision = this.revision;
    try {
      const data = await this.call<CanvasShotSync>("POST", CANVAS_SHOTS_PATH, { expectedRevision, shots });
      this.revision = data.revision;
      this.conflict = null;
      return data.shots;
    } catch (error) {
      if (isConflictMarker(error)) throw this.conflictError("shots", expectedRevision, (error as { message?: string }).message ?? "");
      throw error;
    }
  }

  /** After a 409: re-read the server's document and make its revision the base for the next write. */
  async resolveConflict(): Promise<CanvasDocument | null> {
    const loaded = await this.load();
    return loaded.document;
  }
}

function isConflictMarker(error: unknown): boolean {
  return !!error && typeof error === "object" && (error as { status?: unknown }).status === 409;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(",")}}`;
}

function shotSignature(shots: ReadonlyArray<CanvasShotInput | CanvasShotRow>): string {
  return JSON.stringify(
    shots.map((shot) => [
      shot.id ?? "",
      shot.sceneId,
      shot.ordinal,
      shot.durationS ?? 5,
      stableStringify(shot.prompt ?? {}),
      shot.narration ?? "",
    ]),
  );
}

/** True when two shot lists describe the same rows (defaults applied, key order ignored). */
export function sameShotList(
  left: ReadonlyArray<CanvasShotInput | CanvasShotRow>,
  right: ReadonlyArray<CanvasShotInput | CanvasShotRow>,
): boolean {
  return shotSignature(left) === shotSignature(right);
}
