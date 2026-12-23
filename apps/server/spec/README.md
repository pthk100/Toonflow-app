# ComfyUI multi-pass provider — conformance spec

Status: **spec + conformance test only.** Nothing is installed into `data/providers`, no route
is declared, no UI exists. The point of this directory is to make the contract executable
before any integration work starts.

Run:

```bash
cd apps/server
bun test ./spec/provider-conformance.ts
```

8 tests, 0 fail. They exercise the provider through ToonFlow's **real** validator and loader
(`validateMediaProviderSource`, `loadMediaProviderSource`) against a stub ComfyUI served by
`Bun.serve` — not against a mock of the loader.

## Why this file exists

The template that started this work cannot load. Four independent failures, each with a
different symptom:

| As written | What actually happens |
|---|---|
| `export class ComfyMultiPassProvider { constructor(config) }` | The loader reads `module.namespace.default` and expects a `ProviderDefinition` object with `id`, `label`, `rules`, `models`. `parseProvider` fails first with `供应商元数据和 models 必须直接使用字面量` (metadata and models must be literal) — the message names the wrong problem, which is why this is worth a test. |
| `await import("fs")`, `import("path")` | `importModuleDynamically` is wired to a throwing reject: `供应商不能导入模块，请使用 this.tool 中的宿主工具`. |
| `fs.readFileSync(workflowTemplatePath)` | There is no file-read tool on `this.tool` at all. A path is unreadable by construction. |
| `new FormData()` + `fs.readFileSync` | `FormData` is not in the VM's global set (`Blob` is). The task dies as `interrupted` / `resumable: false`, and the UI reports a generic generation failure. |
| `return { outputVideoUrl, promptId }` | `GenerateMedia` must resolve `MediaAsset[]`. A ComfyUI `/view` URL also dies with the box and carries no hash. |

## The contract, in the briefest form

A provider is a **default-exported object literal**:

```ts
export default {
  id: "comfyMultiPass",        // lowerCamelCase; the filename must match
  label: "...",
  version: "0.1.0",
  readme: "...",               // plain string — no .join(), no concatenation
  rules: [{ field, value }],   // literal values only; they become this.config defaults
  models: [{ id, label, type, mode, durationResolutionMap }],  // literal only
  getPrice, generateImage?, generateVideo?, generateAudio?, resumeTask?, processMedia?,
}
```

Hard rules that are easy to trip:

1. **Metadata and `models` must be literal.** No `.join()`, no template strings, no shared
   consts, no `.slice()`. The AST parser rejects an expression and blames the metadata.
2. **A `models` entry for this provider declares `mode: ["imageReference:2"]`** — two image
   inputs (character sheet, depth pass). `VideoMode` allows `imageReference:N`.
3. **No imports, no fs, no FormData, no File, no crypto.** `Buffer`, `TextEncoder`, `Blob`,
   `URL`, `URLSearchParams`, `AbortSignal` and timers are available.
4. **Network only through `this.tool.fetch`** — it is signal-woven and abortable.
5. **Return `MediaAsset[]`**, with bytes: `{ type: "binary", data: Uint8Array, mimeType, name,
   mediaType: "video" }`. Download the artifact; never hand back a vendor URL.
6. **Persist before waiting.** `await this.saveTaskData({ promptId })` immediately after
   `/prompt`, and continue in `resumeTask` without re-submitting. The loader only exposes
   `saveTaskData` when the provider defines `resumeTask`, so both are needed.
7. **No `while (true)` without a bound.** Check `this.signal.aborted`, enforce `maxWaitMs`,
   and give every HTTP call a timeout.

## Where the workflow template lives

`rules.workflowJson` — a string. This is not a workaround for a missing feature: the sandbox
has no file system, so a settings-carried template is the only place it can live other than
being fetched over HTTP. The template is the ComfyUI **API format** (`Save (API Format)`),
keyed by *numeric node ids*, because links inside that JSON are `[nodeId, slot]` — re-keying
them silently orphans edges.

Required inputs, asserted before anything is uploaded:

```
10.text   11.text   20.image   30.video   35.strength   40.seed   40.length
```

A template missing one is refused with the key named (`40.length`), and **no upload happens**
— fail fast rather than rendering with a default prompt.

## What the tests prove

| # | Test | Proves |
|---|---|---|
| 1 | validator accepts the object | Required fields + literal metadata are right |
| 2 | a class-shaped provider is refused | The original template's shape is rejected, not silently half-loaded |
| 3 | `generateVideo` returns `MediaAsset[]` | Real VM load, real tool injection, bytes round-trip |
| 4 | two multipart uploads | Hand-built body is valid and carries the actual bytes |
| 5 | prompt/seed/length/strength injection | Node params reach the graph |
| 6 | missing input refused, no upload | Refuse-never-default, and no wasted work |
| 7 | `status_str: "error"` surfaces | No infinite poll on a failed render |
| 8 | abort saves id; resume does not re-submit | Restart continues the job instead of paying twice |

## Installing it (when you decide to)

1. Copy `comfyMultiPass.provider.ts` → `data/providers/comfyMultiPass.ts` (max 2 MB; the file
   name **is** the id; symlinks are refused).
2. Save it through the media-provider settings so it is revision-checked, then declare a route
   pointing at `comfyMultiPass` / `comfy-3d-guided`.
3. Accept the `tool.fetch` target: ComfyUI on `127.0.0.1:18188` (keep it on a tunnel; never
   expose the ComfyUI port).
4. Confirm `GET /api/ai/media/models` lists the model — that call runs each provider's
   `describe`, so a 200 also proves the source executes in the VM.

## Deliberately out of scope

- **Multi-pass is opaque to the canvas.** A provider resolves to one `MediaAsset[]`; it cannot
  create sibling nodes or expose intermediate passes as artifacts. Per-pass visibility is a
  node/tool change, not a provider change.
- **No EXR, no ACES, no colour metadata.** The media stack is `Bun.Image` + ffmpeg.
- **`seed` is not a platform field.** It rides in `request.other`. Until the platform adds
  `seed` to `ImageRequest`/`VideoRequest` and echoes it on the artifact, "seed locking" has no
  UI and no reproducibility guarantee.
- **One template per provider.** Different workflows (upscale, deflicker) need separate
  providers or a `model` → template map; that is a decision, not an oversight.
