import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import type { MediaGenerationRequest, MediaModel } from "@mymypanda/tools-scaffold/runtime";
import { AicsClient, type CanvasApproval, type CanvasModelRow, type CanvasQuote } from "../../../../../aics/api-client.ts";
import { resolveSaasMode } from "../../../../../aics/saas.ts";
import { currentSaasAuthorization, currentSaasWorkspaceId } from "../../../../../aics/request-context.ts";
import { readReference } from "./generation";

type CanvasReference = { mime: string; dataBase64: string };
type CanvasBody = {
  version: 1;
  capability: string;
  model: string;
  prompt: string;
  durationS?: number | null;
  ratio?: string | null;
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
    if (!references.length) throw new Error("AICS Studio: connect at least one reference image");
    return {
      version: 1,
      capability: references.length > 1 ? "video.reference_to_video" : "video.image_to_video",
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
    return {
      version: 1,
      capability: references.length ? "image.edit" : "image.text_to_image",
      model: request.modelId,
      prompt,
      ratio: request.ratio ?? "9:16",
      ...(references.length ? { references } : {}),
      ...(lora ? { lora } : {}),
    };
  }
  const music = request.modelId === "ace-step-1.5-xl";
  return {
    version: 1,
    capability: music ? "audio.text_to_music" : "tts.speak",
    model: request.modelId,
    prompt,
    ...(music ? { durationS: Math.max(1, Math.round(Number(others.durationS ?? 30))) } : {}),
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
// between confirmation and rendering.
const pendingQuotes = new Map<string, { canvas: CanvasBody; expires: number }>();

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
  const quote: CanvasQuote = await clientFor(authorization).canvasQuote(canvas);
  const expires = new Date(quote.expiresAt).getTime();
  prunePending();
  if (pendingQuotes.size >= 500) pendingQuotes.delete(pendingQuotes.keys().next().value!);
  pendingQuotes.set(quote.quoteId, { canvas, expires: Number.isFinite(expires) ? expires : Date.now() + 15 * 60_000 });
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

export const STUDIO_MEDIA_PROVIDER_ID = "aics";
export const STUDIO_MEDIA_PROVIDER_LABEL = "AI Content Studio";

export function isStudioMediaProvider(providerId: unknown): boolean {
  return providerId === STUDIO_MEDIA_PROVIDER_ID;
}

type StudioModelHint = {
  label: string;
  mode?: (string | string[])[];
  imageRatios?: string[];
  imageSizes?: string[];
  audio?: boolean | "optional";
};

// Labels and node-facing capabilities for the models the local/studio lane knows; an unknown id
// still lists, with the fields its capability implies.
const STUDIO_MODEL_HINTS: Record<string, StudioModelHint> = {
  "flux2-klein-draft": { label: "FLUX.2 Klein 4B (local)", mode: ["text"], imageRatios: ["1:1", "9:16", "16:9"], imageSizes: ["1K"] },
  "qwen-image-2512-draft": { label: "Qwen-Image 2512 (local)", mode: ["text"], imageRatios: ["1:1", "9:16", "16:9"], imageSizes: ["1K"] },
  "flux2-klein-img2img": { label: "FLUX.2 Klein 4B (local, reference)", mode: ["singleImage"], imageRatios: ["1:1", "9:16", "16:9"], imageSizes: ["1K"] },
  "seedream-4-0-250828": { label: "Seedream 4.0 (BytePlus)", mode: ["text"], imageRatios: ["1:1", "9:16", "16:9"], imageSizes: ["1K"] },
  "seedance-2.5": { label: "Seedance 2.5", mode: ["singleImage"], imageRatios: ["9:16", "16:9", "1:1"] },
  "ltx-draft": { label: "LTX 2.5 Local (audio)", mode: ["singleImage"], imageRatios: ["9:16"], audio: true },
  "ltx-msr-draft": { label: "LTX 2.5 MSR Local (2 refs)", mode: [["imageReference:2"]], imageRatios: ["9:16"], audio: true },
  "ltx-xpldv-draft": { label: "LTX 2.5 XPLDV (exploded view)", mode: ["singleImage"], imageRatios: ["9:16"], audio: true },
  "ltx-lora-draft": { label: "LTX 2.5 + LoRA", mode: ["singleImage"], imageRatios: ["9:16"], audio: true },
  "chatterbox-turbo": { label: "Chatterbox Turbo (English TTS)" },
  "chatterbox-turbo-ref": { label: "Chatterbox Turbo (English TTS, reference)" },
  "ace-step-1.5-xl": { label: "ACE-Step 1.5 XL (music)" },
};

function studioDurationMap(row: CanvasModelRow): { duration: number[]; resolution: string[]; ratio: string[] }[] {
  const min = Math.max(1, Math.round(row.min_clip_seconds || 1));
  const max = Math.max(min, Math.min(15, Math.round(row.max_duration_s || min)));
  const allowed = (row.allowed_durations ?? []).map(Number).filter(value => Number.isFinite(value) && value >= 1);
  const durations = allowed.length ? allowed : Array.from({ length: max - min + 1 }, (_, index) => min + index);
  return [{ duration: [...new Set(durations)].sort((left, right) => left - right), resolution: ["480p"], ratio: ["9:16"] }];
}

function toStudioMediaModel(row: CanvasModelRow): MediaModel | null {
  const type = row.capability.startsWith("image.") ? "image"
    : row.capability.startsWith("video.") ? "video"
    : row.capability.startsWith("audio.") || row.capability.startsWith("tts.") ? "audio" : null;
  if (!type) return null;
  const hint: StudioModelHint = STUDIO_MODEL_HINTS[row.model] ?? { label: row.model };
  return {
    providerId: STUDIO_MEDIA_PROVIDER_ID,
    providerLabel: STUDIO_MEDIA_PROVIDER_LABEL,
    modelId: row.model,
    label: hint.label,
    type,
    supportsPrice: true,
    ...(hint.mode ? { mode: hint.mode } : {}),
    ...(type === "image" ? { imageRatios: hint.imageRatios ?? ["1:1", "9:16", "16:9"], imageSizes: hint.imageSizes ?? ["1K"] } : {}),
    ...(type === "video" ? {
      imageRatios: hint.imageRatios ?? ["9:16"],
      durationResolutionMap: studioDurationMap(row),
      ...(hint.audio !== undefined ? { audio: hint.audio } : {}),
    } : {}),
  };
}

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
