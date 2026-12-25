/**
 * imageGridSplit — the shared grid splitter (packages/nodes/imageNode/src/imageGridSplitRun.ts),
 * which backs both the canvas popover ("Split into tiles") and the `gridSplit` node function.
 *
 * Run: bun test scripts/checks/imageGridSplit.test.ts
 * The DOM (Image, document.createElement("canvas")) and the node runtime's uploadNodeFile are stubbed
 * so the arithmetic, placement, labels, writes and guards are exercised without a browser.
 */
import { mock, test, expect, beforeEach } from "bun:test";

type Upload = { id: string; path: string; bytes: number; name: string; type: string };
const uploads: Upload[] = [];
const removed: { path: string; recursive?: boolean }[] = [];

mock.module("@mymypanda/nodes-scaffold/runtime", () => ({
  uploadNodeFile: async (_workspace: unknown, id: string, file: File) => {
    const bytes = await file.arrayBuffer();
    const path = `assets/${id}/tile.png`;
    uploads.push({ id, path, bytes: bytes.byteLength, name: file.name, type: file.type });
    return path;
  },
}));

const { splitImageGrid, validGridSize } = await import("../../packages/nodes/imageNode/src/imageGridSplitRun.ts");

// ---- DOM stubs --------------------------------------------------------------------------------
let currentImage: { naturalWidth: number; naturalHeight: number } | null = null;

class FakeImage {
  naturalWidth = 0;
  naturalHeight = 0;
  private decoded: { width: number; height: number } | null = null;
  set src(_value: string) {
    this.decoded = currentImage ? { width: currentImage.naturalWidth, height: currentImage.naturalHeight } : null;
  }
  async decode() {
    if (!this.decoded) throw new Error("fake image has no size");
    this.naturalWidth = this.decoded.width;
    this.naturalHeight = this.decoded.height;
  }
  removeAttribute(_name: string) {
    this.decoded = null;
  }
}

const crops: { sy: number; sx: number; sw: number; sh: number; dw: number; dh: number }[] = [];

class FakeCanvas {
  width = 0;
  height = 0;
  getContext(_kind: string) {
    return {
      drawImage: (
        _image: unknown,
        sx: number, sy: number, sw: number, sh: number,
        dx: number, dy: number, dw: number, dh: number,
      ) => {
        crops.push({ sx, sy, sw, sh, dw, dh });
        void dx; void dy;
      },
    };
  }
  toBlob(cb: (blob: Blob | null) => void, type: string) {
    const crop = crops[crops.length - 1]!;
    cb(new Blob([JSON.stringify(crop)], { type }));
  }
}

(globalThis as unknown as Record<string, unknown>).Image = FakeImage;
(globalThis as unknown as Record<string, unknown>).document = {
  createElement: (tag: string) => {
    if (tag !== "canvas") throw new Error(`unexpected element ${tag}`);
    return new FakeCanvas();
  },
};

// ---- helpers ----------------------------------------------------------------------------------
function context(overrides: Record<string, unknown> = {}) {
  const node = {
    id: "node-1",
    data: { label: "Owner sheet" } as { label?: string; [key: string]: unknown },
    computedPosition: { x: 100, y: 200 },
    dimensions: { width: 260, height: 300 },
  };
  const added: unknown[][] = [];
  const history: number[] = [];
  const ctx = {
    src: "blob:fake",
    node,
    files: {
      getWorkspaceFiles: () => ({
        remove: async (path: string, recursive?: boolean) => {
          removed.push({ path, recursive });
        },
      }),
    },
    addNodes: (nodes: unknown[]) => added.push(nodes),
    findNode: (id: string) => (id === node.id ? node : undefined),
    getNodes: { value: [] as Array<{ computedPosition: { x: number; y: number }; dimensions: { width: number; height: number } }> },
    nodeTypes: { value: { "remote-imageNode": {} } },
    batchHistory: async (action: () => Promise<void>) => {
      history.push(1);
      await action();
    },
    signal: undefined as AbortSignal | undefined,
    onProgress: undefined as ((n: number) => void) | undefined,
    ...overrides,
  };
  return { ctx, added, history, node };
}

beforeEach(() => {
  uploads.length = 0;
  removed.length = 0;
  crops.length = 0;
  currentImage = { naturalWidth: 1664, naturalHeight: 928 };
});

// ---- checks ------------------------------------------------------------------------------------
test("validGridSize: 1..10 only", () => {
  expect(validGridSize(1)).toBe(true);
  expect(validGridSize(10)).toBe(true);
  expect(validGridSize(0)).toBe(false);
  expect(validGridSize(11)).toBe(false);
  expect(validGridSize(1.5)).toBe(false);
  expect(validGridSize(Number.NaN)).toBe(false);
});

test("1664x928 rows=1 columns=4 -> 4 tiles of 416x928, labelled, placed right of the source", async () => {
  const { ctx, added, history } = context();
  const progress: number[] = [];
  ctx.onProgress = n => progress.push(n);
  const result = await splitImageGrid(ctx as never, 1, 4);
  expect(result.rows).toBe(1);
  expect(result.columns).toBe(4);
  expect(result.nodes.length).toBe(4);
  // arithmetic: exact halving, full height
  expect(crops.map(c => [c.sx, c.sy, c.sw, c.sh])).toEqual([
    [0, 0, 416, 928],
    [416, 0, 416, 928],
    [832, 0, 416, 928],
    [1248, 0, 416, 928],
  ]);
  // uploads: one per tile into the workspace assets/<nodeId>/ dir
  expect(uploads.length).toBe(4);
  expect(uploads.every(u => u.path.startsWith("assets/") && u.path.endsWith("/tile.png"))).toBe(true);
  expect(new Set(uploads.map(u => u.id)).size).toBe(4);
  // labels + outputs
  expect(result.nodes.map(n => (n.data as { label: string }).label)).toEqual([
    "Owner sheet · 1-1", "Owner sheet · 1-2", "Owner sheet · 1-3", "Owner sheet · 1-4",
  ]);
  for (const node of result.nodes) {
    const out = (node.data as { outputs: { image: { dataType: string; value: { url: string; mimeType: string } } } }).outputs.image;
    expect(out.dataType).toBe("IMAGE");
    expect(out.value.mimeType).toBe("image/png");
    expect(out.value.url).toBe(`assets/${node.id}/tile.png`);
  }
  // placement: strictly right of the source node (x = 100 + 260 + 80 = 440), one row
  expect(result.nodes.map(n => n.position.y)).toEqual([200, 200, 200, 200]);
  expect(result.nodes[0]!.position.x).toBe(440);
  const xs = result.nodes.map(n => n.position.x);
  expect(xs.every((x, i) => i === 0 || x > xs[i - 1]!)).toBe(true);
  // one commit, inside one history transaction
  expect(added.length).toBe(1);
  expect(added[0]!.length).toBe(4);
  expect(history.length).toBe(1);
  expect(progress).toEqual([1, 2, 3, 4]);
});

test("rows=2 columns=2 on an odd-sized image loses no pixels", async () => {
  currentImage = { naturalWidth: 101, naturalHeight: 51 };
  const { ctx } = context();
  const result = await splitImageGrid(ctx as never, 2, 2);
  expect(result.nodes.length).toBe(4);
  const cells = crops.map(c => [c.sx, c.sy, c.sw, c.sh]);
  // tile grid covers the image exactly: widths 50/51, heights 25/26
  expect(cells).toEqual([
    [0, 0, 50, 25], [50, 0, 51, 25],
    [0, 25, 50, 26], [50, 25, 51, 26],
  ]);
  expect(cells.reduce((sum, [, , w]) => sum + w, 0)).toBe(101 * 2); // both rows sum to full width
});

test("rejects an invalid grid and a single tile without writing anything", async () => {
  const { ctx, added } = context();
  await expect(splitImageGrid(ctx as never, 0, 4)).rejects.toThrow("请设置有效行列数");
  await expect(splitImageGrid(ctx as never, 1, 11)).rejects.toThrow("请设置有效行列数");
  await expect(splitImageGrid(ctx as never, 1, 1)).rejects.toThrow("切分行列数至少要有两格");
  expect(uploads.length).toBe(0);
  expect(added.length).toBe(0);
});

test("rejects an image smaller than the grid and cleans up nothing (no uploads yet)", async () => {
  currentImage = { naturalWidth: 2, naturalHeight: 900 };
  const { ctx, added } = context();
  await expect(splitImageGrid(ctx as never, 1, 4)).rejects.toThrow("图片尺寸小于切分行列数");
  expect(uploads.length).toBe(0);
  expect(removed.length).toBe(0);
  expect(added.length).toBe(0);
});

test("an aborted signal mid-split removes the uploaded tiles and adds no nodes", async () => {
  const controller = new AbortController();
  const { ctx, added } = context({ signal: controller.signal, onProgress: (n: number) => { if (n === 2) controller.abort(); } });
  await expect(splitImageGrid(ctx as never, 1, 4)).rejects.toThrow();
  expect(added.length).toBe(0);
  expect(uploads.length).toBe(2);
  // cleanup removes the whole assets/<id> directory the tiles were written into
  expect(removed.map(r => r.path).sort()).toEqual(uploads.map(u => `assets/${u.id}`).sort());
  expect(removed.every(r => r.recursive === true)).toBe(true);
});

test("a canvas that changed under the split refuses and cleans up the temporary tiles", async () => {
  const { ctx, added } = context();
  ctx.findNode = () => ({ id: "other" });
  await expect(splitImageGrid(ctx as never, 1, 2)).rejects.toThrow("画布节点已变化，请重新切分");
  expect(added.length).toBe(0);
  expect(removed.length).toBe(2);
});

test("an empty canvas (imageNode type not registered) refuses", async () => {
  const { ctx, added } = context({ nodeTypes: { value: {} } });
  await expect(splitImageGrid(ctx as never, 1, 2)).rejects.toThrow("画布节点已变化，请重新切分");
  expect(added.length).toBe(0);
});

test("a node without a label falls back to 图片", async () => {
  const { ctx, node } = context();
  node.data.label = "";
  const result = await splitImageGrid(ctx as never, 2, 1);
  expect(result.nodes.map(n => (n.data as { label: string }).label)).toEqual(["图片 · 1-1", "图片 · 2-1"]);
});

test("placement skips a node already sitting in the target grid", async () => {
  const { ctx } = context();
  ctx.getNodes.value = [
    { computedPosition: { x: 460, y: 200 }, dimensions: { width: 260, height: 300 } },
  ];
  const result = await splitImageGrid(ctx as never, 1, 2);
  // collides with the blocker -> y pushed to 200 + 300 + 40 = 540
  expect(result.nodes.map(n => n.position.y)).toEqual([540, 540]);
});
