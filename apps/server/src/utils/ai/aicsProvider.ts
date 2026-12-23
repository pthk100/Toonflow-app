/**
 * SaaS mode's built-in model provider: the studio's "AI Content Studio".
 *
 * The fork holds no vendor key (aics/README.md boundary 3). Every text model comes from the
 * studio's routing table — `GET {AICS_API_URL}/v1/assistant/models` — and every chat request goes
 * to `POST {AICS_API_URL}/v1/assistant/chat/completions` with the workspace bearer of the request
 * being served (aics/request-context.ts, set by createSaasAuth). The studio proxies the provider
 * with its own key and meters the turn as `text.complete`.
 *
 * `settings.customProviders` is never consulted in SaaS mode: a vendor key written there cannot
 * become a route around the studio.
 */
import { resolveSaasMode } from "../../../../../aics/saas.ts";
import { currentSaasRequest } from "../../../../../aics/request-context.ts";
import {
  AICS_ASSISTANT_PROVIDER_ID,
  AssistantConfigError,
  assistantModelsUrl,
  buildAicsAssistantProvider,
  parseAssistantModels,
  type AicsAssistantModel,
  type AicsAssistantProvider,
} from "../../../../../aics/assistant.ts";

const MODELS_TTL_MS = 60_000;
const MODELS_TIMEOUT_MS = 5000;

let cache: { apiUrl: string; models: AicsAssistantModel[]; fetchedAt: number } | null = null;

export interface SaasAssistantContext {
  apiUrl: string;
  authorization: string;
}

/** True when TOONFLOW_AUTH=disabled + AICS_API_URL resolved (the fork is the studio's client). */
export function saasAssistantMode(): boolean {
  return resolveSaasMode(process.env).enabled;
}

/**
 * The SaaS-mode request context, or null in standalone mode / outside a request. The context is
 * per request (AsyncLocalStorage), so a background task with no request cannot borrow a token.
 */
export function saasAssistantContext(): SaasAssistantContext | null {
  const saas = resolveSaasMode(process.env);
  if (!saas.enabled || !saas.apiUrl) return null;
  const request = currentSaasRequest();
  if (!request?.authorization) return null;
  return { apiUrl: saas.apiUrl, authorization: request.authorization };
}

function assistantError(status: number, code: string, message: string) {
  return Object.assign(new Error(message), { status, code });
}

/**
 * The studio's assistant catalogue, cached for a minute (the catalogue is the studio's global
 * routing table — no tenant data in it). A refusal keeps the existing cache untouched and surfaces
 * as a typed status: 401 when the studio refuses the workspace token, 503 when it cannot be read.
 */
export async function loadAssistantModels(ctx: SaasAssistantContext, fetchImpl: typeof fetch = fetch): Promise<AicsAssistantModel[]> {
  if (cache && cache.apiUrl === ctx.apiUrl && Date.now() - cache.fetchedAt < MODELS_TTL_MS) return cache.models;
  let response: Response;
  try {
    response = await fetchImpl(assistantModelsUrl(ctx.apiUrl), {
      method: "GET",
      headers: { authorization: ctx.authorization, accept: "application/json" },
      signal: AbortSignal.timeout(MODELS_TIMEOUT_MS),
    });
  } catch (error) {
    throw assistantError(503, "assistant_unavailable", `the studio assistant catalogue could not be reached: ${(error as Error)?.message ?? "network error"}`);
  }
  if (response.status === 401 || response.status === 403) {
    throw assistantError(401, "unauthenticated", "the studio refused the workspace token");
  }
  if (!response.ok) {
    throw assistantError(503, "assistant_unavailable", `the studio assistant catalogue answered ${response.status}`);
  }
  const body = await response.json().catch(() => null);
  let models: AicsAssistantModel[];
  try {
    models = parseAssistantModels(body);
  } catch (error) {
    const detail = error instanceof AssistantConfigError ? error.message : "malformed catalogue";
    throw assistantError(502, "assistant_catalogue_invalid", `the studio assistant catalogue is unusable: ${detail}`);
  }
  cache = { apiUrl: ctx.apiUrl, models, fetchedAt: Date.now() };
  return models;
}

/** The built-in provider for this request, with the studio's catalogue. */
export async function saasAssistantProvider(ctx: SaasAssistantContext): Promise<AicsAssistantProvider> {
  const models = await loadAssistantModels(ctx);
  return buildAicsAssistantProvider({ apiUrl: ctx.apiUrl, authorization: ctx.authorization, models });
}

/** The provider without a network call (cached catalogue, or an empty list before the first load). */
export function saasAssistantProviderCached(): AicsAssistantProvider | null {
  const ctx = saasAssistantContext();
  if (!ctx) return null;
  try {
    const models = cache && cache.apiUrl === ctx.apiUrl ? cache.models : [];
    return buildAicsAssistantProvider({ apiUrl: ctx.apiUrl, authorization: ctx.authorization, models });
  } catch {
    return null;
  }
}

export { AICS_ASSISTANT_PROVIDER_ID };
