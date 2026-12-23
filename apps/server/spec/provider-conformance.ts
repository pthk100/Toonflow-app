// @ts-nocheck — test harness under spec/, outside the server's tsconfig include.
/**
 * Conformance test for the ComfyUI multi-pass provider.
 *
 * Proves the provider against ToonFlow's REAL loader and validator — not a mock of them:
 *   validateMediaProviderSource  (AST parse + literal checks)
 *   loadMediaProviderSource      (node:vm evaluation, tool injection, saveTaskData binding)
 * and a stub ComfyUI over Bun.serve at /upload/image, /prompt, /history/:id, /view.
 *
 * Run from apps/server:  bun test spec/provider-conformance.ts
 */
import { afterAll, expect, test } from "bun:test";
import { loadMediaProviderSource, validateMediaProviderSource } from "../src/utils/media/provider";

const HERE = new URL(".", import.meta.url);
const SOURCE = await Bun.file(new URL("./comfyMultiPass.provider.ts", HERE)).text();

/** Minimal API-format workflow: node id -> {class_type, inputs}. */
const WORKFLOW = {
  "10": { class_type: "CLIPTextEncode", inputs: { text: "" } },
  "11": { class_type: "CLIPTextEncode", inputs: { text: "" } },
  "20": { class_type: "LoadImage", inputs: { image: "" } },
  "30": { class_type: "VHS_LoadVideo", inputs: { video: "" } },
  "35": { class_type: "ControlNetApplyAdvanced", inputs: { strength: 0.75 } },
  "40": { class_type: "KSampler", inputs: { seed: 0, length: 81 } },
  "99": { class_type: "SaveVideo", inputs: { filename_prefix: "shot" } },
};

const VIDEO_BYTES = new TextEncoder().encode("fake-mp4-bytes-used-only-for-conformance");
const CHAR_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
const DEPTH_BYTES = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109]);

const state = {
  uploads: [] as { name: string; body: Uint8Array; contentType: string }[],
  submitted: [] as any[],
  promptPosts: 0,
  historyHits: 0,
  historyMode: "ok" as "ok" | "fail" | "slow",
  onSlowHistory: null as null | (() => void),
};

function contains(haystack: Uint8Array, needle: Uint8Array): boolean {
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/upload/image") {
      const contentType = request.headers.get("content-type") || "";
      const body = new Uint8Array(await request.arrayBuffer());
      const name = /filename="([^"]+)"/.exec(new TextDecoder("latin1").decode(body))?.[1] ?? "";
      state.uploads.push({ name, body, contentType });
      return Response.json({ name, subfolder: "", type: "input" });
    }

    if (url.pathname === "/prompt") {
      state.promptPosts += 1;
      state.submitted.push(await request.json());
      return Response.json({ prompt_id: "pid-" + state.promptPosts });
    }

    if (url.pathname.startsWith("/history/")) {
      state.historyHits += 1;
      const promptId = url.pathname.split("/").pop()!;
      if (state.historyMode === "fail") {
        return Response.json({
          [promptId]: {
            status: {
              status_str: "error",
              completed: false,
              messages: [["execution_error", { exception_message: "KSampler: allocation on device 0 would exceed allowed memory" }]],
            },
          },
        });
      }
      if (state.historyMode === "slow") {
        if (state.historyHits === 1) state.onSlowHistory?.();
        return Response.json({ [promptId]: { status: { status_str: "running", completed: false } } });
      }
      if (state.historyHits === 1) {
        return Response.json({ [promptId]: { status: { status_str: "running", completed: false } } });
      }
      return Response.json({
        [promptId]: {
          status: { status_str: "success", completed: true },
          outputs: { "99": { videos: [{ filename: "shot_0001.mp4", subfolder: "", type: "output" }] } },
        },
      });
    }

    if (url.pathname === "/view") {
      return new Response(VIDEO_BYTES, { headers: { "content-type": "video/mp4" } });
    }

    return new Response("not found", { status: 404 });
  },
});

const BASE = `http://127.0.0.1:${server.port}`;

function config(overrides: Record<string, unknown> = {}) {
  return {
    comfyServerUrl: BASE,
    workflowJson: JSON.stringify(WORKFLOW),
    pollIntervalMs: 2,
    maxWaitMs: 3000,
    ...overrides,
  };
}

function request(extra: Record<string, unknown> = {}) {
  return {
    model: "comfy-3d-guided",
    prompt: "@hero_kai stands in the rain, waist-up, rim light",
    ratio: "9:16",
    resolution: "720p",
    duration: 5,
    images: [
      { type: "binary", data: CHAR_BYTES, mimeType: "image/png", name: "kai-three-view.png" },
      { type: "binary", data: DEPTH_BYTES, mimeType: "video/mp4", name: "depth.mp4" },
    ],
    other: { frameCount: 81, controlNetStrength: 0.8, negativePrompt: "no extra faces" },
    seed: 4242,
    ...extra,
  };
}

afterAll(() => {
  server.stop(true);
});

test("the real validator accepts a default-exported ProviderDefinition object", () => {
  const meta: any = validateMediaProviderSource(SOURCE);
  expect(meta.id).toBe("comfyMultiPass");
  expect(Array.isArray(meta.models)).toBe(true);
  expect(meta.models.length).toBe(1);
  expect(meta.models[0].type).toBe("video");
  expect(Array.isArray(meta.rules)).toBe(true);
  expect(meta.rules.length).toBeGreaterThan(0);
});

test("a class-shaped provider is refused", () => {
  expect(() => validateMediaProviderSource("export class ComfyMultiPassProvider { constructor(config) { this.config = config; } }")).toThrow();
});

test("returns MediaAsset[] through the real vm loader", async () => {
  const provider: any = await loadMediaProviderSource(SOURCE, config());
  const assets: any = await provider.generateVideo(request());

  expect(Array.isArray(assets)).toBe(true);
  expect(assets.length).toBe(1);
  expect(assets[0].mediaType).toBe("video");
  expect(assets[0].type).toBe("binary");
  expect(assets[0].mimeType).toBe("video/mp4");
  expect(assets[0].name).toBe("shot_0001.mp4");
  expect(new Uint8Array(assets[0].data)).toEqual(VIDEO_BYTES);
});

test("uploads the character sheet and the depth pass as hand-built multipart", () => {
  const [character, depth] = state.uploads.slice(-2);
  expect(character.name).toBe("character-sheet.png");
  expect(depth.name).toBe("depth-pass.mp4");
  expect(character.contentType).toContain("multipart/form-data; boundary=");
  expect(depth.contentType).toContain("multipart/form-data; boundary=");
  // the actual bytes must be in the body — a filename alone would prove nothing
  expect(contains(character.body, CHAR_BYTES)).toBe(true);
  expect(contains(depth.body, DEPTH_BYTES)).toBe(true);
});

test("injects prompt, negative, seed, frame count and control-net strength", () => {
  const submitted = state.submitted.at(-1);
  expect(submitted).toBeTruthy();
  const prompt = submitted.prompt;
  expect(prompt["10"].inputs.text).toBe("@hero_kai stands in the rain, waist-up, rim light");
  expect(prompt["11"].inputs.text).toBe("no extra faces");
  expect(prompt["20"].inputs.image).toBe("character-sheet.png");
  expect(prompt["30"].inputs.video).toBe("depth-pass.mp4");
  expect(prompt["35"].inputs.strength).toBe(0.8);
  expect(prompt["40"].inputs.seed).toBe(4242);
  expect(prompt["40"].inputs.length).toBe(81);
});

test("promotes a seed carried in request.other (the node-form path)", async () => {
  const provider: any = await loadMediaProviderSource(SOURCE, config());
  const req: any = request();
  delete req.seed;
  req.other.seed = 777;
  await provider.generateVideo(req);
  expect(state.submitted.at(-1).prompt["40"].inputs.seed).toBe(777);
});

test("refuses a template that is missing a required node input, naming the key", async () => {
  const broken: any = JSON.parse(JSON.stringify(WORKFLOW));
  delete broken["40"].inputs.length;
  const provider: any = await loadMediaProviderSource(SOURCE, config({ workflowJson: JSON.stringify(broken) }));
  const uploadsBefore = state.uploads.length;
  await expect(provider.generateVideo(request())).rejects.toThrow(/40\.length/);
  // fail fast: no uploads were attempted for an unusable template
  expect(state.uploads.length).toBe(uploadsBefore);
});

test("surfaces a ComfyUI execution error instead of polling forever", async () => {
  state.historyMode = "fail";
  state.historyHits = 0;
  const provider: any = await loadMediaProviderSource(SOURCE, config());
  await expect(provider.generateVideo(request())).rejects.toThrow(/execution failed/i);
  state.historyMode = "ok";
});

test("cancellation saves the prompt id, and resumeTask continues without resubmitting", async () => {
  const controller = new AbortController();
  state.historyMode = "slow";
  state.historyHits = 0;
  state.onSlowHistory = () => { setTimeout(() => controller.abort(), 5); };

  let saved: any = null;
  const provider: any = await loadMediaProviderSource(
    SOURCE,
    config(),
    controller.signal,
    fetch,
    undefined,
    async (data: any) => { saved = data; },
  );

  let failure: any = null;
  try {
    await provider.generateVideo(request());
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeTruthy();
  expect(String(failure.name) + " " + String(failure.message)).toMatch(/abort/i);
  expect(saved).toBeTruthy();
  expect(typeof saved.promptId).toBe("string");
  const postsAfterSubmit = state.promptPosts;

  // Resume happens in a NEW process after a restart: no signal, fresh provider instance.
  state.historyMode = "ok";
  state.historyHits = 0;
  state.onSlowHistory = null;

  const resumed: any = await loadMediaProviderSource(SOURCE, config());
  const assets: any = await resumed.resumeTask(saved);
  expect(assets.length).toBe(1);
  expect(assets[0].mimeType).toBe("video/mp4");
  expect(state.promptPosts).toBe(postsAfterSubmit);
});
