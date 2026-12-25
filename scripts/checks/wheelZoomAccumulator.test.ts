/**
 * canvasWheelZoom — wheel/pinch zoom coalescing for the canvas panel.
 *
 * A frame's worth of wheel/pinch events must produce exactly one d3 zoom apply (one state update /
 * render), the combined factor must equal the product of the per-event factors (so a single mouse
 * notch zooms by the same amount as before), and the flush must clamp to the existing zoom bounds
 * and never leak its rAF handle.
 *
 * Run: bun test scripts/checks/wheelZoomAccumulator.test.ts
 */
import { describe, expect, test } from "bun:test";
import {
  clampZoomFactor,
  createWheelZoomAccumulator,
  wheelZoomFactor,
  type ZoomAnchorPoint,
} from "../../apps/web/src/lib/canvasWheelZoom";

function fakeFrames() {
  let next = 1;
  const queued = new Map<number, () => void>();
  const requested: number[] = [];
  const cancelled: number[] = [];
  return {
    requestFrame(callback: () => void) {
      const handle = next++;
      requested.push(handle);
      queued.set(handle, callback);
      return handle;
    },
    cancelFrame(handle: number) {
      cancelled.push(handle);
      queued.delete(handle);
    },
    runFrame() {
      const entries = [...queued.entries()];
      queued.clear();
      for (const [, callback] of entries) callback();
    },
    pending: () => queued.size,
    requested,
    cancelled,
  };
}

function harness(options: { zoom?: number; min?: number; max?: number } = {}) {
  const frames = fakeFrames();
  let zoom = options.zoom ?? 1;
  const applied: { factor: number; point?: ZoomAnchorPoint; source?: unknown; zoomAfter: number }[] = [];
  const accumulator = createWheelZoomAccumulator<string>({
    zoom: () => zoom,
    bounds: () => [options.min ?? 0.1, options.max ?? 8] as const,
    apply: (factor, point, source) => {
      zoom *= factor;
      applied.push({ factor, point, source, zoomAfter: zoom });
    },
    requestFrame: frames.requestFrame,
    cancelFrame: frames.cancelFrame,
  });
  return {
    frames,
    accumulator,
    applied,
    get zoom() {
      return zoom;
    },
    setZoom(value: number) {
      zoom = value;
    },
  };
}

describe("wheelZoomFactor", () => {
  test("keeps the pre-rAF sensitivity for a normal mouse notch", () => {
    // Old handler: delta = -deltaY * (deltaMode === 1 ? 0.05 : deltaMode ? 1 : 0.002); factor = 2 ** delta
    expect(wheelZoomFactor(-100, 0, false)).toBe(2 ** 0.2);
    expect(wheelZoomFactor(100, 0, false)).toBe(2 ** -0.2);
    expect(wheelZoomFactor(-1, 0, false)).toBe(2 ** 0.002);
  });

  test("normalises line and page deltaMode to the same kind of factor", () => {
    expect(wheelZoomFactor(-3, 1, false)).toBe(2 ** 0.15);
    expect(wheelZoomFactor(-1, 2, false)).toBe(2 ** 1);
    expect(wheelZoomFactor(1, 2, false)).toBe(2 ** -1);
  });

  test("trackpad pinch ignores deltaMode and uses the pinch sensitivity", () => {
    expect(wheelZoomFactor(-10, 0, true)).toBe(2 ** 0.2);
    expect(wheelZoomFactor(10, 0, true)).toBe(2 ** -0.2);
    expect(wheelZoomFactor(-10, 1, true)).toBe(2 ** 0.2);
  });

  test("zero and non-finite deltas are a no-op", () => {
    expect(wheelZoomFactor(0, 0, false)).toBe(1);
    expect(wheelZoomFactor(Number.NaN, 0, false)).toBe(1);
    expect(wheelZoomFactor(Number.POSITIVE_INFINITY, 0, true)).toBe(1);
  });
});

describe("clampZoomFactor", () => {
  test("leaves a factor inside the bounds untouched", () => {
    expect(clampZoomFactor(1, 2 ** 0.2, 0.1, 8)).toBeCloseTo(2 ** 0.2, 12);
  });

  test("clamps a zoom-in to maxZoom and a zoom-out to minZoom", () => {
    expect(clampZoomFactor(4, 2 ** 20, 0.1, 8)).toBe(2);
    expect(clampZoomFactor(0.2, 2 ** -20, 0.1, 8)).toBe(0.5);
  });

  test("returns 1 when the bounds leave no room", () => {
    expect(clampZoomFactor(8, 2 ** 0.2, 0.1, 8)).toBe(1);
    expect(clampZoomFactor(0.1, 2 ** -0.2, 0.1, 8)).toBe(1);
  });

  test("an overflowed accumulation still clamps to the limit", () => {
    expect(clampZoomFactor(1, Number.POSITIVE_INFINITY, 0.1, 8)).toBe(8);
    expect(clampZoomFactor(1, 0, 0.1, 8)).toBeCloseTo(0.1, 12);
  });
});

describe("createWheelZoomAccumulator", () => {
  test("N wheel events in one tick use exactly one rAF callback and one apply", () => {
    const h = harness();
    const notch = wheelZoomFactor(-100, 0, false);
    // Six wheel events land before the frame renders (high-polling mouse / trackpad burst).
    for (let i = 0; i < 6; i++) h.accumulator.add(notch, { x: 10 + i, y: 20 + i }, `event-${i}`);
    expect(h.frames.requested.length).toBe(1);
    expect(h.applied.length).toBe(0);
    h.frames.runFrame();
    expect(h.applied.length).toBe(1);
    expect(h.applied[0].factor).toBeCloseTo(notch ** 6, 10);
    expect(h.zoom).toBeCloseTo(notch ** 6, 10);
    // The anchor is the last event of the frame, and so is the source event handed to d3.
    expect(h.applied[0].point).toEqual({ x: 15, y: 25 });
    expect(h.applied[0].source).toBe("event-5");
    // Handle is cleared: the next event schedules a new frame rather than reusing the old one.
    h.accumulator.add(notch);
    expect(h.frames.requested.length).toBe(2);
    expect(h.frames.pending()).toBe(1);
  });

  test("a single notch zooms by the same amount as the synchronous handler did", () => {
    const h = harness();
    const expected = 2 ** (-(-100) * 0.002);
    h.accumulator.add(wheelZoomFactor(-100, 0, false), { x: 0, y: 0 }, "wheel");
    h.frames.runFrame();
    expect(h.applied.length).toBe(1);
    expect(h.zoom).toBe(expected);
  });

  test("never applies synchronously — the accumulator only records", () => {
    const h = harness();
    h.accumulator.add(1.5, { x: 1, y: 1 }, "wheel");
    expect(h.zoom).toBe(1);
    expect(h.applied.length).toBe(0);
    expect(h.frames.requested.length).toBe(1);
    h.frames.runFrame();
    expect(h.applied.length).toBe(1);
    expect(h.zoom).toBe(1.5);
  });

  test("flushes against the zoom state at flush time and clamps at maxZoom", () => {
    const h = harness({ zoom: 4, max: 8 });
    h.accumulator.add(2 ** 0.2, { x: 0, y: 0 }, "a");
    h.accumulator.add(2 ** 0.2, { x: 0, y: 0 }, "b");
    // Another operation moved the zoom before the frame flushed.
    h.setZoom(7);
    h.frames.runFrame();
    expect(h.applied.length).toBe(1);
    expect(h.applied[0].factor).toBe(8 / 7);
    expect(h.zoom).toBe(8);
  });

  test("no apply (no render) when the zoom is already at the bound it is pushed against", () => {
    const h = harness({ zoom: 8, max: 8 });
    h.accumulator.add(2 ** 0.2, { x: 0, y: 0 }, "wheel");
    h.frames.runFrame();
    expect(h.applied.length).toBe(0);
    // and the accumulator is reset, so the next frame starts clean
    h.setZoom(4);
    h.accumulator.add(2, { x: 0, y: 0 }, "wheel");
    h.frames.runFrame();
    expect(h.applied.length).toBe(1);
    expect(h.zoom).toBe(8);
  });

  test("no-op and cancelling events schedule nothing", () => {
    const h = harness();
    h.accumulator.add(1, { x: 0, y: 0 });
    h.accumulator.add(Number.NaN);
    h.accumulator.add(0);
    h.accumulator.add(-2);
    expect(h.frames.requested.length).toBe(0);
    h.accumulator.add(2);
    h.accumulator.add(0.5);
    expect(h.frames.requested.length).toBe(1);
    h.frames.runFrame();
    expect(h.applied.length).toBe(0);
    expect(h.zoom).toBe(1);
  });

  test("keeps the previous anchor when a later event has no point", () => {
    const h = harness();
    h.accumulator.add(1.1, { x: 5, y: 6 }, "with-point");
    h.accumulator.add(1.1, undefined, "no-point");
    h.frames.runFrame();
    expect(h.applied.length).toBe(1);
    expect(h.applied[0].point).toEqual({ x: 5, y: 6 });
    expect(h.applied[0].source).toBe("no-point");
  });

  test("dispose cancels the pending frame and drops it", () => {
    const h = harness();
    h.accumulator.add(1.5, { x: 0, y: 0 }, "wheel");
    const handle = h.frames.requested[0];
    h.accumulator.dispose();
    expect(h.frames.cancelled).toEqual([handle]);
    expect(h.frames.pending()).toBe(0);
    // A callback that was already dispatched by the browser must not apply either.
    h.frames.runFrame();
    expect(h.applied.length).toBe(0);
    h.accumulator.add(1.5, { x: 0, y: 0 }, "wheel");
    expect(h.frames.requested.length).toBe(1);
    h.frames.runFrame();
    expect(h.applied.length).toBe(0);
    expect(h.zoom).toBe(1);
  });

  test("dispose with no pending frame does not cancel anything", () => {
    const h = harness();
    h.accumulator.add(1.5, { x: 0, y: 0 });
    h.frames.runFrame();
    h.accumulator.dispose();
    expect(h.frames.cancelled.length).toBe(0);
  });
});
