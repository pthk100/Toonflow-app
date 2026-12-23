/**
 * The SaaS-mode built-in model provider: "AI Content Studio".
 *
 * In SaaS mode the fork holds no vendor key and talks to no vendor (aics/README.md boundary 3).
 * The one text provider it offers is the studio itself: `GET {AICS_API_URL}/v1/assistant/models`
 * lists the models the studio's routing table serves, and the chat request goes to
 * `POST {AICS_API_URL}/v1/assistant/chat/completions` — an OpenAI-compatible endpoint the studio
 * proxies with its own provider key and meters as `text.complete`.
 *
 * The credential is the workspace bearer of the request being served (aics/request-context.ts,
 * populated by createSaasAuth): `apiKey` here is that token, never a vendor key, and it lives only
 * in memory for the duration of the request.
 *
 * Dependency-free (no node:, no DOM) so the web bundle, the gate check and the node unit tests can
 * import this same file.
 */

export const AICS_ASSISTANT_PROVIDER_ID = "aics";
export const AICS_ASSISTANT_LABEL = "AI Content Studio";
/** Path prefix on the studio origin; the OpenAI client appends /chat/completions. */
export const AICS_ASSISTANT_PATH = "/v1/assistant";
/** Protocol the studio's assistant endpoint speaks. */
export const AICS_ASSISTANT_PROTOCOL = "openai-completions";

export class AssistantConfigError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "AssistantConfigError";
    this.code = code;
  }
}

export interface AicsAssistantModel {
  /** The model slug the studio routes on (OpenRouter's id). */
  id: string;
  label: string;
}

/** One model as the fork's provider schema stores it. `reasoningEfforts: false` = no thinking knob. */
export interface AicsAssistantProviderModel {
  id: string;
  label: string;
  reasoningEfforts: false;
}

/** The provider shape `getConfiguredProviders()` / `getConfiguredModel()` expect (providerSchema). */
export interface AicsAssistantProvider {
  id: string;
  label: string;
  apiUrl: string;
  apiKey: string;
  protocol: typeof AICS_ASSISTANT_PROTOCOL;
  models: AicsAssistantProviderModel[];
}

function trimmedBase(apiUrl: string): string {
  const value = typeof apiUrl === "string" ? apiUrl.trim().replace(/\/+$/, "") : "";
  if (value.length === 0) throw new AssistantConfigError("assistant_api_url_missing", "AICS_API_URL is required for the built-in assistant provider");
  return value;
}

/** The OpenAI client's baseURL: the studio origin plus the assistant path prefix. */
export function assistantBaseUrl(apiUrl: string): string {
  return `${trimmedBase(apiUrl)}${AICS_ASSISTANT_PATH}`;
}

/** Where the fork reads the studio's assistant catalogue (GET, workspace bearer). */
export function assistantModelsUrl(apiUrl: string): string {
  return `${trimmedBase(apiUrl)}${AICS_ASSISTANT_PATH}/models`;
}

/**
 * The bearer token from an Authorization header — the workspace token, reused as the OpenAI
 * client's apiKey. A header without the Bearer scheme or with an empty token is refused: the
 * provider must fail closed rather than send a request the studio will only answer 401 to.
 */
export function bearerOf(authorization: string): string {
  const header = typeof authorization === "string" ? authorization.trim() : "";
  const match = header.match(/^Bearer\s+(\S+)$/i);
  if (!match) throw new AssistantConfigError("unauthenticated", "the built-in assistant provider needs the request's workspace bearer token");
  return match[1]!;
}

/**
 * Read `GET /v1/assistant/models` → `{ models: [{ id, label }] }`.
 *
 * Refuses a body that is not that shape (`assistant_models_invalid`): an empty or malformed
 * catalogue must surface as an error, not as a silently empty model picker. An empty list IS a
 * valid answer — a cell whose routing table has no selectable text route serves none.
 */
export function parseAssistantModels(body: unknown): AicsAssistantModel[] {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new AssistantConfigError("assistant_models_invalid", "the studio's assistant catalogue is not an object");
  }
  const raw = (body as { models?: unknown }).models;
  if (!Array.isArray(raw)) {
    throw new AssistantConfigError("assistant_models_invalid", "the studio's assistant catalogue carries no models array");
  }
  const seen = new Set<string>();
  const models: AicsAssistantModel[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new AssistantConfigError("assistant_models_invalid", `models[${i}] is not an object`);
    }
    const idRaw = (entry as { id?: unknown }).id;
    const labelRaw = (entry as { label?: unknown }).label;
    const id = typeof idRaw === "string" ? idRaw.trim() : "";
    const label = typeof labelRaw === "string" ? labelRaw.trim() : "";
    if (id.length === 0 || id.length > 200) {
      throw new AssistantConfigError("assistant_models_invalid", `models[${i}].id must be a non-empty slug of at most 200 characters`);
    }
    if (label.length === 0 || label.length > 200) {
      throw new AssistantConfigError("assistant_models_invalid", `models[${i}].label must be a non-empty label of at most 200 characters`);
    }
    if (seen.has(id)) {
      throw new AssistantConfigError("assistant_models_invalid", `models[${i}] repeats the id ${JSON.stringify(id)}`);
    }
    seen.add(id);
    models.push({ id, label });
  }
  return models;
}

/**
 * The built-in provider config for one request: id `aics`, label "AI Content Studio", the studio
 * origin as apiUrl (the client appends /chat/completions), the request's workspace bearer as the
 * apiKey, and the studio's catalogue as the model list.
 */
export function buildAicsAssistantProvider(input: {
  apiUrl: string;
  authorization: string;
  models: AicsAssistantModel[];
}): AicsAssistantProvider {
  const apiKey = bearerOf(input.authorization);
  const models = Array.isArray(input.models) ? input.models : [];
  return {
    id: AICS_ASSISTANT_PROVIDER_ID,
    label: AICS_ASSISTANT_LABEL,
    apiUrl: assistantBaseUrl(input.apiUrl),
    apiKey,
    protocol: AICS_ASSISTANT_PROTOCOL,
    models: models.map((model) => ({ id: model.id, label: model.label, reasoningEfforts: false as const })),
  };
}
