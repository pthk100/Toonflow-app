/**
 * SaaS mode for the ToonFlow fork — the fork's own auth is off and the control plane is the only
 * authority for the workspace token.
 *
 * The fork holds no signing key (IDENTITY-ROLES §2.4): `createSaasAuth` reads the incoming
 * `Authorization: Bearer <workspace token>`, refuses a missing or malformed header locally with 401
 * before any storage is touched, and asks the control plane's `GET /v1/whoami` with the token
 * forwarded UNCHANGED. An expired or forged token is refused 401 by the control plane's answer.
 * The workspace comes only from that answer — never from a body, query string or header.
 *
 * This module is deliberately dependency-free (no express import): the gate imports it directly
 * to exercise the middleware against a real control plane.
 */
import { bearerToken, forwardedAuthorization, peekWorkspaceClaims } from "./workspace-token.ts";
import { runWithSaasRequest } from "./request-context.ts";

export class SaasConfigError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "SaasConfigError";
    this.code = code;
  }
}

export interface SaasMode {
  /** True when TOONFLOW_AUTH=disabled: the fork authenticates nobody locally. */
  enabled: boolean;
  /** Control-plane base URL when enabled; null in standalone mode. */
  apiUrl: string | null;
}

/**
 * Resolve the mode at boot. Only the exact value `disabled` switches SaaS mode on; in SaaS mode a
 * usable http(s) AICS_API_URL is required — a fork with no authority to verify against fails closed
 * rather than booting open.
 */
export function resolveSaasMode(
  env: Record<string, string | undefined> = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {},
): SaasMode {
  const flag = (env.TOONFLOW_AUTH ?? "").trim().toLowerCase();
  if (flag !== "disabled") return { enabled: false, apiUrl: null };
  const raw = (env.AICS_API_URL ?? "").trim();
  if (raw.length === 0) {
    throw new SaasConfigError("aics_api_url_missing", "TOONFLOW_AUTH=disabled requires AICS_API_URL");
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new SaasConfigError("aics_api_url_invalid", `AICS_API_URL is not a URL: ${raw}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SaasConfigError("aics_api_url_invalid", `AICS_API_URL must be http(s): ${raw}`);
  }
  return { enabled: true, apiUrl: raw.replace(/\/+$/, "") };
}

/**
 * True when the fork runs in SaaS mode (`TOONFLOW_AUTH=disabled`), resolved per call from the
 * environment — never cached in a module global, so a mode switch never survives in memory.
 *
 * A broken SaaS configuration (flag on, no usable AICS_API_URL) answers `true`: the tenant scope
 * must fail closed to the per-workspace root instead of silently falling back to the shared
 * single-tenant `<data>/workspaces` root. `createApp` refuses to boot in that state anyway.
 */
export function isSaasEnabled(
  env: Record<string, string | undefined> = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {},
): boolean {
  try {
    return resolveSaasMode(env).enabled;
  } catch {
    return true;
  }
}

/**
 * The upstream surfaces that must not exist in SaaS mode: the fork's own login/session/admin
 * routes (multiTenant), and the channel account/wallet routes (their wallet is never read; credits
 * live in the control plane). Matched case-insensitively and ignoring a trailing slash so a path
 * variant cannot sneak back in.
 */
const SAAS_DISABLED_PREFIXES = [
  "/api/multitenant",
  "/api/channel/user",
  "/api/channel/wallet",
  "/api/channel/account",
] as const;

export function isSaasDisabledRoute(path: string): boolean {
  if (typeof path !== "string" || path.length === 0) return false;
  const withoutQuery = path.split("?")[0] ?? "";
  const normalized = withoutQuery.replace(/\/+$/, "").toLowerCase();
  return SAAS_DISABLED_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  );
}

export interface SaasIdentity {
  /** Workspace uuid — taken ONLY from the control plane's verified answer. */
  workspaceId: string;
  sub: string;
  role: "owner" | "editor" | "viewer";
  /** The incoming Authorization header, forwarded unchanged to the control plane. */
  authorization: string;
}

export interface SaasAuthOptions {
  apiUrl: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

interface SaasRequest {
  headers: Record<string, string | string[] | undefined>;
  aics?: SaasIdentity;
}

interface SaasResponse {
  status: (code: number) => { json: (body: unknown) => unknown };
}

const WORKSPACE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function refuse(res: SaasResponse, status: number, code: string, message: string): void {
  res.status(status).json({ code: status, error: code, message });
}

/**
 * Express middleware for SaaS mode. Every /api request must carry the workspace token.
 *
 *  - missing / non-Bearer / malformed token → 401, control plane not called, next() not called;
 *  - expired / forged / wrong-cell token → the control plane answers 401 → 401 here;
 *  - control plane unreachable → 503 (fail closed, never "allow");
 *  - valid token → req.aics carries the workspace from the control plane's answer and the
 *    Authorization header to forward unchanged.
 */
export function createSaasAuth(options: SaasAuthOptions) {
  const baseUrl = options.apiUrl.replace(/\/+$/, "");
  const doFetch = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 5000;

  return async function saasAuth(req: SaasRequest, res: SaasResponse, next: (error?: unknown) => void): Promise<void> {
    let token: string;
    let authorization: string;
    try {
      token = bearerToken(req.headers.authorization);
      authorization = forwardedAuthorization(req.headers.authorization);
    } catch (error) {
      refuse(res, 401, "unauthenticated", error instanceof Error ? error.message : "missing workspace token");
      return;
    }

    // Display-shape check only (no signature verification here): a token that is not a JWT with a
    // ws and sub never reaches the network. The control plane is the only signature authority.
    let local: { ws: string };
    try {
      local = peekWorkspaceClaims(token);
    } catch (error) {
      refuse(res, 401, "unauthenticated", error instanceof Error ? error.message : "malformed workspace token");
      return;
    }

    let response: Response;
    try {
      response = await doFetch(`${baseUrl}/v1/whoami`, {
        method: "GET",
        headers: { authorization, accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      refuse(res, 503, "auth_unavailable", "the control plane cannot verify the workspace token right now");
      return;
    }
    if (response.status === 401 || response.status === 403) {
      refuse(res, 401, "unauthenticated", "the control plane refused the workspace token");
      return;
    }
    if (!response.ok) {
      refuse(res, 503, "auth_unavailable", `the control plane answered ${response.status}`);
      return;
    }
    const body = (await response.json().catch(() => null)) as
      | { ws?: unknown; workspace_id?: unknown; sub?: unknown; role?: unknown }
      | null;
    const ws = body?.ws ?? body?.workspace_id;
    if (!body || typeof ws !== "string" || !WORKSPACE_ID.test(ws) || typeof body.sub !== "string" || body.sub.length === 0) {
      refuse(res, 503, "auth_unavailable", "the control plane's answer carried no workspace");
      return;
    }
    if (ws !== local.ws) {
      refuse(res, 401, "unauthenticated", "the workspace token disagrees with the control plane's answer");
      return;
    }
    const role = body.role === "owner" || body.role === "editor" || body.role === "viewer" ? body.role : "viewer";
    req.aics = { workspaceId: ws, sub: body.sub, role, authorization };
    // Carry the verified credential for the rest of THIS request (AsyncLocalStorage): the built-in
    // "AI Content Studio" model provider borrows it to reach the studio, so no vendor key is ever
    // written to settings.json (aics/README.md boundary 3).
    runWithSaasRequest({ authorization, apiUrl: baseUrl, workspaceId: ws }, () => next());
  };
}

export interface ForwardedRequest {
  aics?: SaasIdentity;
}

/**
 * Forward one control-plane call with the request's workspace token, unchanged. Used by the aics
 * routes: the fork never mints, re-signs or swaps the credential.
 */
export function forwardedAuthorizationFor(req: ForwardedRequest): string {
  if (!req.aics?.authorization) throw new SaasConfigError("unauthenticated", "no verified workspace token on this request");
  return req.aics.authorization;
}

/** The verified identity attached to a request by `createSaasAuth`; throws 401 when absent. */
export function saasIdentityOf(req: unknown): SaasIdentity {
  const identity = (req as { aics?: SaasIdentity } | null)?.aics;
  if (!identity || !identity.workspaceId || !identity.authorization) {
    const error = new SaasConfigError("unauthenticated", "this route requires a verified workspace token (SaaS mode)");
    (error as SaasConfigError & { status?: number }).status = 401;
    throw error;
  }
  return identity;
}
