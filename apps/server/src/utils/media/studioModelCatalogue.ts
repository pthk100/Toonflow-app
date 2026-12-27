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
  /** Default duration (seconds) picked in the audio node's duration menu when the row has a ladder. */
  durationDefaultS?: number;
  /** Extra model-form fields (the node's `modelForm` renders `rules` into `data.other`), e.g. a LoRA select. */
  rules?: MediaModel["rules"];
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
    // First frame only (singleImage), first+last frames (startEndRequired) or an optional closing
    // frame (endFrameOptional, one image = first frame). startFrameOptional is omitted: a single
    // reference cannot be told apart from a first frame on the studio wire.
    mode: ["singleImage", "startEndRequired", "endFrameOptional"],
    imageRatios: ["9:16", "16:9", "1:1"],
    videoResolutions: ["720p"],
    videoRatios: ["9:16", "16:9", "1:1"],
  },
  // Omni reference-to-video: the Seedance 2.5 vendor route takes up to 30 reference images in
  // upload order (role reference_image); the canvas validator caps references at 8, so the
  // mode allows 1..8 image refs and the studio row is capability video.reference_to_video.
  "seedance-2.5-ref": {
    label: "Seedance 2.5 (BytePlus, multi-reference)",
    mode: [["imageReference:8"]],
    imageRatios: ["9:16", "16:9", "1:1"],
    videoResolutions: ["720p"],
    videoRatios: ["9:16", "16:9", "1:1"],
  },
  // Text-to-video: the vendor's text-only task (content = one text item, ordinary ratio allowed).
  "seedance-2.5-t2v": {
    label: "Seedance 2.5 (BytePlus, text-to-video)",
    mode: ["text"],
    imageRatios: ["9:16", "16:9", "1:1"],
    videoResolutions: ["720p"],
    videoRatios: ["9:16", "16:9", "1:1"],
  },
  "ltx-draft": { label: "LTX 2.5 Local (audio)", mode: ["singleImage"], imageRatios: ["9:16"], audio: true },
  "ltx-msr-draft": { label: "LTX 2.5 MSR Local (2 refs)", mode: [["imageReference:2"]], imageRatios: ["9:16"], audio: true },
  "ltx-xpldv-draft": { label: "LTX 2.5 XPLDV (exploded view)", mode: ["singleImage"], imageRatios: ["9:16"], audio: true },
  // The bridge's LoRA allowlist for ltx-lora-draft is { xpldv }: the node needs a `lora` field or the
  // request reaches the bridge without one and is refused 422 "ltx-lora-draft needs lora".
  "ltx-lora-draft": {
    label: "LTX 2.5 + LoRA",
    mode: ["singleImage"],
    imageRatios: ["9:16"],
    audio: true,
    rules: [{
      type: "select",
      field: "lora",
      title: "LoRA",
      value: "xpldv",
      options: [{ label: "XPLDV exploded view", value: "xpldv" }],
    }] as MediaModel["rules"],
  },
  // Stunt take (video.motion_transfer, migration 0111): the node needs a character still AND a
  // driving clip (mp4/webm/mov). The canvas render contract admits no video.motion_transfer
  // capability and has no clip input, so the canvas_models row is seeded enabled = false and
  // GET /v1/canvas/models never lists it; the hint carries the controls its studio row declares
  // (a still reference, 9:16, 480p, the row's 1..5 s ladder) for the day the contract gains one.
  "wan-animate-draft": {
    label: "Wan 2.2 Animate (stunt take)",
    mode: ["singleImage"],
    imageRatios: ["9:16"],
    videoResolutions: ["480p"],
    videoRatios: ["9:16"],
  },
  "chatterbox-turbo": { label: "Chatterbox Turbo (English TTS)" },
  "chatterbox-turbo-ref": { label: "Chatterbox Turbo (English TTS, reference)" },
  "ace-step-1.5-xl": { label: "ACE-Step 1.5 XL (music)", durationDefaultS: 30 },
  "stable-audio-3-small-sfx": { label: "Stable Audio 3 Small SFX", durationDefaultS: 5 },
};

/**
 * The studio capability a canvas video request quotes under, from the references it carries.
 *
 *  - A hint whose modes are reference arrays (`imageReference:N`) is the omni reference-to-video
 *    lane: it quotes `video.reference_to_video` even with a single image (seedance-2.5-ref,
 *    ltx-msr-draft — its studio row is priced as reference_to_video).
 *  - A first+last-frame pair on a frame-mode model stays `video.image_to_video`: the studio hands
 *    the two references to the vendor as `first_frame` + `last_frame` roles.
 *  - Everywhere else, two or more references is a plain multi-reference request.
 */
export function canvasVideoCapability(
  modelId: string,
  request: { images?: unknown[]; firstFrame?: unknown; lastFrame?: unknown },
): "video.image_to_video" | "video.reference_to_video" | "video.text_to_video" {
  const modes = STUDIO_MODEL_HINTS[modelId]?.mode ?? [];
  // A hint whose modes include `text` (nothing to attach) is the text-to-video lane.
  if (modes.includes("text")) return "video.text_to_video";
  const referenceLane = modes.some((mode) => Array.isArray(mode));
  const framePair = Boolean(request.firstFrame && request.lastFrame);
  const referenceCount = (request.images?.length ?? 0) + (request.firstFrame ? 1 : 0) + (request.lastFrame ? 1 : 0);
  return referenceLane || (!framePair && referenceCount > 1) ? "video.reference_to_video" : "video.image_to_video";
}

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

/**
 * The audio node's duration menu: the row's `allowed_durations` ladder becomes a `durationS` select
 * in the node's model form (modelForm renders `rules`), so music/SFX length is chosen per render
 * instead of the old fixed 30 s default. Only the duration-bearing audio capabilities take it;
 * a TTS row has no ladder and no field.
 */
export function studioAudioRules(row: CanvasModelRow, hint: StudioModelHint = STUDIO_MODEL_HINTS[row.model] ?? { label: row.model }): MediaModel["rules"] | undefined {
  if (row.capability !== "audio.text_to_music" && row.capability !== "audio.text_to_sfx") return undefined;
  const allowed = [...new Set((row.allowed_durations ?? []).map(Number).filter(value => Number.isFinite(value) && value >= 1))].sort((left, right) => left - right);
  if (allowed.length === 0) return undefined;
  const requested = hint.durationDefaultS;
  const value = requested !== undefined && allowed.includes(requested) ? requested : allowed[0];
  return [{
    type: "select",
    field: "durationS",
    title: "Duration",
    value,
    options: allowed.map(seconds => ({ label: `${seconds} s`, value: seconds })),
  }] as MediaModel["rules"];
}

export function toStudioMediaModel(row: CanvasModelRow): MediaModel | null {
  const type = row.capability.startsWith("image.") ? "image"
    : row.capability.startsWith("video.") ? "video"
    : row.capability.startsWith("audio.") || row.capability.startsWith("tts.") ? "audio" : null;
  if (!type) return null;
  const hint: StudioModelHint = STUDIO_MODEL_HINTS[row.model] ?? { label: row.model };
  const rowLabel = typeof row.label === "string" ? row.label.trim() : "";
  const rules = studioAudioRules(row, hint) ?? hint.rules;
  return {
    providerId: STUDIO_MEDIA_PROVIDER_ID,
    providerLabel: STUDIO_MEDIA_PROVIDER_LABEL,
    modelId: row.model,
    label: rowLabel || hint.label,
    type,
    supportsPrice: true,
    ...(rules ? { rules } : {}),
    ...(hint.mode ? { mode: hint.mode } : {}),
    ...(type === "image" ? { imageRatios: hint.imageRatios ?? ["1:1", "9:16", "16:9"], imageSizes: hint.imageSizes ?? ["1K"] } : {}),
    ...(type === "video" ? {
      imageRatios: hint.imageRatios ?? ["9:16"],
      durationResolutionMap: studioDurationMap(row, hint),
      ...(hint.audio !== undefined ? { audio: hint.audio } : {}),
    } : {}),
  };
}
