import { describe, expect, test } from "bun:test";
import type { CanvasModelRow } from "../../../aics/api-client";
import {
  STUDIO_MEDIA_PROVIDER_ID,
  STUDIO_MODEL_HINTS,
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
    expect(model!.mode).toEqual(["singleImage"]);
    // 720p, not 480p: the SeedanceAdapter requests 720p and the row's 231000 µ$/s holds that rate.
    expect(model!.durationResolutionMap).toEqual([
      { duration: [4, 5, 6, 8, 10, 12, 15], resolution: ["720p"], ratio: ["9:16", "16:9", "1:1"] },
    ]);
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
    expect(STUDIO_MODEL_HINTS["seedream-4-0-250828"].imageSizes).toEqual(["1K", "2K", "4K"]);
    expect(STUDIO_MODEL_HINTS["seedance-2.5"].videoResolutions).toEqual(["720p"]);
  });
});
