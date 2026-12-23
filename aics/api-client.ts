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
  credits: number;
  usd: number;
  expiresAt: string;
  confirmToken: string;
}

export interface CanvasApproval {
  id: string;
  quoteId: string;
  requestHash: string;
  model: string;
  credits: number;
  expiresAt: string;
}

export interface CanvasRenderResult {
  status?: string;
  assetKey?: string;
  creditsBilled?: number;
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

  /** Price one canonical canvas request; returns the one-time confirm token. */
  canvasQuote(request: unknown): Promise<CanvasQuote> {
    return this.call<CanvasQuote>("POST", "/v1/canvas/quote", { request });
  }

  /** Consume the quote's one-time confirm token; mints the single-use approval. */
  confirmCanvas(input: { quoteId: string; credits: number; confirmToken: string }): Promise<CanvasApproval> {
    return this.call<CanvasApproval>("POST", "/v1/canvas/confirm", input);
  }

  /** Render an approved canvas request. The control plane is the only render gateway. */
  renderCanvas(input: {
    jobId: string;
    quoteId: string;
    approvalId: string;
    request: unknown;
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
}
