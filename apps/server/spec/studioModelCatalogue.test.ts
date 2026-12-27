import { describe, expect, test } from "bun:test";
import type { CanvasModelRow } from "../../../aics/api-client";
import {
  STUDIO_MEDIA_PROVIDER_ID,
  STUDIO_MODEL_HINTS,
  canvasVideoCapability,
  studioDurationMap,
  toStudioMediaModel,
} from "../src/utils/media/studioModelCatalogue";

/**
 * The studio canvas catalogue (`GET /v1/canvas/models`) → the canvas model list
 * (`listStudioMediaModels`). Seedream 4.0 and Seedance 2.5 are registered in the studio's
 * `canvas_models` rows; this pins what the picker and node forms read for them: modality
 * grouping, label (row label wins, hint is the fallback), and the control metadata.
 *
 * Run: cd apps/server && bun test ./spec/studioModelCatalogue.test.ts
 */

// The rows migration 0100 seeds, as GET /v1/canvas/models serves them (label included).
const SEEDREAM: CanvasModelRow = {
  model: "seedream-4-0-250828",
  capability: "image.text_to_image",
  provider_id: "byteplus-image",
  unit: "image",
  cost_micros_per_unit: 30000,
  min_clip_seconds: 1,
  allowed_durations: null,
  max_duration_s: 15,
  label: "Seedream 4.0 (BytePlus)",
};

const SEEDANCE: CanvasModelRow = {
  model: "seedance-2.5",
  capability: "video.image_to_video",
  provider_id: "seedance",
  unit: "second",
  cost_micros_per_unit: 231000,
  min_clip_seconds: 4,
  allowed_durations: [4, 5, 6, 8, 10, 12, 15],
  max_duration_s: 15,
  label: "Seedance 2.5 (BytePlus)",
};

// Migration 0103: the omni reference-to-video lane of the same vendor model.
const SEEDANCE_REF: CanvasModelRow = {
  ...SEEDANCE,
  model: "seedance-2.5-ref",
  capability: "video.reference_to_video",
  label: "Seedance 2.5 (BytePlus, multi-reference)",
};

// Migration 0104: the text-to-video lane of the same vendor model.
const SEEDANCE_T2V: CanvasModelRow = {
  ...SEEDANCE,
  model: "seedance-2.5-t2v",
  capability: "video.text_to_video",
  label: "Seedance 2.5 (BytePlus, text-to-video)",
};

describe("canvas catalogue — Seedream 4.0 and Seedance 2.5", () => {
  test("Seedream 4.0 lists under image models with its studio lane label", () => {
    const model = toStudioMediaModel(SEEDREAM);
    expect(model).not.toBeNull();
    expect(model!.providerId).toBe(STUDIO_MEDIA_PROVIDER_ID);
    expect(model!.modelId).toBe("seedream-4-0-250828");
    expect(model!.label).toBe("Seedream 4.0 (BytePlus)");
    expect(model!.type).toBe("image");
    expect(model!.supportsPrice).toBe(true);
  });

  test("Seedream 4.0 exposes the vendor's size tiers and eight aspect ratios", () => {
    const model = toStudioMediaModel(SEEDREAM)!;
    expect(model.imageSizes).toEqual(["1K", "2K", "4K"]);
    expect(model.imageRatios).toEqual(["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9"]);
    // Reference editing is not priced on the canvas yet: no image.edit row exists for 4.0, so the
    // node offers text-to-image only rather than a mode whose quote always fails.
    expect(model.mode).toEqual(["text"]);
    // Image models never carry the video-only duration map.
    expect(model.durationResolutionMap).toBeUndefined();
  });

  test("Seedance 2.5 lists under video models with the 720p the studio adapter requests", () => {
    const model = toStudioMediaModel(SEEDANCE);
    expect(model).not.toBeNull();
    expect(model!.modelId).toBe("seedance-2.5");
    expect(model!.label).toBe("Seedance 2.5 (BytePlus)");
    expect(model!.type).toBe("video");
    expect(model!.supportsPrice).toBe(true);
    // singleImage = one first frame; startEndRequired = a first+last pair; endFrameOptional = the
    // optional closing frame (one image is sent as the first frame). No text-to-video mode: the
    // studio's row is video.image_to_video and every video capability needs a reference.
    expect(model!.mode).toEqual(["singleImage", "startEndRequired", "endFrameOptional"]);
    // 720p, not 480p: the SeedanceAdapter requests 720p and the row's 231000 µ$/s holds that rate.
    expect(model!.durationResolutionMap).toEqual([
      { duration: [4, 5, 6, 8, 10, 12, 15], resolution: ["720p"], ratio: ["9:16", "16:9", "1:1"] },
    ]);
  });

  test("Seedance 2.5 multi-reference lists as its own model with an 8-image reference lane", () => {
    const model = toStudioMediaModel(SEEDANCE_REF);
    expect(model).not.toBeNull();
    expect(model!.modelId).toBe("seedance-2.5-ref");
    expect(model!.label).toBe("Seedance 2.5 (BytePlus, multi-reference)");
    expect(model!.type).toBe("video");
    expect(model!.supportsPrice).toBe(true);
    // One nested mode: the video node matches 1..8 images against it and refuses video/audio refs.
    expect(model!.mode).toEqual([["imageReference:8"]]);
    expect(model!.durationResolutionMap).toEqual([
      { duration: [4, 5, 6, 8, 10, 12, 15], resolution: ["720p"], ratio: ["9:16", "16:9", "1:1"] },
    ]);
  });

  test("canvasVideoCapability: the reference lane quotes reference_to_video, a frame pair stays image_to_video", () => {
    const img = { path: "a.png", mimeType: "image/png" };
    // seedance-2.5-ref: any image count (1..8) is the omni reference lane.
    expect(canvasVideoCapability("seedance-2.5-ref", { images: [img] })).toBe("video.reference_to_video");
    expect(canvasVideoCapability("seedance-2.5-ref", { images: [img, img, img] })).toBe("video.reference_to_video");
    // seedance-2.5: one first frame, or a first+last frame pair, is image_to_video.
    expect(canvasVideoCapability("seedance-2.5", { images: [img] })).toBe("video.image_to_video");
    expect(canvasVideoCapability("seedance-2.5", { firstFrame: img })).toBe("video.image_to_video");
    expect(canvasVideoCapability("seedance-2.5", { firstFrame: img, lastFrame: img })).toBe("video.image_to_video");
    // ...and two bare images with no frame role are the plain multi-reference lane.
    expect(canvasVideoCapability("seedance-2.5", { images: [img, img] })).toBe("video.reference_to_video");
    // ltx-msr-draft is a reference lane too, so its single-image quote names the reference capability.
    expect(canvasVideoCapability("ltx-msr-draft", { images: [img] })).toBe("video.reference_to_video");
    expect(canvasVideoCapability("ltx-draft", { images: [img] })).toBe("video.image_to_video");
  });

  test("Seedance 2.5 text-to-video is a text-lane model (no reference needed)", () => {
    const model = toStudioMediaModel(SEEDANCE_T2V);
    expect(model).not.toBeNull();
    expect(model!.type).toBe("video");
    expect(model!.mode).toEqual(["text"]);
    expect(canvasVideoCapability("seedance-2.5-t2v", {})).toBe("video.text_to_video");
    expect(canvasVideoCapability("seedance-2.5-t2v", { images: [] })).toBe("video.text_to_video");
    expect(model!.durationResolutionMap).toEqual([
      { duration: [4, 5, 6, 8, 10, 12, 15], resolution: ["720p"], ratio: ["9:16", "16:9", "1:1"] },
    ]);
  });

  test("ltx-lora-draft exposes the bridge's lora allowlist as a select rule", () => {
    const row: CanvasModelRow = {
      model: "ltx-lora-draft", capability: "video.image_to_video", provider_id: "comfyui", unit: "second",
      cost_micros_per_unit: 1800, min_clip_seconds: 1, allowed_durations: null, max_duration_s: 15, label: "LTX 2.5 + LoRA",
    };
    const model = toStudioMediaModel(row)!;
    const rule = (model.rules ?? []).find((item) => item.field === "lora") as { type: string; value?: string; options?: unknown[] } | undefined;
    expect(rule).toBeTruthy();
    expect(rule!.type).toBe("select");
    expect(rule!.value).toBe("xpldv");
    expect(rule!.options).toEqual([{ label: "XPLDV exploded view", value: "xpldv" }]);
  });

  test("Seedance 2.5 durations come from the row's ladder and floor, not from a constant", () => {
    const longer: CanvasModelRow = { ...SEEDANCE, allowed_durations: [4, 5, 8, 10, 20], max_duration_s: 30 };
    expect(studioDurationMap(longer)[0].duration).toEqual([4, 5, 8, 10, 20]);
    const noLadder: CanvasModelRow = { ...SEEDANCE, allowed_durations: null, min_clip_seconds: 4, max_duration_s: 6 };
    expect(studioDurationMap(noLadder)[0].duration).toEqual([4, 5, 6]);
    // A seedance-2.5 row without a hint (unknown id) still lists with the conservative defaults.
    expect(studioDurationMap({ ...SEEDANCE, model: "some-new-video" })).toEqual([
      { duration: [4, 5, 6, 8, 10, 12, 15], resolution: ["480p"], ratio: ["9:16"] },
    ]);
  });

  test("wan-animate-draft is a stunt-take row: one still, 9:16, 480p, the row's 1..5 s ladder", () => {
    const row: CanvasModelRow = {
      model: "wan-animate-draft", capability: "video.motion_transfer", provider_id: "comfyui", unit: "second",
      cost_micros_per_unit: 6000, min_clip_seconds: 1, allowed_durations: [1, 2, 3, 4, 5], max_duration_s: 5,
      label: "Wan 2.2 Animate (stunt take)",
    };
    const model = toStudioMediaModel(row)!;
    expect(model.modelId).toBe("wan-animate-draft");
    expect(model.type).toBe("video");
    expect(model.mode).toEqual(["singleImage"]);
    expect(model.durationResolutionMap).toEqual([
      { duration: [1, 2, 3, 4, 5], resolution: ["480p"], ratio: ["9:16"] },
    ]);
  });

  test("the served row label wins and the hint is the fallback", () => {
    // A catalogue label edited in the DB reaches the picker with no fork rebuild.
    expect(toStudioMediaModel({ ...SEEDANCE, label: "Seedance 2.5 · canvas" })!.label).toBe("Seedance 2.5 · canvas");
    // Null / blank / absent label falls back to the hint...
    expect(toStudioMediaModel({ ...SEEDANCE, label: null })!.label).toBe("Seedance 2.5 (BytePlus)");
    expect(toStudioMediaModel({ ...SEEDANCE, label: "   " })!.label).toBe("Seedance 2.5 (BytePlus)");
    const { label: _omitted, ...unlabelled } = SEEDREAM;
    expect(toStudioMediaModel(unlabelled)!.label).toBe("Seedream 4.0 (BytePlus)");
    // ...and an id the fork has never heard of lists as its raw id with the fields its capability implies.
    const unknown = toStudioMediaModel({ ...SEEDREAM, model: "seedream-9-9-999999", label: null })!;
    expect(unknown.label).toBe("seedream-9-9-999999");
    expect(unknown.imageSizes).toEqual(["1K"]);
    expect(unknown.imageRatios).toEqual(["1:1", "9:16", "16:9"]);
  });

  test("only image/video/audio capabilities become canvas models", () => {
    expect(toStudioMediaModel({ ...SEEDREAM, capability: "weird.thing" })).toBeNull();
    expect(toStudioMediaModel({ ...SEEDREAM, capability: "tts.speak", model: "chatterbox-turbo" })!.type).toBe("audio");
    expect(toStudioMediaModel({ ...SEEDREAM, capability: "audio.text_to_music", model: "ace-step-1.5-xl" })!.type).toBe("audio");
  });

  test("every hint declares a non-empty label and both BytePlus models stay registered", () => {
    for (const [id, hint] of Object.entries(STUDIO_MODEL_HINTS)) {
      expect(hint.label.trim().length, `${id} has no label`).toBeGreaterThan(0);
    }
    expect(Object.keys(STUDIO_MODEL_HINTS)).toContain("seedream-4-0-250828");
    expect(Object.keys(STUDIO_MODEL_HINTS)).toContain("seedance-2.5");
    expect(Object.keys(STUDIO_MODEL_HINTS)).toContain("seedance-2.5-ref");
    expect(Object.keys(STUDIO_MODEL_HINTS)).toContain("seedance-2.5-t2v");
    expect(STUDIO_MODEL_HINTS["seedream-4-0-250828"].imageSizes).toEqual(["1K", "2K", "4K"]);
    expect(STUDIO_MODEL_HINTS["seedance-2.5"].videoResolutions).toEqual(["720p"]);
    expect(STUDIO_MODEL_HINTS["seedance-2.5-ref"].videoResolutions).toEqual(["720p"]);
    expect(STUDIO_MODEL_HINTS["seedance-2.5-t2v"].videoResolutions).toEqual(["720p"]);
  });
});
