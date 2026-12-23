// @ts-nocheck — this file is loaded as SOURCE TEXT into a node:vm sandbox, not compiled with
// the server. Its bodies are deliberately untyped so any parser can read it; type-checking it
// with the project tsconfig would only report the sandbox's missing globals.
/**
 * comfyMultiPass — ComfyUI 3D-guided multi-pass video provider (conformance skeleton).
 *
 * Loaded as SOURCE TEXT by loadMediaProviderSource(); it runs inside a node:vm context whose
 * globals are only Buffer, atob, btoa, URL, URLSearchParams, TextEncoder, TextDecoder, Blob,
 * AbortController, AbortSignal, setTimeout, clearTimeout.
 *
 * Therefore: no imports, no fs, no FormData, no File. Network only through this.tool.fetch.
 * The ComfyUI API workflow travels in `rules.workflowJson` because there is no host file-read
 * tool. Long jobs persist through this.saveTaskData() and continue in resumeTask().
 *
 * The bodies are written as plain JS so any parser can read the source; the file is still
 * valid TypeScript. Node methods must not be arrow functions — the host binds `this` to the
 * provider context ({config, signal, saveTaskData, tool}).
 */

const DEFAULT_NEGATIVE = "blurry, flicker, distorted anatomy, extra limbs, warped hands";

/** Node id -> input key the template must expose. Must match the studio's API-format workflow. */
const REQUIRED_INPUTS = [
  ["10", "text"],
  ["11", "text"],
  ["20", "image"],
  ["30", "video"],
  ["35", "strength"],
  ["40", "seed"],
  ["40", "length"],
];

function settings(ctx) {
  const c = ctx.config || {};
  const base = String(c.comfyServerUrl || "").trim().replace(/\/+$/, "");
  if (!base) throw new Error("comfyServerUrl is not configured (Settings -> media providers)");

  const raw = c.workflowJson;
  let workflow;
  if (raw && typeof raw === "object") {
    workflow = JSON.parse(JSON.stringify(raw));
  } else if (typeof raw === "string" && raw.trim()) {
    try {
      workflow = JSON.parse(raw);
    } catch (error) {
      throw new Error("workflowJson is not valid JSON: " + (error && error.message ? error.message : String(error)));
    }
  } else {
    throw new Error("workflowJson is empty: paste the ComfyUI API-format workflow (Save (API Format)) into the provider settings");
  }
  if (!workflow || typeof workflow !== "object" || Array.isArray(workflow)) {
    throw new Error("workflowJson must be an object keyed by node id (ComfyUI API format)");
  }

  return {
    base: base,
    workflow: workflow,
    pollIntervalMs: Math.max(10, Number(c.pollIntervalMs) || 1500),
    maxWaitMs: Math.max(1000, Number(c.maxWaitMs) || 900000),
    timeoutMs: Math.max(1000, Number(c.timeoutMs) || 30000),
  };
}

function fetchWithTimeout(ctx, url, init, timeoutMs) {
  const signals = [];
  if (ctx.signal) signals.push(ctx.signal);
  signals.push(AbortSignal.timeout(timeoutMs));
  const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
  return ctx.tool.fetch(url, Object.assign({}, init || {}, { signal: signal }));
}

async function inputBytes(ctx, input) {
  if (!input || typeof input !== "object") throw new Error("missing media input");
  if (input.type === "binary") return new Uint8Array(input.data);
  if (input.type === "base64") {
    const payload = String(input.data).replace(/^data:[^;]+;base64,/, "");
    return new Uint8Array(Buffer.from(payload, "base64"));
  }
  if (input.type === "url") {
    const response = await ctx.tool.fetch(input.url);
    if (!response.ok) throw new Error("failed to read input " + input.url + ": HTTP " + response.status);
    return new Uint8Array(await response.arrayBuffer());
  }
  throw new Error("unsupported media input type: " + String(input.type));
}

function extensionOf(input) {
  const name = input && typeof input.name === "string" ? input.name : "";
  const match = /\.[a-z0-9]+$/i.exec(name);
  if (match) return match[0].toLowerCase();
  const mime = String((input && input.mimeType) || "");
  if (mime.indexOf("png") >= 0) return ".png";
  if (mime.indexOf("jpeg") >= 0 || mime.indexOf("jpg") >= 0) return ".jpg";
  if (mime.indexOf("webm") >= 0) return ".webm";
  return ".mp4";
}

/** FormData does not exist in the provider VM, so the multipart body is built by hand. */
async function upload(ctx, s, input, filename) {
  const bytes = await inputBytes(ctx, input);
  const boundary = "----toonflow" + Date.now().toString(16) + Math.random().toString(16).slice(2);
  const encoder = new TextEncoder();
  const parts = [];
  const text = function (value) { parts.push(encoder.encode(value)); };

  text("--" + boundary + "\r\n");
  text('Content-Disposition: form-data; name="image"; filename="' + filename + '"\r\n');
  text("Content-Type: " + ((input && input.mimeType) || "application/octet-stream") + "\r\n\r\n");
  parts.push(bytes);
  text("\r\n--" + boundary + "\r\n");
  text('Content-Disposition: form-data; name="overwrite"\r\n\r\ntrue\r\n');
  text("--" + boundary + "--\r\n");

  const total = parts.reduce(function (size, part) { return size + part.length; }, 0);
  const body = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    body.set(part, offset);
    offset += part.length;
  }

  const response = await fetchWithTimeout(ctx, s.base + "/upload/image", {
    method: "POST",
    headers: { "content-type": "multipart/form-data; boundary=" + boundary },
    body: body,
  }, s.timeoutMs);
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error("ComfyUI rejected the upload of " + filename + ": HTTP " + response.status + " " + detail);
  }
  const result = await response.json();
  const name = result && result.name;
  if (typeof name !== "string" || !name) throw new Error("ComfyUI did not return a filename for " + filename);
  return name;
}

function assertTemplate(workflow) {
  const missing = [];
  for (const pair of REQUIRED_INPUTS) {
    const node = workflow[pair[0]];
    if (!node || !node.inputs || !(pair[1] in node.inputs)) missing.push(pair[0] + "." + pair[1]);
  }
  if (missing.length) {
    throw new Error("ComfyUI workflow template is missing required node inputs: " + missing.join(", ")
      + " — re-export the API-format workflow with these node ids, or edit REQUIRED_INPUTS in the provider");
  }
}

function pickVideoOutput(entry, promptId) {
  const outputs = (entry && entry.outputs) || {};
  const found = [];
  for (const nodeId of Object.keys(outputs)) {
    const node = outputs[nodeId] || {};
    for (const key of ["videos", "gifs", "images"]) {
      if (Array.isArray(node[key])) for (const file of node[key]) found.push(file);
    }
  }
  for (const file of found) {
    if (file && typeof file.filename === "string" && /\.(mp4|webm|mov|mkv)$/i.test(file.filename)) return file;
  }
  throw new Error("ComfyUI finished prompt " + promptId + " but produced no video file (found " + found.length
    + " image output(s)) — check the Save node in the template");
}

async function download(ctx, s, file, promptId) {
  const query = new URLSearchParams({
    filename: file.filename,
    subfolder: file.subfolder || "",
    type: file.type || "output",
  });
  const response = await fetchWithTimeout(ctx, s.base + "/view?" + query.toString(), { method: "GET" }, Math.max(s.timeoutMs, 120000));
  if (!response.ok) throw new Error("failed to download the rendered video: HTTP " + response.status);
  const data = new Uint8Array(await response.arrayBuffer());
  if (!data.length) throw new Error("ComfyUI returned an empty video file for prompt " + promptId);
  const extension = (file.filename.split(".").pop() || "mp4").toLowerCase();
  const mimeType = extension === "webm" ? "video/webm"
    : extension === "mov" ? "video/quicktime"
      : extension === "mkv" ? "video/x-matroska"
        : "video/mp4";
  return [{ type: "binary", data: data, mimeType: mimeType, name: file.filename, mediaType: "video" }];
}

async function waitFor(ctx, s, promptId) {
  const startedAt = Date.now();
  for (;;) {
    if (ctx.signal && ctx.signal.aborted) ctx.signal.throwIfAborted();
    if (Date.now() - startedAt > s.maxWaitMs) {
      throw new Error("ComfyUI did not finish prompt " + promptId + " within " + s.maxWaitMs + "ms; it may still be queued on the server");
    }
    const response = await fetchWithTimeout(ctx, s.base + "/history/" + encodeURIComponent(promptId), { method: "GET" }, s.timeoutMs);
    if (!response.ok) throw new Error("ComfyUI history query failed: HTTP " + response.status);
    const all = await response.json();
    const entry = all && all[promptId];
    const status = entry && entry.status;
    if (status && status.status_str === "error") {
      const detail = status.messages ? JSON.stringify(status.messages).slice(0, 800) : "no detail";
      throw Object.assign(new Error("ComfyUI execution failed for prompt " + promptId + ": " + detail), { code: "MEDIA_TASK_FAILED" });
    }
    if (status && status.completed) {
      return await download(ctx, s, pickVideoOutput(entry, promptId), promptId);
    }
    await new Promise(function (resolve) { setTimeout(resolve, s.pollIntervalMs); });
  }
}

export default {
  id: "comfyMultiPass",
  label: "ComfyUI 3D-Guided",
  version: "0.1.0",
  readme: "# ComfyUI 3D-Guided\n\nLane 1 character sheet + Lane 2 TrumanMap depth pass -> ComfyUI video plate.\n\n- `comfyServerUrl`: your ComfyUI host (tunnel it; do not expose it publicly).\n- `workflowJson`: the API-format workflow (Save (API Format)), keyed by node id. Required node inputs: 10.text, 11.text, 20.image, 30.video, 35.strength, 40.seed, 40.length — the provider refuses rather than rendering with a default prompt.\n- Jobs are resumable: the prompt id is saved at submission and continued after a restart.",
  rules: [
    { field: "comfyServerUrl", value: "http://127.0.0.1:18188" },
    { field: "workflowJson", value: "" },
    { field: "pollIntervalMs", value: 1500 },
    { field: "maxWaitMs", value: 900000 },
    { field: "timeoutMs", value: 30000 },
  ],
  models: [
    {
      id: "comfy-3d-guided",
      label: "ComfyUI 3D-Guided (character sheet + depth pass)",
      type: "video",
      mode: ["imageReference:2"],
      durationResolutionMap: [
        { duration: [3, 5, 10], resolution: ["720p"], ratio: ["9:16", "16:9"] },
      ],
    },
  ],
  getPrice: async function () {
    return { price: "0", tips: "Runs on your own ComfyUI worker; no per-render charge.", totalAmount: 0 };
  },
  generateVideo: async function (request) {
    const s = settings(this);

    // Resolve the template and prove every required input exists BEFORE uploading anything.
    const workflow = JSON.parse(JSON.stringify(s.workflow));
    assertTemplate(workflow);

    const other = request.other && typeof request.other === "object" ? request.other : {};
    const images = Array.isArray(request.images) ? request.images : [];
    const characterSheet = images[0];
    const depthPass = images[1];
    if (!characterSheet) throw new Error("mode imageReference:2 needs the Lane 1 character sheet as the first image input");
    if (!depthPass) throw new Error("mode imageReference:2 needs the Lane 2 depth pass as the second image input");

    const characterName = await upload(this, s, characterSheet, "character-sheet" + extensionOf(characterSheet));
    const depthName = await upload(this, s, depthPass, "depth-pass" + extensionOf(depthPass));

    workflow["10"].inputs.text = String(request.prompt || "");
    workflow["11"].inputs.text = String(other.negativePrompt || DEFAULT_NEGATIVE);
    workflow["20"].inputs.image = characterName;
    workflow["30"].inputs.video = depthName;
    workflow["35"].inputs.strength = typeof other.controlNetStrength === "number" ? other.controlNetStrength : 0.75;
    workflow["40"].inputs.seed = typeof request.seed === "number" ? request.seed
      : (typeof other.seed === "number" ? other.seed : 0);
    workflow["40"].inputs.length = typeof other.frameCount === "number" ? other.frameCount : 81;

    const response = await fetchWithTimeout(this, s.base + "/prompt", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: workflow, client_id: "toonflow" }),
    }, s.timeoutMs);
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 500);
      throw new Error("ComfyUI rejected the workflow: HTTP " + response.status + " " + detail);
    }
    const queued = await response.json();
    const promptId = queued && (queued.prompt_id || queued.promptId);
    if (!promptId) throw new Error("ComfyUI did not return a prompt_id");

    // Persist before waiting: a restart mid-render must continue, not re-submit.
    if (this.saveTaskData) await this.saveTaskData({ promptId: String(promptId) });
    return await waitFor(this, s, String(promptId));
  },
  resumeTask: async function (data) {
    const s = settings(this);
    const promptId = data && data.promptId;
    if (typeof promptId !== "string" || !promptId) throw new Error("resumeTask needs the promptId saved at submission");
    return await waitFor(this, s, promptId);
  },
};
