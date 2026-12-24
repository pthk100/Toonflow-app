/**
 * The verified workspace credential of the request being handled, in an AsyncLocalStorage context.
 *
 * `createSaasAuth` (aics/saas.ts) verifies every /api request against the control plane and then
 * runs the rest of the request inside this context. That is what lets the built-in "AI Content
 * Studio" model provider (aics/assistant.ts) borrow the caller's workspace bearer for the duration
 * of the request, instead of a vendor key stored in `data/settings.json` (aics/README.md boundary 3:
 * no provider access in the fork — model calls go through the platform gateway).
 *
 * Server-side only (node:async_hooks): never imported by the web bundle.
 */
import { AsyncLocalStorage } from "node:async_hooks";

export interface SaasRequestContext {
  /** The incoming `Authorization: Bearer <workspace token>` header, unchanged. */
  authorization: string;
  /** The control-plane base URL (AICS_API_URL, trailing slash stripped). */
  apiUrl: string;
  /** The verified workspace id from the control plane's `/v1/whoami` answer — the tenant scope. */
  workspaceId: string;
}

const storage = new AsyncLocalStorage<SaasRequestContext>();

/** Run `operation` with `context` visible to everything it awaits or calls. */
export function runWithSaasRequest<T>(context: SaasRequestContext, operation: () => T): T {
  return storage.run(context, operation);
}

/** The verified request context, or undefined outside a request (standalone mode, boot, cron). */
export function currentSaasRequest(): SaasRequestContext | undefined {
  return storage.getStore();
}

/** The verified request's Authorization header, or null when there is no request context. */
export function currentSaasAuthorization(): string | null {
  return storage.getStore()?.authorization ?? null;
}

/** The verified request's workspace id, or null when there is no request context. */
export function currentSaasWorkspaceId(): string | null {
  return storage.getStore()?.workspaceId ?? null;
}
