import type { AxiosInstance } from "axios";

/**
 * The browser's workspace token for the fork's `/api` (SaaS mode, TOONFLOW_AUTH=disabled).
 *
 * The fork holds no signing key (ADR-0002): it only forwards the Authorization header unchanged to
 * the control plane. The operator's browser gets the token from the control plane's workspace
 * session and keeps it under this localStorage key; no token means no header, and the fork answers
 * 401 rather than trusting anything local.
 */
export const workspaceTokenStorageKey = "aics_workspace_token";

/** Full `Authorization` header value (`Bearer <token>`), or "" when the browser holds no token. */
export function aicsAuthorizationHeader(): string {
  try {
    const raw = localStorage.getItem(workspaceTokenStorageKey)?.trim() ?? "";
    if (!raw) return "";
    return /^Bearer\s+/i.test(raw) ? raw : `Bearer ${raw}`;
  } catch {
    return "";
  }
}

/** Attach the workspace token to every same-origin `/api` request the given axios instance makes. */
export function installAicsWorkspaceAuth(client: AxiosInstance): void {
  client.interceptors.request.use((config) => {
    const url = config.url ?? "";
    if (!url.startsWith("/api")) return config;
    const authorization = aicsAuthorizationHeader();
    if (!authorization) return config;
    config.headers = config.headers ?? {};
    if (!config.headers.Authorization && !config.headers.authorization) config.headers.Authorization = authorization;
    return config;
  });
}
