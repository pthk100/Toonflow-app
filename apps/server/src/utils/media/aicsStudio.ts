import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { homedir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import type { MediaGenerationRequest } from "@mymypanda/tools-scaffold/runtime";
import { readReference } from "./generation";

type AicsConfig = { apiUrl?: string; workspaceId: string; secret: string };
type CanvasReference = { mime: string; dataBase64: string };
type StudioQuote = {
  quoteId: string;
  requestHash: string;
  capability: string;
  model: string;
  credits: number;
  usd: number;
  expiresAt: string;
  confirmToken: string;
};
type StudioApproval = { id: string; quoteId: string; requestHash: string; model: string; credits: number; expiresAt: string };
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

function config(): AicsConfig {
  const path = process.env.AICS_CONFIG || join(homedir(), "toonflow", "aics.json");
  const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<AicsConfig>;
  if (typeof parsed.apiUrl !== "string" || typeof parsed.workspaceId !== "string" || typeof parsed.secret !== "string") {
    throw new Error("AICS Studio: aics.json must contain apiUrl, workspaceId and secret");
  }
  return { apiUrl: parsed.apiUrl.replace(/\/+$/, ""), workspaceId: parsed.workspaceId, secret: parsed.secret };
}

function makeToken(cfg: AicsConfig): string {
  const b64 = (value: string) => Buffer.from(value).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const header = b64(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64(JSON.stringify({ ws: cfg.workspaceId, sub: "toonflow-canvas", role: "owner", iat: now, exp: now + 300 }));
  const signature = createHmac("sha256", cfg.secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}

async function studioCall<T>(path: string, body: unknown, options: { auth?: boolean; timeoutMs?: number } = {}): Promise<T> {
  const cfg = config();
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (options.auth !== false) headers.authorization = `Bearer ${makeToken(cfg)}`;
  const response = await fetch(`${cfg.apiUrl}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
  });
  const text = await response.text();
  let result: { code?: number; data?: T; message?: string; [key: string]: unknown } = {};
  try { result = text ? JSON.parse(text) : {}; } catch {
    throw new Error(`AICS Studio HTTP ${response.status}: ${text.slice(0, 300)}`);
  }
  if (!response.ok || (typeof result.code === "number" && result.code !== 200)) {
    throw new Error(`AICS Studio: ${result.message || `HTTP ${response.status}`}`);
  }
  return (result.data ?? result) as T;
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

export async function quoteAicsCanvas(directory: string, mediaType: "image" | "video" | "audio", request: MediaGenerationRequest): Promise<NodeStudioPrice> {
  const canvas = await canvasRequest(directory, mediaType, request);
  const quote = await studioCall<StudioQuote>("/v1/canvas/quote", { request: canvas });
  const expires = new Date(quote.expiresAt).getTime();
  prunePending();
  if (pendingQuotes.size >= 500) pendingQuotes.delete(pendingQuotes.keys().next().value!);
  pendingQuotes.set(quote.quoteId, { canvas, expires: Number.isFinite(expires) ? expires : Date.now() + 15 * 60_000 });
  return {
    price: `$${quote.usd.toFixed(2)}`,
    tips: `${quote.credits} credits · ${quote.model} · ${quote.capability}`,
    totalAmount: quote.usd,
    credits: quote.credits,
    studio: { quotes: [{ quoteId: quote.quoteId, credits: quote.credits, confirmToken: quote.confirmToken }] },
  };
}

export async function approveAicsCanvas(input: { quoteId: string; credits: number; confirmToken: string }): Promise<StudioApproval> {
  return studioCall<StudioApproval>("/v1/canvas/confirm", input, { auth: false });
}

export async function renderAicsCanvas(input: { quoteId: string; approvalId: string; jobId: string }): Promise<{ data: string; mimeType: string; assetKey: string }> {
  prunePending();
  const pending = pendingQuotes.get(input.quoteId);
  if (!pending) throw new Error("AICS Studio: quote expired on the server — click generate again for a fresh price");
  const rendered = await studioCall<{ assetKey?: string; status?: string; creditsBilled?: number }>("/v1/canvas/render", {
    jobId: input.jobId,
    quoteId: input.quoteId,
    approvalId: input.approvalId,
    request: pending.canvas,
  }, { timeoutMs: 20 * 60_000 });
  if (!rendered.assetKey || !/^ws\/[0-9a-f-]{36}\//.test(rendered.assetKey) || rendered.assetKey.includes("..")) {
    throw new Error("AICS Studio: render did not return a tenant-scoped asset key");
  }
  const cfg = config();
  const root = resolve(process.env.AICS_ARTIFACT_ROOT || process.env.AICS_ARTIFACT_DIR || join(homedir(), "ai-content-studio", ".artifacts"));
  const objectRoot = resolve(root, "objects");
  const file = resolve(objectRoot, rendered.assetKey);
  if (file !== objectRoot && !file.startsWith(`${objectRoot}${sep}`)) {
    throw new Error("AICS Studio: rendered asset escaped the artifact root");
  }
  if (!file.startsWith(resolve(objectRoot, `ws/${cfg.workspaceId}/`))) {
    throw new Error("AICS Studio: rendered asset belongs to another workspace");
  }
  const bytes = await readFile(file);
  const ext = extname(file).toLowerCase();
  const mimeType = ext === ".mp4" ? "video/mp4" : ext === ".webm" ? "video/webm"
    : ext === ".mp3" ? "audio/mpeg" : ext === ".wav" ? "audio/wav"
    : ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : "image/png";
  return { data: bytes.toString("base64"), mimeType, assetKey: rendered.assetKey };
}
