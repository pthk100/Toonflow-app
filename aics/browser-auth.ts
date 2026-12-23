/**
 * Browser-side request auth for the fork's `/api` in SaaS mode (ADR-0002; OPERATOR-DECISIONS.v1 H1).
 *
 * The fork's SaaS middleware (aics/saas.ts createSaasAuth) requires `Authorization: Bearer <workspace
 * token>` on every `/api` request. Only axios had an interceptor, so a raw `fetch('/api/ai/models')`
 * reached the middleware bare and the canvas died at boot. This module is the one decision table:
 *
 *   - same-origin `/api` request, header absent, token present  -> add `Authorization: Bearer <token>`
 *   - cross-origin, non-`/api`, no token, header already present -> change nothing
 *
 * It is dependency-free (no vue, no axios, no DOM-only globals) so the web bundle and the gate check
 * import the same file; the browser side is a thin install call in apps/web/src/lib/aicsWorkspaceToken.ts.
 */
import { WORKSPACE_TOKEN_STORAGE_KEY } from "./handoff.ts";

export interface BrowserStorageLike {
  getItem(key: string): string | null;
}

/** `Bearer <token>` for the browser's stored workspace token, or "" when it holds none. */
export function authorizationFromStorage(
  storage: BrowserStorageLike | null | undefined,
  key: string = WORKSPACE_TOKEN_STORAGE_KEY,
): string {
  try {
    const raw = storage?.getItem(key)?.trim() ?? "";
    if (!raw) return "";
    return /^Bearer\s+/i.test(raw) ? raw : `Bearer ${raw}`;
  } catch {
    return "";
  }
}

/** True when `requestUrl` resolves to the page's own origin and names an `/api` route. */
export function isSameOriginApiRequest(requestUrl: string, pageOrigin: string): boolean {
  if (typeof requestUrl !== "string" || requestUrl.length === 0 || pageOrigin.length === 0) return false;
  let url: URL;
  try {
    url = new URL(requestUrl, pageOrigin);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.origin !== pageOrigin) return false;
  return url.pathname === "/api" || url.pathname.startsWith("/api/");
}

/**
 * The subset of `HeadersInit` a fetch call can carry: a `Headers`-like object (forEach), an entry
 * array, or a plain record. Kept structural so this file compiles under both the node-only aics
 * tsconfig and the DOM web tsconfig.
 */
export type HeadersLike =
  | { forEach(callback: (value: string, key: string) => void): void }
  | [string, string][]
  | Record<string, string | undefined>;

/** Flatten any HeadersInit shape into `[name, value]` entries. */
export function headerEntries(headers: HeadersLike | undefined | null): [string, string][] {
  if (!headers) return [];
  if (Array.isArray(headers)) return headers.map(([name, value]) => [String(name), String(value)]);
  if (typeof (headers as { forEach?: unknown }).forEach === "function") {
    const out: [string, string][] = [];
    (headers as { forEach(callback: (value: string, key: string) => void): void }).forEach((value, key) =>
      out.push([String(key), String(value)]),
    );
    return out;
  }
  return Object.entries(headers as Record<string, string | undefined>)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => [name, String(value)]);
}

/** True when the headers already name an Authorization entry (any case, any shape). */
export function headersHaveAuthorization(headers: HeadersLike | undefined | null): boolean {
  return headerEntries(headers).some(([name]) => name.toLowerCase() === "authorization");
}

/**
 * What `Authorization` header (if any) a request to `requestUrl` should carry. `null` means leave
 * the request alone: cross-origin, not `/api`, no token, or the caller already set the header.
 */
export function workspaceAuthorizationFor(
  requestUrl: string,
  options: { pageOrigin: string; authorization: string; headers?: HeadersLike | null },
): string | null {
  const authorization = options.authorization?.trim() ?? "";
  if (!authorization) return null;
  if (!isSameOriginApiRequest(requestUrl, options.pageOrigin)) return null;
  if (headersHaveAuthorization(options.headers)) return null;
  return authorization;
}

export type FetchLike = (input: any, init?: any) => Promise<any>;

export interface FetchAuthOptions {
  /** `Bearer <token>` or "" — read per request so a refreshed handoff token is picked up. */
  getAuthorization: () => string;
  /** The page's origin (location.origin in the browser). */
  pageOrigin: string;
  /** Where to install the wrapper; defaults to globalThis. */
  target?: { fetch: FetchLike };
  /** The fetch to wrap; defaults to `target.fetch`. */
  fetchImpl?: FetchLike;
}

function requestUrlOf(input: unknown): string {
  if (typeof input === "string") return input;
  if (input && typeof input === "object") {
    const candidate = input as { href?: unknown; url?: unknown };
    if (typeof candidate.href === "string") return candidate.href;
    if (typeof candidate.url === "string") return candidate.url;
  }
  return "";
}

function requestHeadersOf(input: unknown): HeadersLike | undefined {
  if (input && typeof input === "object" && "headers" in (input as Record<string, unknown>)) {
    return (input as { headers?: HeadersLike }).headers;
  }
  return undefined;
}

/**
 * Wrap fetch so every same-origin `/api` request carries the workspace bearer when the header is
 * absent. One install at boot covers every raw fetch site without editing each call; passing
 * through untouched otherwise keeps standalone mode identical. Returns an uninstall function.
 */
export function installWorkspaceFetchAuth(options: FetchAuthOptions): () => void {
  const host = options.target ?? (globalThis as unknown as { fetch: FetchLike });
  const baseFetch: FetchLike = options.fetchImpl ?? host.fetch;
  const pageOrigin = options.pageOrigin;
  const wrapped: FetchLike = (input, init) => {
    const url = requestUrlOf(input);
    const requestHeaders = requestHeadersOf(input);
    const initHeaders = init && typeof init === "object" ? (init as { headers?: HeadersLike }).headers : undefined;
    const effectiveHeaders = initHeaders !== undefined ? initHeaders : requestHeaders;
    const authorization = workspaceAuthorizationFor(url, {
      pageOrigin,
      authorization: options.getAuthorization(),
      headers: effectiveHeaders,
    });
    if (!authorization) return baseFetch.call(host, input, init);
    const headers: Record<string, string> = {};
    for (const [name, value] of headerEntries(effectiveHeaders)) headers[name] = value;
    headers.Authorization = authorization;
    return baseFetch.call(host, input, { ...(init && typeof init === "object" ? init : {}), headers });
  };
  host.fetch = wrapped;
  return () => {
    if (host.fetch === wrapped) host.fetch = baseFetch;
  };
}

/**
 * Where the canvas should land on boot. In SaaS mode the local welcome page ("快速开始 / 登录
 * MyMyPanda") has no meaning — the operator came from Studio with a workspace ticket, so `/` and
 * `/hello` belong to `/workspace`. Standalone keeps upstream's `/hello` -> `/home` behaviour.
 */
export function saasCanvasRoute(options: { saas: boolean; publicWeb: boolean; helloCompleted?: boolean }): string {
  if (options.saas) return "/workspace";
  if (options.publicWeb || options.helloCompleted) return "/home";
  return "/hello";
}
