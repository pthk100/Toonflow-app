import { createHmac, timingSafeEqual } from "node:crypto";

export class WorkspaceTokenError extends Error {
  readonly code = "unauthenticated";
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceTokenError";
  }
}

export interface WorkspaceClaims {
  /** Workspace id — the only source of tenant scope. */
  ws: string;
  /** Subject (user id). */
  sub: string;
  role: "owner" | "editor" | "viewer";
  iat: number;
  exp: number;
}

/**
 * Verify the workspace JWT issued by the platform's services/api.
 *
 * The algorithm is pinned to HS256, the signature is compared in constant time, and both `exp` and `ws`
 * are required: a token without a workspace must never become a request without a tenant.
 */
export function verifyWorkspaceToken(
  token: string,
  secret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): WorkspaceClaims {
  if (!secret) throw new WorkspaceTokenError("AICS_WORKSPACE_TOKEN_SECRET is not configured");

  const parts = token.split(".");
  if (parts.length !== 3) throw new WorkspaceTokenError("malformed token");
  const [header, payload, signature] = parts;

  const expected = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  const given = Buffer.from(signature);
  const want = Buffer.from(expected);
  if (given.length !== want.length || !timingSafeEqual(given, want)) {
    throw new WorkspaceTokenError("bad signature");
  }

  let head: { alg?: string };
  try {
    head = JSON.parse(Buffer.from(header, "base64url").toString("utf8"));
  } catch {
    throw new WorkspaceTokenError("malformed header");
  }
  if (head.alg !== "HS256") throw new WorkspaceTokenError("unsupported algorithm");

  let claims: WorkspaceClaims;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    throw new WorkspaceTokenError("malformed payload");
  }

  if (typeof claims.exp !== "number" || claims.exp <= nowSeconds) throw new WorkspaceTokenError("token expired");
  if (typeof claims.ws !== "string" || claims.ws.length === 0) throw new WorkspaceTokenError("token has no workspace");
  if (typeof claims.sub !== "string" || claims.sub.length === 0) throw new WorkspaceTokenError("token has no subject");

  return claims;
}
