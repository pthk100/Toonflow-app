import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import type { MediaGenerationRequest, MediaModel } from "@mymypanda/tools-scaffold/runtime";
import { AicsClient, type CanvasApproval, type CanvasQuote } from "../../../../../aics/api-client.ts";
import { resolveSaasMode } from "../../../../../aics/saas.ts";
import { currentSaasAuthorization, currentSaasWorkspaceId } from "../../../../../aics/request-context.ts";
import { resolveAicsProject } from "./aicsCanvas";
import { readReference } from "./generation";

type CanvasReference = { mime: string; dataBase64: string };
type CanvasBody = {
  version: 1;
  capability: string;
  model: string;
  prompt: string;
  durationS?: number | null;
  ratio?: string | null;
  size?: string;
  references?: CanvasReference[];
  lora?: string;
};

/**
 * The canvas -> control-plane proxy backend. The fork holds NO signing key (IDENTITY-ROLES §2.4):
 * every call forwards the workspace token it was given, unchanged, through AicsClient; the
 * control plane is the only authority on the token and the only render gateway. Tenant scope
 * comes from the verified token, never from a path or body value.
 */
function clientFor(authorization: string): AicsClient {
  const saas = resolveSaasMode(process.env);
  if (!saas.enabled || !saas.apiUrl) {
    throw Object.assign(new Error("AICS_API_URL is required for the canvas gateway"), { status: 503 });
  }
  return new AicsClient({ baseUrl: saas.apiUrl, authorization });
}

function promptFor(request: MediaGenerationRequest): string {
  const value = (request as MediaGenerationRequest & { text?: string }).text ?? request.prompt;
  const prompt = typeof value === "string" ? value.trim() : "";
  if (!prompt) throw new Error("AICS Studio: a prompt or text is required");
  return prompt;
}

async function referenceFor(directory: string, reference: NonNullable<MediaGenerationRequest["images"]>[number]): Promise<CanvasReference> {
  const value = await readReference(directory, reference, "image");
  return { mime: value.mimeType, dataBase64: value.data };
}

/**
 * Build the exact canonical body the studio hashes. The provider's generation
 * path must build the same reference order: images, then firstFrame, lastFrame.
 */
async function canvasRequest(directory: string, mediaType: "image" | "video" | "audio", request: MediaGenerationRequest): Promise<CanvasBody> {
  const prompt = promptFor(request);
  const others = (request.other ?? {}) as Record<string, unknown>;
  const lora = typeof others.lora === "string" && others.lora.length > 0 ? others.lora : undefined;
  if (mediaType === "video") {
    const references: CanvasReference[] = [];
    for (const image of request.images ?? []) references.push(await referenceFor(directory, image));
    if (request.firstFrame) references.push(await referenceFor(directory, request.firstFrame));
    if (request.lastFrame) references.push(await referenceFor(directory, request.lastFrame));
    const capability = canvasVideoCapability(request.modelId, request);
    if (capability !== "video.text_to_video" && !references.length) throw new Error("AICS Studio: connect at least one reference image");
    return {
      version: 1,
      capability,
      model: request.modelId,
      prompt,
      durationS: Math.max(1, Math.round(request.duration ?? 4)),
      ratio: request.ratio ?? "9:16",
      references,
      ...(lora ? { lora } : {}),
    };
  }
  if (mediaType === "image") {
    const references: CanvasReference[] = [];
    for (const image of request.images ?? []) references.push(await referenceFor(directory, image));
    // The resolution tier (1K/2K/4K) is part of the canonical request and of its approval hash.
    // Only a tier the studio knows is sent; a stale node value from another provider is dropped
    // here rather than refused by the studio.
    const size = typeof request.size === "string" && /^[124]K$/.test(request.size.trim()) ? request.size.trim() : undefined;
    return {
      version: 1,
      capability: references.length ? "image.edit" : "image.text_to_image",
      model: request.modelId,
      prompt,
      ratio: request.ratio ?? "9:16",
      ...(size ? { size } : {}),
      ...(references.length ? { references } : {}),
      ...(lora ? { lora } : {}),
    };
  }
  const music = request.modelId === "ace-step-1.5-xl";
  const sfx = request.modelId === "stable-audio-3-small-sfx";
  const capability = music ? "audio.text_to_music" : sfx ? "audio.text_to_sfx" : "tts.speak";
  const durationDefault = sfx ? 5 : 30;
  return {
    version: 1,
    capability,
    model: request.modelId,
    prompt,
    ...(music || sfx ? { durationS: Math.max(1, Math.round(Number(others.durationS ?? durationDefault))) } : {}),
    ...(lora ? { lora } : {}),
  };
}

export type NodeStudioPrice = {
  price: string;
  tips: string;
  totalAmount: number;
  credits: number;
  studio: { quotes: Array<{ quoteId: string; credits: number; confirmToken: string }> };
};

// The bytes are held server-side from quote to render: the provider only passes
// the quote id and approval id, so a client cannot swap the reference bytes
// between confirmation and rendering. The bound studio project rides along for
// the same reason: the studio appends that film's look style still to a
// video.reference_to_video request at BOTH ends, so the quote's hash covers it.
const pendingQuotes = new Map<string, { canvas: CanvasBody; expires: number; projectId?: string }>();

function prunePending(now = Date.now()) {
  for (const [id, entry] of pendingQuotes) if (entry.expires <= now) pendingQuotes.delete(id);
}

export async function quoteAicsCanvas(
  directory: string,
  mediaType: "image" | "video" | "audio",
  request: MediaGenerationRequest,
  authorization: string,
): Promise<NodeStudioPrice> {
  const canvas = await canvasRequest(directory, mediaType, request);
  // The canvas holds no look — the studio does. Naming the bound project lets the studio append
  // the film's style still to a reference_to_video request before the quote hash.
  const { projectId } = await resolveAicsProject(directory, authorization);
  const quote: CanvasQuote = await clientFor(authorization).canvasQuote(canvas, { projectId });
  const expires = new Date(quote.expiresAt).getTime();
  prunePending();
  if (pendingQuotes.size >= 500) pendingQuotes.delete(pendingQuotes.keys().next().value!);
  pendingQuotes.set(quote.quoteId, { canvas, expires: Number.isFinite(expires) ? expires : Date.now() + 15 * 60_000, projectId });
  // The studio's wire field is tokens (canvas_quotes.tokens); older builds said credits.
  const credits = quote.tokens ?? quote.credits ?? 0;
  return {
    price: `$${quote.usd.toFixed(2)}`,
    tips: `${credits} credits · ${quote.model} · ${quote.capability}`,
    totalAmount: quote.usd,
    credits,
    studio: { quotes: [{ quoteId: quote.quoteId, credits, confirmToken: quote.confirmToken }] },
  };
}

export async function approveAicsCanvas(
  input: { quoteId: string; credits: number; confirmToken: string },
  authorization: string,
): Promise<CanvasApproval> {
  return clientFor(authorization).confirmCanvas(input);
}

export async function renderAicsCanvas(
  input: { quoteId: string; approvalId: string; jobId: string },
  identity: { authorization: string; workspaceId: string },
): Promise<{ data: string; mimeType: string; assetKey: string }> {
  prunePending();
  const pending = pendingQuotes.get(input.quoteId);
  if (!pending) throw new Error("AICS Studio: quote expired on the server — click generate again for a fresh price");
  const rendered = await clientFor(identity.authorization).renderCanvas({
    jobId: input.jobId,
    quoteId: input.quoteId,
    approvalId: input.approvalId,
    request: pending.canvas,
    ...(pending.projectId ? { projectId: pending.projectId } : {}),
  });
  if (!rendered.assetKey || !/^ws\/[0-9a-f-]{36}\//.test(rendered.assetKey) || rendered.assetKey.includes("..")) {
    throw new Error("AICS Studio: render did not return a tenant-scoped asset key");
  }
  const root = resolve(process.env.AICS_ARTIFACT_ROOT || process.env.AICS_ARTIFACT_DIR || join(homedir(), "ai-content-studio", ".artifacts"));
  const objectRoot = resolve(root, "objects");
  const file = resolve(objectRoot, rendered.assetKey);
  if (file !== objectRoot && !file.startsWith(`${objectRoot}${sep}`)) {
    throw new Error("AICS Studio: rendered asset escaped the artifact root");
  }
  // The workspace token's ws — never a body or config value — decides whose artifact this is.
  if (!file.startsWith(resolve(objectRoot, `ws/${identity.workspaceId}/`))) {
    throw new Error("AICS Studio: rendered asset belongs to another workspace");
  }
  const bytes = await readFile(file);
  const ext = extname(file).toLowerCase();
  const mimeType = ext === ".mp4" ? "video/mp4" : ext === ".webm" ? "video/webm"
    : ext === ".mp3" ? "audio/mpeg" : ext === ".wav" ? "audio/wav"
    : ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : "image/png";
  return { data: bytes.toString("base64"), mimeType, assetKey: rendered.assetKey };
}

// ---------------------------------------------------------------------------------------------
// SaaS canvas media: the studio's canvas_models catalogue is the canvas's model list, and a
// render is quote (price surface) -> approval (cost dialog) -> render (this module's caller).
// ---------------------------------------------------------------------------------------------

export {
  isStudioMediaProvider,
  STUDIO_MEDIA_PROVIDER_ID,
  STUDIO_MEDIA_PROVIDER_LABEL,
  STUDIO_MODEL_HINTS,
  studioDurationMap,
  toStudioMediaModel,
} from "./studioModelCatalogue";
import { toStudioMediaModel } from "./studioModelCatalogue";
import { canvasVideoCapability } from "./studioModelCatalogue";


/** The canvas model list in SaaS mode: the studio's enabled canvas_models rows. */
export async function listStudioMediaModels(): Promise<MediaModel[]> {
  const authorization = currentSaasAuthorization();
  const saas = resolveSaasMode(process.env);
  if (!authorization || !saas.enabled || !saas.apiUrl) return [];
  try {
    const result = await new AicsClient({ baseUrl: saas.apiUrl, authorization }).canvasModels();
    return (result.models ?? []).map(toStudioMediaModel).filter((model): model is MediaModel => model !== null);
  } catch (error) {
    console.warn("[aics] canvas model catalogue unavailable:", error instanceof Error ? error.message : error);
    return [];
  }
}

/** Price a SaaS canvas request through the studio (the canvas price surface). */
export async function quoteStudioMedia(
  directory: string,
  mediaType: "image" | "video" | "audio",
  request: MediaGenerationRequest,
  signal?: AbortSignal,
): Promise<NodeStudioPrice> {
  signal?.throwIfAborted();
  const authorization = currentSaasAuthorization();
  if (!authorization) throw Object.assign(new Error("AI Content Studio: workspace token required"), { status: 401 });
  return quoteAicsCanvas(directory, mediaType, request, authorization);
}

/**
 * Render a SaaS canvas request that the cost dialog approved: the quote and approval ids travel in
 * request.other (aicsQuoteId / aicsApprovalId) and the studio consumes the approval exactly once.
 */
export async function renderStudioMedia(
  directory: string,
  mediaType: "image" | "video" | "audio",
  request: MediaGenerationRequest,
): Promise<MediaAsset[]> {
  const authorization = currentSaasAuthorization();
  const workspaceId = currentSaasWorkspaceId();
  if (!authorization || !workspaceId) throw Object.assign(new Error("AI Content Studio: workspace token required"), { status: 401 });
  const other = (request.other ?? {}) as Record<string, unknown>;
  const quoteId = typeof other.aicsQuoteId === "string" ? other.aicsQuoteId : "";
  const approvalId = typeof other.aicsApprovalId === "string" ? other.aicsApprovalId : "";
  if (!quoteId || !approvalId) {
    throw new Error("AI Content Studio: approve the quote in the canvas cost dialog before rendering");
  }
  const jobId = `canvas-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const rendered = await renderAicsCanvas({ quoteId, approvalId, jobId }, { authorization, workspaceId });
  return [{ type: "base64" as const, data: rendered.data, mimeType: rendered.mimeType, mediaType }];
}
