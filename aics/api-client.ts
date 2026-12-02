/**
 * Typed client for the AI Content Studio control plane. Every call carries the workspace token; the
 * server derives the workspace from that token, never from these arguments.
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
  token: string;
  fetchImpl?: typeof fetch;
}

export interface Project {
  id: string;
  workspace_id: string;
  title: string;
  aspect: string;
  target_seconds: number;
}

export class AicsClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly doFetch: typeof fetch;

  constructor(options: AicsClientOptions) {
    if (!options.baseUrl) throw new Error("AICS_API_URL is required in SaaS mode");
    if (!options.token) throw new Error("a workspace token is required");
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    this.token = options.token;
    this.doFetch = options.fetchImpl ?? fetch;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await this.doFetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.token}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    const payload = (await response.json().catch(() => null)) as (T & { error?: string; message?: string }) | null;
    if (!response.ok) {
      throw new ControlPlaneError(response.status, payload?.error ?? "request_failed", payload?.message ?? response.statusText);
    }
    return payload as T;
  }

  createProject(input: { title: string; aspect?: string; targetSeconds?: number }): Promise<Project> {
    return this.call<Project>("POST", "/v1/projects", input);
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
}
