import type { AxiosInstance, AxiosRequestConfig } from "axios";
import {
  WORKSPACE_TOKEN_STORAGE_KEY,
  bootCanvasHandoff,
  refreshWorkspaceToken,
  type CanvasHandoffOutcome,
  type KeyValueStorage,
} from "../../../../aics/handoff.ts";
import {
  authorizationFromStorage,
  installWorkspaceFetchAuth,
  isSameOriginApiRequest,
} from "../../../../aics/browser-auth.ts";

/**
 * The browser's workspace token for the fork's `/api` (SaaS mode, TOONFLOW_AUTH=disabled).
 *
 * The fork holds no signing key (ADR-0002): it only forwards the Authorization header unchanged to
 * the control plane. The operator's browser gets the token from the control plane's workspace
 * session and keeps it under this localStorage key; no token means no header, and the fork answers
 * 401 rather than trusting anything local.
 *
 * The token arrives by handoff (OPERATOR-DECISIONS.v1 H1): the studio opens the canvas with a
 * one-time ticket in the fragment, `bootCanvasSession` swaps it for the token at
 * POST /v1/auth/canvas-ticket/exchange, stores it and strips the ticket from the URL. When the
 * 15-minute token expires the response interceptor below refreshes it once from the host-scoped
 * `aics_sess` cookie (POST /v1/auth/workspace-token, credentials include) and retries the request
 * once.
 */
export const workspaceTokenStorageKey = WORKSPACE_TOKEN_STORAGE_KEY;

/** Full `Authorization` header value (`Bearer <token>`), or "" when the browser holds no token. */
export function aicsAuthorizationHeader(): string {
  return authorizationFromStorage(browserStorage("localStorage"));
}

let apiBaseUrlPromise: Promise<string | null> | undefined;

/**
 * Resolve the control-plane origin the canvas talks to cross-origin. The fork server publishes it
 * at `/aics/config.json` in SaaS mode (same-origin read, no secret); standalone mode answers 404
 * and the canvas has no control plane to call.
 */
export function aicsApiBaseUrl(): Promise<string | null> {
  if (!apiBaseUrlPromise) {
    apiBaseUrlPromise = (async () => {
      try {
        const response = await fetch("/aics/config.json", { cache: "no-store" });
        if (!response.ok) return null;
        const body = (await response.json().catch(() => null)) as { apiUrl?: unknown } | null;
        return typeof body?.apiUrl === "string" && body.apiUrl.length > 0 ? body.apiUrl.replace(/\/+$/, "") : null;
      } catch {
        return null;
      }
    })();
  }
  return apiBaseUrlPromise;
}

function browserStorage(name: "localStorage" | "sessionStorage"): KeyValueStorage | null {
  try {
    const store = (globalThis as unknown as Record<string, KeyValueStorage | undefined>)[name];
    return store ?? null;
  } catch {
    return null;
  }
}

/** Exchange the `#/workspace?ticket=…` handoff ticket at boot and strip it from the URL. */
export async function bootCanvasSession(hash: string = location.hash): Promise<CanvasHandoffOutcome> {
  const localStorage = browserStorage("localStorage");
  const sessionStorage = browserStorage("sessionStorage");
  if (!localStorage || !sessionStorage) return { exchanged: false, hash, error: "storage_unavailable" };
  return bootCanvasHandoff({
    hash,
    replaceHash: (next) => {
      history.replaceState(null, "", `${location.pathname}${location.search}${next}`);
    },
    apiUrlFor: aicsApiBaseUrl,
    localStorage,
    sessionStorage,
  });
}

/** One silent refresh, driven by the stored workspace id and the host-scoped session cookie. */
export async function refreshAicsWorkspaceToken(): Promise<string | null> {
  const localStorage = browserStorage("localStorage");
  const sessionStorage = browserStorage("sessionStorage");
  if (!localStorage || !sessionStorage) return null;
  const refreshed = await refreshWorkspaceToken({
    apiUrlFor: aicsApiBaseUrl,
    localStorage,
    sessionStorage,
  });
  return refreshed?.workspaceToken ?? null;
}

interface RetriableConfig extends AxiosRequestConfig {
  __aicsRefreshTried?: boolean;
}

/**
 * The request's full path with the instance baseURL applied ("/api/workspaces/files" + "/list" →
 * "/api/workspaces/files/list"), or null when the call does not target this origin's `/api`.
 * BaseURL-relative instances (useWorkspaceFiles) never see an absolute config.url, so checking
 * `config.url` alone silently drops their Authorization header and the SaaS middleware answers
 * 401 "missing authorization header" — the folder picker then shows that error instead of a list.
 */
function aicsApiPath(config: AxiosRequestConfig): string | null {
  const url = config.url ?? "";
  const base = (config.baseURL ?? "").replace(/\/+$/, "");
  const joined = base ? `${base}/${url.replace(/^\/+/, "")}` : url;
  return joined.startsWith("/api") ? joined : null;
}

/**
 * Wrap the global fetch once at boot so every same-origin `/api` request carries the workspace
 * bearer, including raw fetch sites that never see the axios interceptor (modelCatalog's
 * `/api/ai/models`, provider installs, etc.). Cross-origin requests, non-`/api` paths, a caller's
 * own Authorization header and standalone mode (no token) all pass through untouched.
 */
export function installAicsFetchAuth(): void {
  const pageOrigin = typeof location !== "undefined" ? location.origin : "";
  installWorkspaceFetchAuth({
    getAuthorization: aicsAuthorizationHeader,
    pageOrigin,
  });
  // The axios interceptor below refreshes an expired workspace token once, but the canvas document,
  // the shot list and the model catalogue bypass axios and call fetch directly. Repeat the same
  // one-shot refresh here: without it a 15-minute token expiry leaves the canvas unable to save
  // (PUT /api/ai/aics/canvas answers 401 "the control plane refused the workspace token").
  const baseFetch = globalThis.fetch;
  const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const response = await baseFetch(input, init);
    if (response.status !== 401) return response;
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!isSameOriginApiRequest(url, pageOrigin)) return response;
    if ((init as (RequestInit & { __aicsRefreshTried?: boolean }) | undefined)?.__aicsRefreshTried) return response;
    const workspaceToken = await refreshAicsWorkspaceToken();
    if (!workspaceToken) return response;
    const headers = new Headers(
      init?.headers ?? (typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined),
    );
    headers.set("Authorization", `Bearer ${workspaceToken}`);
    const retry: RequestInit & { __aicsRefreshTried?: boolean } = { ...init, headers, __aicsRefreshTried: true };
    return baseFetch(input, retry);
  };
  globalThis.fetch = wrapped as typeof fetch;
}

/**
 * True when the fork server runs in SaaS mode: it publishes `/aics/config.json` with the control
 * plane URL; standalone answers 404 and the canvas keeps its own welcome page.
 */
export async function aicsIsSaasCanvas(): Promise<boolean> {
  return (await aicsApiBaseUrl()) !== null;
}

/**
 * Attach the workspace token to every same-origin `/api` request the given axios instance makes,
 * and refresh it once (then retry once) when the fork answers 401.
 */
export function installAicsWorkspaceAuth(client: AxiosInstance): void {
  client.interceptors.request.use((config) => {
    if (aicsApiPath(config) === null) return config;
    const authorization = aicsAuthorizationHeader();
    if (!authorization) return config;
    config.headers = config.headers ?? {};
    if (!config.headers.Authorization && !config.headers.authorization) config.headers.Authorization = authorization;
    return config;
  });

  client.interceptors.response.use(undefined, async (error: unknown) => {
    const failure = error as { config?: RetriableConfig; response?: { status?: number } };
    const config = failure?.config;
    if (failure?.response?.status !== 401 || !config || config.__aicsRefreshTried) throw error;
    if (aicsApiPath(config) === null) throw error;
    // One attempt per request: the flag rides on the config into any retry, so a second 401
    // surfaces instead of starting another refresh.
    config.__aicsRefreshTried = true;
    const workspaceToken = await refreshAicsWorkspaceToken();
    if (!workspaceToken) throw error;
    config.headers = config.headers ?? {};
    (config.headers as Record<string, string>).Authorization = `Bearer ${workspaceToken}`;
    return client.request(config);
  });
}
