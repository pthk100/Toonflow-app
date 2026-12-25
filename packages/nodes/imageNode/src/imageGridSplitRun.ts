import type { Node } from "@vue-flow/core";
import { uploadNodeFile, type useNodeFiles } from "@mymypanda/nodes-scaffold/runtime";

/**
 * Splits the node's image into an equal grid of new image nodes.
 *
 * Shared by the canvas UI (the grid-split popover) and the node function `node:gridSplit`, so an
 * assistant and a human cut the same tiles with the same arithmetic and placement.
 */
export interface ImageGridSplitContext {
  /** The image to split (the node's current preview URL). */
  src: string;
  /** The Vue Flow node that owns the image. */
  node: {
    id: string;
    data: { label?: string; [key: string]: unknown };
    computedPosition: { x: number; y: number };
    dimensions: { width: number; height: number };
  };
  files: Pick<ReturnType<typeof useNodeFiles>, "getWorkspaceFiles">;
  addNodes: (nodes: Node[]) => void;
  findNode: (id: string) => unknown;
  getNodes: { value: Array<{ computedPosition: { x: number; y: number }; dimensions: { width: number; height: number } }> };
  nodeTypes?: { value?: Record<string, unknown> };
  /** Wraps the addNodes mutation in one canvas-history transaction (no-op wrapper when absent). */
  batchHistory: (action: () => Promise<void>) => Promise<void>;
  signal?: AbortSignal;
  onProgress?: (completed: number) => void;
}

export interface ImageGridSplitResult {
  rows: number;
  columns: number;
  nodes: Node[];
}

export const MAX_GRID_AXIS = 10;

export function validGridSize(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= MAX_GRID_AXIS;
}

export async function splitImageGrid(context: ImageGridSplitContext, rows: number, columns: number): Promise<ImageGridSplitResult> {
  if (!validGridSize(rows) || !validGridSize(columns)) throw new Error("请设置有效行列数");
  if (rows * columns <= 1) throw new Error("切分行列数至少要有两格");
  const { node, signal } = context;
  signal?.throwIfAborted();
  const source = new Image();
  const canvas = document.createElement("canvas");
  const pendingIds: string[] = [];
  const nodes: Node[] = [];
  let workspace: ReturnType<ImageGridSplitContext["files"]["getWorkspaceFiles"]> | undefined;
  let committed = false;
  try {
    workspace = context.files.getWorkspaceFiles();
    source.src = context.src;
    await source.decode();
    signal?.throwIfAborted();
    const { naturalWidth: width, naturalHeight: height } = source;
    if (width < columns || height < rows) throw new Error("图片尺寸小于切分行列数");
    const painter = canvas.getContext("2d");
    if (!painter) throw new Error("无法创建图片画布");
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        signal?.throwIfAborted();
        // 使用相邻整数边界，不能整除的尺寸也不会丢失或重复边缘像素。
        const left = Math.floor(column * width / columns);
        const top = Math.floor(row * height / rows);
        canvas.width = Math.floor((column + 1) * width / columns) - left;
        canvas.height = Math.floor((row + 1) * height / rows) - top;
        painter.drawImage(source, left, top, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error("图片切分失败")), "image/png"));
        signal?.throwIfAborted();
        const id = crypto.randomUUID();
        pendingIds.push(id);
        const path = await uploadNodeFile(workspace, id, new File([blob], "tile.png", { type: "image/png" }));
        signal?.throwIfAborted();
        nodes.push({
          id,
          type: "remote-imageNode",
          position: { x: 0, y: 0 },
          data: { label: `${node.data.label || "图片"} · ${row + 1}-${column + 1}`, outputs: { image: { dataType: "IMAGE", value: { url: path, mimeType: "image/png" } } } },
        } as Node);
        context.onProgress?.(nodes.length);
      }
    }
    if (context.findNode(node.id) !== node || !context.nodeTypes?.value?.["remote-imageNode"]) throw new Error("画布节点已变化，请重新切分");
    const tileWidth = Math.ceil(width / columns) / Math.floor(height / rows) * 240 + 18;
    const gridWidth = columns * (tileWidth + 40) - 40;
    const gridHeight = rows * 320 - 20;
    const x = node.computedPosition.x + node.dimensions.width + 80;
    let y = node.computedPosition.y;
    for (const other of [...context.getNodes.value].sort((left, right) => left.computedPosition.y - right.computedPosition.y)) {
      const position = other.computedPosition;
      if (position.x < x + gridWidth && position.x + other.dimensions.width > x && position.y < y + gridHeight && position.y + other.dimensions.height > y) {
        y = position.y + other.dimensions.height + 40;
      }
    }
    nodes.forEach((item, index) => {
      item.position = { x: x + index % columns * (tileWidth + 40), y: y + Math.floor(index / columns) * 320 };
    });
    await context.batchHistory(async () => {
      signal?.throwIfAborted();
      context.addNodes(nodes);
      committed = true;
    });
    return { rows, columns, nodes };
  } finally {
    source.removeAttribute("src");
    canvas.width = canvas.height = 0;
    if (!committed && workspace && pendingIds.length) {
      await Promise.allSettled(pendingIds.map(id => workspace!.remove(`assets/${id}`, true)));
    }
  }
}
