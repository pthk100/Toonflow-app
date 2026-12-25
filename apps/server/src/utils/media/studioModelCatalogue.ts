import type { MediaModel } from "@mymypanda/tools-scaffold/runtime";
import type { CanvasModelRow } from "../../../../../aics/api-client";

/**
 * The studio's canvas catalogue (`GET /v1/canvas/models`) → the canvas model list.
 *
 * Each enabled `canvas_models` row becomes one `MediaModel`. The row decides WHAT may be quoted
 * (model id, capability, price, floor, duration ladder); this module adds the labels and the
 * node-facing controls (mode, ratios, image sizes, video resolution/ratio map), because those are
 * not columns of `canvas_models`. A row's own `label` wins when it carries one — that is how a
 * catalogue entry gets its display name without a fork rebuild; the hint is the fallback and the
 * only source for the control lists.
 *
 * Kept free of server/data-dir imports so the mapping can be unit-tested without booting the app
 * (spec/studioModelCatalogue.test.ts).
 */

export const STUDIO_MEDIA_PROVIDER_ID = "aics";
export const STUDIO_MEDIA_PROVIDER_LABEL = "AI Content Studio";

export function isStudioMediaProvider(providerId: unknown): boolean {
  return providerId === STUDIO_MEDIA_PROVIDER_ID;
}

export type StudioModelHint = {
  label: string;
  mode?: (string | string[])[];
  imageRatios?: string[];
  imageSizes?: string[];
  /** Video resolution menu. Records the resolution the studio's adapter actually requests. */
  videoResolutions?: string[];
  /** Video ratio menu when the row's ladder alone cannot say it. */
  videoRatios?: string[];
  audio?: boolean | "optional";
};

/**
 * Labels and node-facing capabilities for the models the local/studio lane knows; an unknown id
 * still lists, with the fields its capability implies (label from the row, else the raw id).
 *
 * Two vendor facts keep the controls honest (BytePlus ModelArk):
 *  - Seedream 4.0 (`seedream-4-0-250828`): 1K/2K/4K size tiers × eight aspect ratios; 4.0 does
 *    image editing from references too, but no `image.edit` canvas_models row is priced for it, so
 *    the hint offers text-to-image only (a reference-carrying Seedream node would quote
 *    `capability_mismatch` rather than render).
 *  - Seedance 2.5 (`seedance-2.5`): first-frame image-to-video. The adapter requests 720p (the
 *    rate the 231000 µ$/s row holds), so the resolution menu is 720p only — the vendor's 480p /
 *    1080p / 4K tiers are not priced per resolution on the canvas. Durations come from the row
 *    (the canvas ceiling is 15 s; the vendor accepts 4–30 s).
 */
export const STUDIO_MODEL_HINTS: Record<string, StudioModelHint> = {
  "flux2-klein-draft": { label: "FLUX.2 Klein 4B (local)", mode: ["text"], imageRatios: ["1:1", "9:16", "16:9"], imageSizes: ["1K"] },
  "qwen-image-2512-draft": { label: "Qwen-Image 2512 (local)", mode: ["text"], imageRatios: ["1:1", "9:16", "16:9"], imageSizes: ["1K"] },
  "flux2-klein-img2img": { label: "FLUX.2 Klein 4B (local, reference)", mode: ["singleImage"], imageRatios: ["1:1", "9:16", "16:9"], imageSizes: ["1K"] },
  "seedream-4-0-250828": {
    label: "Seedream 4.0 (BytePlus)",
    mode: ["text"],
    imageRatios: ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9"],
    imageSizes: ["1K", "2K", "4K"],
  },
  "seedance-2.5": {
    label: "Seedance 2.5 (BytePlus)",
    mode: ["singleImage"],
    imageRatios: ["9:16", "16:9", "1:1"],
    videoResolutions: ["720p"],
    videoRatios: ["9:16", "16:9", "1:1"],
  },
  "ltx-draft": { label: "LTX 2.5 Local (audio)", mode: ["singleImage"], imageRatios: ["9:16"], audio: true },
  "ltx-msr-draft": { label: "LTX 2.5 MSR Local (2 refs)", mode: [["imageReference:2"]], imageRatios: ["9:16"], audio: true },
  "ltx-xpldv-draft": { label: "LTX 2.5 XPLDV (exploded view)", mode: ["singleImage"], imageRatios: ["9:16"], audio: true },
  "ltx-lora-draft": { label: "LTX 2.5 + LoRA", mode: ["singleImage"], imageRatios: ["9:16"], audio: true },
  "chatterbox-turbo": { label: "Chatterbox Turbo (English TTS)" },
  "chatterbox-turbo-ref": { label: "Chatterbox Turbo (English TTS, reference)" },
  "ace-step-1.5-xl": { label: "ACE-Step 1.5 XL (music)" },
};

/** The row's duration ladder (clipped to the canvas ceiling), or the floor..max range when none. */
export function studioDurations(row: CanvasModelRow): number[] {
  const min = Math.max(1, Math.round(row.min_clip_seconds || 1));
  const max = Math.max(min, Math.min(15, Math.round(row.max_duration_s || min)));
  const allowed = (row.allowed_durations ?? []).map(Number).filter(value => Number.isFinite(value) && value >= 1);
  const durations = allowed.length ? allowed : Array.from({ length: max - min + 1 }, (_, index) => min + index);
  return [...new Set(durations)].sort((left, right) => left - right);
}

/**
 * The node's duration × resolution × ratio table. Resolution and ratio are the hint's (for the
 * studio lane: the resolution the adapter requests and the ratios a quote accepts) — the DB row
 * carries no such columns. A model with no hint keeps the conservative 480p / 9:16 default.
 */
export function studioDurationMap(row: CanvasModelRow, hint: StudioModelHint = STUDIO_MODEL_HINTS[row.model] ?? { label: row.model }): { duration: number[]; resolution: string[]; ratio: string[] }[] {
  return [{ duration: studioDurations(row), resolution: hint.videoResolutions ?? ["480p"], ratio: hint.videoRatios ?? ["9:16"] }];
}

export function toStudioMediaModel(row: CanvasModelRow): MediaModel | null {
  const type = row.capability.startsWith("image.") ? "image"
    : row.capability.startsWith("video.") ? "video"
    : row.capability.startsWith("audio.") || row.capability.startsWith("tts.") ? "audio" : null;
  if (!type) return null;
  const hint: StudioModelHint = STUDIO_MODEL_HINTS[row.model] ?? { label: row.model };
  const rowLabel = typeof row.label === "string" ? row.label.trim() : "";
  return {
    providerId: STUDIO_MEDIA_PROVIDER_ID,
    providerLabel: STUDIO_MEDIA_PROVIDER_LABEL,
    modelId: row.model,
    label: rowLabel || hint.label,
    type,
    supportsPrice: true,
    ...(hint.mode ? { mode: hint.mode } : {}),
    ...(type === "image" ? { imageRatios: hint.imageRatios ?? ["1:1", "9:16", "16:9"], imageSizes: hint.imageSizes ?? ["1K"] } : {}),
    ...(type === "video" ? {
      imageRatios: hint.imageRatios ?? ["9:16"],
      durationResolutionMap: studioDurationMap(row, hint),
      ...(hint.audio !== undefined ? { audio: hint.audio } : {}),
    } : {}),
  };
}
