/**
 * The canvas side of the handoff (OPERATOR-DECISIONS.v1 H1; ADR-0002).
 *
 * The studio opens the canvas with a one-time ticket in the URL fragment
 * (`#/workspace?ticket=…`). On boot the canvas swaps it at the control plane for the workspace
 * token, keeps the token in `localStorage['aics_workspace_token']` and the workspace id in
 * `sessionStorage`, and strips the ticket from the URL. The switch to the control plane is
 * authenticated by the host-scoped `aics_sess` cookie (cross-origin, credentials include), so in
 * production the cookie domain must cover the canvas host.
 *
 * On a `/api` 401 the web client refreshes once — POST /v1/auth/workspace-token with
 * `credentials: "include"` — and retries the request once. The workspace id used for the refresh
 * is the one the exchange returned; no token ever travels in a URL.
 *
 * Dependency-free (no vue, no axios, no DOM globals) so the fork server, the web bundle and the
 * node tests import this same file.
 */

import { ACCOUNT_LOCALE_STORAGE_KEY } from "./canvas-i18n.ts";

export const WORKSPACE_TOKEN_STORAGE_KEY = "aics_workspace_token";
export const WORKSPACE_ID_STORAGE_KEY = "aics_workspace_id";
export { ACCOUNT_LOCALE_STORAGE_KEY };
/** The canvas workspace route fragment — the original handoff destination. */
export const WORKSPACE_ROUTE_HASH = "#/workspace";
/**
 * The previs workspace route (`#/previs?directory=…&episode=16`) — the pre-production visualisation
 * surface that lives beside the 3D editor. It is a second handoff destination: the studio's
 * /previs-link mints the same one-time ticket and opens it here, so the page needs the workspace
 * token before its first read.
 */
export const PREVIS_ROUTE_HASH = "#/previs";
/** Every route fragment a handoff ticket may ride on. Nothing else is read or stripped. */
export const HANDOFF_ROUTE_HASHES = [WORKSPACE_ROUTE_HASH, PREVIS_ROUTE_HASH] as const;

/** The route fragment a hash opens (`#/workspace`, `#/previs`), or null when it is not a route hash. */
function handoffRouteOf(hash: string, index: number): string | null {
  const path = hash.slice(0, index);
  return (HANDOFF_ROUTE_HASHES as readonly string[]).includes(path) ? path : null;
}
export const TICKET_EXCHANGE_PATH = "/v1/auth/canvas-ticket/exchange";
export const WORKSPACE_TOKEN_REFRESH_PATH = "/v1/auth/workspace-token";

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface TicketExchangeResult {
  workspaceToken: string;
  expiresAt: string;
  workspaceId: string;
  /** The signed-in account's locale as the exchange answered it (B1 locale order step 3). */
  locale?: string;
}

export class CanvasHandoffError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "CanvasHandoffError";
    this.code = code;
  }
}

/**
 * The ticket a route hash carries, or null. Only the handoff routes (`#/workspace?…`,
 * `#/previs?…`) are read: a ticket on any other route (`#/home?…`, a foreign hash) is not a
 * handoff and must not be exchanged.
 */
export function readTicketFromHash(hash: string): string | null {
  const index = hash.indexOf("?");
  if (index < 0 || handoffRouteOf(hash, index) === null) return null;
  const params = new URLSearchParams(hash.slice(index + 1));
  const ticket = params.get("ticket");
  return ticket !== null && ticket.length > 0 ? ticket : null;
}

/** The same hash with `ticket` removed; other params survive, an empty query collapses. */
export function stripTicketFromHash(hash: string): string {
  const index = hash.indexOf("?");
  if (index < 0) return hash;
  const route = handoffRouteOf(hash, index);
  if (route === null) return hash;
  const params = new URLSearchParams(hash.slice(index + 1));
  params.delete("ticket");
  const rest = params.toString();
  return rest === "" ? route : `${route}?${rest}`;
}

function isExchangeResult(value: unknown): value is TicketExchangeResult {
  const body = value as Partial<TicketExchangeResult> | null;
  return (
    typeof body?.workspaceToken === "string" &&
    body.workspaceToken.length > 0 &&
    typeof body.workspaceId === "string" &&
    body.workspaceId.length > 0 &&
    typeof body.expiresAt === "string"
  );
}

/** POST the ticket to the control plane. The ticket is the credential; no cookie rides along. */
export async function exchangeCanvasTicket(
  ticket: string,
  apiUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<TicketExchangeResult> {
  const response = await fetchImpl(`${apiUrl.replace(/\/+$/, "")}${TICKET_EXCHANGE_PATH}`, {
    method: "POST",
    credentials: "omit",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ ticket }),
  });
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok) {
    const code = typeof body?.error === "string" ? body.error : `exchange_failed_${response.status}`;
    throw new CanvasHandoffError(code, typeof body?.message === "string" ? body.message : "the canvas ticket was refused");
  }
  if (!isExchangeResult(body)) {
    throw new CanvasHandoffError("exchange_malformed", "the control plane's exchange answer carried no workspace token");
  }
  return body;
}

export interface CanvasHandoffOptions {
  /** The current `location.hash` (e.g. `#/workspace?ticket=…`). */
  hash: string;
  /** Rewrite the URL fragment (history.replaceState in the browser). Called before the exchange. */
  replaceHash: (hash: string) => void;
  /** Resolve the control-plane base URL (null in standalone mode: no control plane to call). */
  apiUrlFor: () => Promise<string | null>;
  fetchImpl?: typeof fetch;
  localStorage: KeyValueStorage;
  sessionStorage: KeyValueStorage;
}

export interface CanvasHandoffOutcome {
  exchanged: boolean;
  workspaceId?: string;
  error?: string;
  /** The hash after the ticket was stripped. */
  hash: string;
}

/**
 * Boot-time handoff: read the ticket, strip it from the URL immediately (a single-use ticket must
 * not sit in history or be replayed on reload), exchange it and store the token + workspace id.
 * Never throws: a refused ticket is reported as `{ exchanged: false, error }` so the page can say
 * what happened instead of dying on boot.
 */
export async function bootCanvasHandoff(options: CanvasHandoffOptions): Promise<CanvasHandoffOutcome> {
  const ticket = readTicketFromHash(options.hash);
  if (!ticket) return { exchanged: false, hash: options.hash };
  const stripped = stripTicketFromHash(options.hash);
  options.replaceHash(stripped);
  const apiUrl = await options.apiUrlFor();
  if (!apiUrl) return { exchanged: false, error: "api_unavailable", hash: stripped };
  try {
    const result = await exchangeCanvasTicket(ticket, apiUrl, options.fetchImpl ?? fetch);
    options.localStorage.setItem(WORKSPACE_TOKEN_STORAGE_KEY, result.workspaceToken);
    options.sessionStorage.setItem(WORKSPACE_ID_STORAGE_KEY, result.workspaceId);
    if (typeof result.locale === "string" && result.locale.length > 0) {
      options.localStorage.setItem(ACCOUNT_LOCALE_STORAGE_KEY, result.locale);
    }
    return { exchanged: true, workspaceId: result.workspaceId, hash: stripped };
  } catch (error) {
    const code = error instanceof CanvasHandoffError ? error.code : "exchange_failed";
    return { exchanged: false, error: code, hash: stripped };
  }
}

export interface WorkspaceRefreshOptions {
  apiUrlFor: () => Promise<string | null>;
  fetchImpl?: typeof fetch;
  localStorage: KeyValueStorage;
  sessionStorage: KeyValueStorage;
}

export interface RefreshedWorkspaceToken {
  workspaceToken: string;
  workspaceId: string;
  expiresAt: string;
}

/**
 * Silent refresh: mint a fresh 900 s workspace token from the host-scoped session cookie. Returns
 * null when there is no workspace to refresh or the control plane refused; the stored token is
 * left untouched on refusal so the next real 401 still surfaces.
 */
export async function refreshWorkspaceToken(
  options: WorkspaceRefreshOptions,
): Promise<RefreshedWorkspaceToken | null> {
  const workspaceId = options.sessionStorage.getItem(WORKSPACE_ID_STORAGE_KEY);
  if (!workspaceId) return null;
  const apiUrl = await options.apiUrlFor();
  if (!apiUrl) return null;
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(`${apiUrl.replace(/\/+$/, "")}${WORKSPACE_TOKEN_REFRESH_PATH}`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ workspaceId }),
    });
  } catch {
    return null;
  }
  if (!response.ok) return null;
  const body = (await response.json().catch(() => null)) as
    | { token?: unknown; expiresAt?: unknown; locale?: unknown; workspace?: { id?: unknown } }
    | null;
  if (typeof body?.token !== "string" || body.token.length === 0) return null;
  options.localStorage.setItem(WORKSPACE_TOKEN_STORAGE_KEY, body.token);
  if (typeof body.locale === "string" && body.locale.length > 0) {
    options.localStorage.setItem(ACCOUNT_LOCALE_STORAGE_KEY, body.locale);
  }
  const refreshedWorkspaceId =
    typeof body.workspace?.id === "string" && body.workspace.id.length > 0 ? body.workspace.id : workspaceId;
  options.sessionStorage.setItem(WORKSPACE_ID_STORAGE_KEY, refreshedWorkspaceId);
  return {
    workspaceToken: body.token,
    workspaceId: refreshedWorkspaceId,
    expiresAt: typeof body.expiresAt === "string" ? body.expiresAt : "",
  };
}
