/**
 * AI Content Studio's workspace token, as the creation client sees it.
 *
 * The client holds NO signing key and verifies nothing locally. A workspace token is
 * minted by `services/api` — the only authority — and arrives on the incoming request;
 * this module reads it off that request and forwards it unchanged to the control
 * plane. The control plane rejects a missing, expired or forged token with 401.
 *
 * A local signature check would need the cell's signing key (or a key class of its
 * own) and would make the fork a second authority for the same credential
 * (IDENTITY-ROLES §2.4: ToonFlow holds no signing key).
 */

export class WorkspaceTokenError extends Error {
  readonly code = "unauthenticated";
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceTokenError";
  }
}

/** Payload shape of the platform's workspace JWT. Display/routing only — never an authorisation source. */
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
 * The bearer token carried by an incoming request, unchanged. A missing or malformed
 * header is refused here so the request never reaches the control plane anonymously.
 */
export function bearerToken(authorization: string | string[] | undefined): string {
  const header = Array.isArray(authorization) ? authorization[0] : authorization;
  if (typeof header !== "string" || header.length === 0) {
    throw new WorkspaceTokenError("missing authorization header");
  }
  const match = header.match(/^Bearer\s+(\S+)$/i);
  if (!match) throw new WorkspaceTokenError("authorization header must be: Bearer <workspace token>");
  return match[1]!;
}

/** The Authorization header this client sends to the control plane: the same token, forwarded. */
export function forwardedAuthorization(authorization: string | string[] | undefined): string {
  return `Bearer ${bearerToken(authorization)}`;
}

/**
 * Decode the workspace token for display/routing ONLY — which workspace and subject a
 * request names. The signature is deliberately NOT verified: this client holds no key,
 * and the control plane's answer (401) is the only authority on whether the token is
 * genuine. Never gate a local capability on these claims.
 */
export function peekWorkspaceClaims(token: string): WorkspaceClaims {
  const parts = token.split(".");
  if (parts.length !== 3) throw new WorkspaceTokenError("malformed token");
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(decodeBase64Url(parts[1]!));
  } catch (error) {
    if (error instanceof WorkspaceTokenError) throw error;
    throw new WorkspaceTokenError("malformed payload");
  }
  if (typeof payload.ws !== "string" || payload.ws.length === 0) {
    throw new WorkspaceTokenError("token has no workspace");
  }
  if (typeof payload.sub !== "string" || payload.sub.length === 0) {
    throw new WorkspaceTokenError("token has no subject");
  }
  return payload as unknown as WorkspaceClaims;
}

const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** base64url → UTF-8 text without depending on a node-only Buffer type. */
function decodeBase64Url(value: string): string {
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of value.replace(/=+$/, "")) {
    const digit = B64URL.indexOf(char);
    if (digit < 0) throw new WorkspaceTokenError("malformed payload");
    buffer = (buffer << 6) | digit;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return new TextDecoder().decode(Uint8Array.from(bytes));
}
