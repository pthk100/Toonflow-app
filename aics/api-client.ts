/**
 * Typed client for the AI Content Studio control plane. Every call carries the workspace token
 * forwarded from the incoming request; the server derives the workspace from that token, never
 * from these arguments. The client holds no signing key and mints nothing.
 */
export class ControlPlaneError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ControlPlaneError";
    this.status = status;
    this.code = code;
  }
}

export interface AicsClientOptions {
  baseUrl: string;
  /** Raw workspace token (a `Bearer ` prefix is added). */
  token?: string;
  /** The incoming Authorization header, forwarded verbatim (preferred in SaaS mode). */
  authorization?: string;
  fetchImpl?: typeof fetch;
}

export interface Project {
  id: string;
  workspace_id: string;
  title: string;
  aspect: string;
  target_seconds: number;
}

export interface CanvasQuote {
  quoteId: string;
  requestHash: string;
  capability: string;
  model: string;
  /** Studio wire field (canvas_quotes.tokens). */
  tokens?: number;
  credits?: number;
  usd: number;
  expiresAt: string;
  confirmToken: string;
}

export interface CanvasApproval {
  id: string;
  quoteId: string;
  requestHash: string;
  model: string;
  tokens?: number;
  credits?: number;
  expiresAt: string;
}

export interface CanvasRenderResult {
  status?: string;
  assetKey?: string;
  creditsBilled?: number;
}

/** One enabled row of the studio's canvas model catalogue (GET /v1/canvas/models). */
export interface CanvasModelRow {
  model: string;
  capability: string;
  provider_id: string;
  unit: string;
  cost_micros_per_unit: number;
  min_clip_seconds: number;
  allowed_durations: number[] | null;
  max_duration_s: number;
  /** The catalogue label the studio serves (null/absent → the fork's own hint labels the model). */
  label?: string | null;
}

export interface CanvasDocument {
  revision: number;
  updatedAt: string;
  nodes: unknown[];
  edges: unknown[];
  [key: string]: unknown;
}

export interface CanvasShotInput {
  id?: string;
  sceneId: string;
  ordinal: number;
  durationS?: number;
  prompt?: Record<string, unknown>;
  narration?: string;
}

/** A shot row as the control plane returns it (GET/POST .../canvas/shots). */
export interface CanvasShotRow {
  id: string;
  sceneId: string;
  ordinal: number;
  durationS: number;
  prompt?: Record<string, unknown>;
  narration?: string;
}

/** A per-capability row of GET /v1/workspaces/usage (the studio's ForensicsStore usageReport). */
export interface WorkspaceUsageTotals {
  capability: string;
  events: number;
  cost_micros: number;
  priced_tokens: number;
  settled_tokens: number;
  unsettled_tokens: number;
}

/** GET /v1/workspaces/usage — the workspace token wallet + usage report from the studio. */
export interface WorkspaceUsageReport {
  workspace_id: string;
  from: string;
  to: string;
  totals: WorkspaceUsageTotals[];
  total_priced_tokens: number;
  total_settled_tokens: number;
  total_unsettled_tokens: number;
  total_cost_micros: number;
  ledger_spend_tokens: number;
  token_balance: { balance_tokens: number; reserved_tokens: number };
  [key: string]: unknown;
}

/** A cast/place need of an episode (GET /v1/projects/:id/previs): the record it resolves to + sheet state. */
export interface PrevisNeed {
  kind: "character" | "location";
  label: string;
  name: string;
  recordId: string | null;
  state: "approved" | "draft" | "none";
  sheetRevision: string | null;
  sheetApprovedAt: string | null;
}

/** One reference a previs shot cites: the approved master view / plate of a record. */
export interface PrevisRef {
  recordId: string;
  kind: "character" | "location";
  label: string;
  name: string;
  role: string;
  objectKey: string;
  sha256: string;
  revision: string;
  approvedAt: string | null;
}

export interface PrevisShot {
  shotId: string;
  sceneId: string;
  sceneHeading: string;
  ordinal: number;
  duration: number;
  prompt: string;
  refs: PrevisRef[];
  state: string;
  locked: boolean;
}

/** GET /v1/projects/:id/previs?episode=N — the director's slate for one episode (0083). */
export interface PrevisView {
  projectId: string;
  episode: { index: number; id: string; duration: number; shots: number; sceneIds: string[]; cast: string[]; locations: string[] };
  aspect: string;
  targetSeconds: number;
  needs: PrevisNeed[];
  cast: Array<{ recordId: string; label: string; name: string }>;
  shots: PrevisShot[];
  totals: { shots: number; seconds: number; framed: number; approved: number };
  blockout?: {
    scenes: Array<{ sceneKey: string; shots: number; cameras: number; seconds: number; filmFormat?: string | null; mtimeMs?: number }>;
    imports: PrevisBlockoutImportRow[];
  };
}

/** One row of the desk's imported blockout documents (GET /previs → blockout.imports). */
export interface PrevisBlockoutImportRow {
  sceneId: string;
  sceneKey: string;
  docSha256: string;
  cameras?: number;
  shots: number;
  seconds: number;
  filmFormat?: string | null;
  importedBy?: string;
  importedAt?: string;
}

/** The answer to POST /v1/projects/:id/previs/blockout/import (the desk derives the per-shot rows). */
export interface PrevisBlockoutImportResult {
  sceneId: string;
  sceneKey: string;
  docSha256: string;
  docKey: string;
  shots: number;
  blockoutSeconds: number;
  slateSeconds: number;
  warning: string | null;
  assigned: Array<{ shotId: string; shotIndex: number; seconds: number }>;
}

/** The stored script.v1 document (GET /v1/projects/:id/script, 0071 project_scripts). */
export interface ScriptDocument {
  schemaVersion?: string;
  beats?: Array<{ id: string; sceneId?: string; kind?: string; text?: string; speakerTag?: string; cueModifier?: string; deleted?: boolean }>;
  shots?: Array<{ id?: string; beatIds?: string[]; textSpan?: { start?: number; end?: number } }>;
  scenes?: Array<{ id?: string; heading?: string }>;
  entities?: Array<{ tag?: string; name?: string; kind?: string }>;
  episodes?: Array<{ number?: number; title?: string; firstBeatId: string }>;
  [key: string]: unknown;
}

/** GET /v1/projects/:id/records — the script revision joined with the record rows. */
export interface ProjectRecords {
  script: { sha256: string; updatedAt: string } | null;
  characters: Array<{ id: string; name: string; tag: string; sheetRevision: string | null; sheetApprovedAt: string | null; scenes?: string[] }>;
  locations: Array<{ id: string; name: string; tag: string; sheetRevision: string | null; sheetApprovedAt: string | null; scenes?: string[] }>;
}

export class AicsClient {
  private readonly baseUrl: string;
  private readonly authorization: string;
  private readonly doFetch: typeof fetch;

  constructor(options: AicsClientOptions) {
    if (!options.baseUrl) throw new Error("AICS_API_URL is required in SaaS mode");
    const authorization = options.authorization ?? (options.token ? `Bearer ${options.token}` : "");
    if (!authorization) throw new Error("a workspace token is required");
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    this.authorization = authorization;
    this.doFetch = options.fetchImpl ?? fetch;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await this.doFetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        authorization: this.authorization,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    const payload = (await response.json().catch(() => null)) as (T & { error?: string; message?: string }) | null;
    if (!response.ok) {
      throw new ControlPlaneError(response.status, payload?.error ?? "request_failed", payload?.message ?? response.statusText);
    }
    return payload as T;
  }

  /** Who this workspace token is — answered by the only authority for it. */
  whoami(): Promise<{ workspace_id: string; ws: string; sub: string; role: string }> {
    return this.call("GET", "/v1/whoami");
  }

  /** The workspace's token wallet + usage report (the studio's ForensicsStore usageReport). */
  getWorkspaceUsage(): Promise<WorkspaceUsageReport> {
    return this.call("GET", "/v1/workspaces/usage");
  }

  createProject(input: { title: string; aspect?: string; targetSeconds?: number }): Promise<Project> {
    return this.call<Project>("POST", "/v1/projects", input);
  }

  /** The workspace's projects (the fork binds a local project directory to one of these). */
  listProjects(): Promise<{ workspace_id: string; projects: Array<Project> }> {
    return this.call("GET", "/v1/projects");
  }

  getProject(id: string): Promise<Project> {
    return this.call<Project>("GET", `/v1/projects/${id}`);
  }

  createEpisode(projectId: string, input: { number: number; title?: string }) {
    return this.call<{ id: string }>("POST", `/v1/projects/${projectId}/episodes`, input);
  }

  createScene(episodeId: string, input: { ordinal: number; location?: string }) {
    return this.call<{ id: string }>("POST", `/v1/episodes/${episodeId}/scenes`, input);
  }

  createShot(sceneId: string, input: { ordinal: number; durationS?: number; prompt?: Record<string, unknown> }) {
    return this.call<{ id: string }>("POST", `/v1/scenes/${sceneId}/shots`, input);
  }

  getShot(shotId: string) {
    return this.call<{ id: string; state: string }>("GET", `/v1/shots/${shotId}`);
  }

  renderShot(shotId: string, input: { jobId: string; quoteCredits: number }) {
    return this.call<{ status: string; assetKey: string | null; billedCredits: number }>(
      "POST",
      `/v1/shots/${shotId}/render`,
      input,
    );
  }

  /**
   * Price one canonical canvas request; returns the one-time confirm token. `projectId` names the
   * studio project this canvas is bound to: the studio owns the film's look, so it appends the
   * look's style still to a video.reference_to_video request before the hash — the quote covers it.
   */
  canvasQuote(request: unknown, options?: { projectId?: string }): Promise<CanvasQuote> {
    return this.call<CanvasQuote>("POST", "/v1/canvas/quote", {
      request,
      ...(options?.projectId ? { projectId: options.projectId } : {}),
    });
  }

  /** The studio's enabled canvas model catalogue (capability, unit, price). */
  canvasModels(): Promise<{ workspace_id: string; models: CanvasModelRow[] }> {
    return this.call("GET", "/v1/canvas/models");
  }

  /** Consume the quote's one-time confirm token; mints the single-use approval. */
  confirmCanvas(input: { quoteId: string; credits: number; confirmToken: string }): Promise<CanvasApproval> {
    // The studio names the quoted token figure `tokens`; the fork's older wording is credits.
    return this.call<CanvasApproval>("POST", "/v1/canvas/confirm", {
      quoteId: input.quoteId,
      tokens: input.credits,
      confirmToken: input.confirmToken,
    });
  }

  /**
   * Render an approved canvas request. The control plane is the only render gateway. `projectId`
   * is the same one the quote named, so the studio appends the film's style still at both ends and
   * the quote's hash still describes the bytes rendered.
   */
  renderCanvas(input: {
    jobId: string;
    quoteId: string;
    approvalId: string;
    request: unknown;
    projectId?: string;
  }): Promise<CanvasRenderResult> {
    return this.call<CanvasRenderResult>("POST", "/v1/canvas/render", input);
  }

  /** The opaque canvas document at ws/<ws>/projects/<id>/canvas.json (object storage). */
  getCanvas(projectId: string): Promise<{ key: string; revision: number; document: CanvasDocument | null }> {
    return this.call("GET", `/v1/projects/${projectId}/canvas`);
  }

  /** Replace the opaque canvas document; the revision must be current + 1 (409 otherwise). */
  putCanvas(projectId: string, document: CanvasDocument) {
    return this.call<{ key: string; revision: number; document: CanvasDocument }>("PUT", `/v1/projects/${projectId}/canvas`, document);
  }

  /**
   * The project's shot rows — the canvas's shot list. Rows win: the canvas reads its shot list
   * here, never out of the opaque canvas document.
   */
  getCanvasShots(projectId: string): Promise<{ key: string; revision: number; shots: CanvasShotRow[] }> {
    return this.call("GET", `/v1/projects/${projectId}/canvas/shots`);
  }

  /**
   * A canvas edit that changes the shot list goes through this call: the control plane writes the
   * Postgres shot rows and bumps the document revision — the canvas never writes shots itself.
   */
  syncCanvasShots(
    projectId: string,
    input: { expectedRevision: number; shots: CanvasShotInput[] },
  ): Promise<{ key: string; revision: number; shots: CanvasShotRow[] }> {
    return this.call("POST", `/v1/projects/${projectId}/canvas/shots`, input);
  }

  /**
   * The project's stored script.v1 document (0071 project_scripts). The trumanMap episode text is
   * cut from it with the slate's own shot→beat map — the same reading the studio's previs desk does.
   */
  getScript(projectId: string): Promise<ScriptDocument> {
    return this.call<ScriptDocument>("GET", `/v1/projects/${projectId}/script`);
  }

  /** The records read model: the stored script revision joined with the character/location/prop rows. */
  getRecords(projectId: string): Promise<ProjectRecords> {
    return this.call<ProjectRecords>("GET", `/v1/projects/${projectId}/records`);
  }

  /** The director's per-shot previs slate for one episode (0083): needs, shots with refs, blockout. */
  getPrevis(projectId: string, episode: number): Promise<PrevisView> {
    return this.call<PrevisView>("GET", `/v1/projects/${projectId}/previs?episode=${encodeURIComponent(String(episode))}`);
  }

  /**
   * Bind one episode scene to a workspace blockout document: the desk copies the scene doc, derives
   * the per-shot blockout numbers and writes them onto the scene's takes in order. Idempotent — a
   * re-import replaces the scene's previous import. Refuses 409 shot_count_mismatch when the doc's
   * program cut no longer has one shot per take.
   */
  importPrevisBlockout(
    projectId: string,
    input: { episode: number; sceneId: string; sceneKey: string },
  ): Promise<PrevisBlockoutImportResult> {
    return this.call<PrevisBlockoutImportResult>("POST", `/v1/projects/${projectId}/previs/blockout/import`, input);
  }

  /**
   * Raw bytes of a studio media route (a sheet view thumbnail) with the workspace token forwarded
   * unchanged. Read-only, tenant-scoped on the studio side like every other call in this client.
   */
  async getMedia(path: string): Promise<{ contentType: string; bytes: Uint8Array }> {
    const response = await this.doFetch(`${this.baseUrl}${path}`, {
      method: "GET",
      headers: { authorization: this.authorization, accept: "image/*" },
    });
    if (!response.ok) {
      throw new ControlPlaneError(response.status, "media_failed", `studio media ${path} answered ${response.status}`);
    }
    return {
      contentType: response.headers.get("content-type") || "application/octet-stream",
      bytes: new Uint8Array(await response.arrayBuffer()),
    };
  }
}
