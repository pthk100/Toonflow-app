/**
 * Canvas wheel/pinch zoom coalescing.
 *
 * A high-polling mouse or trackpad delivers several wheel/pinch events per display frame. Applying
 * a d3 zoom transform per event re-renders the canvas once per event; instead each event only
 * contributes its multiplicative factor (plus anchor point) to an accumulator and one
 * requestAnimationFrame is scheduled. The frame applies the combined factor once, clamped to the
 * existing zoom bounds, then clears the accumulator and its handle.
 *
 * The math lives here (DOM-free) so the normalisation, clamping and single-frame scheduling can be
 * unit tested — see scripts/checks/wheelZoomAccumulator.test.ts.
 */

export interface ZoomAnchorPoint {
  x: number;
  y: number;
}

/** Sensitivity of the pinch branch (ctrl+wheel / trackpad pinch), per deltaY pixel. */
export const PINCH_ZOOM_SENSITIVITY = 0.02;
/** Sensitivity of the wheel branch, per wheel delta unit for DOM_DELTA_PIXEL. */
export const WHEEL_ZOOM_PIXEL_SENSITIVITY = 0.002;
/** DOM_DELTA_LINE (Firefox, and some mice). */
export const WHEEL_ZOOM_LINE_SENSITIVITY = 0.05;
/** DOM_DELTA_PAGE. */
export const WHEEL_ZOOM_PAGE_SENSITIVITY = 1;

/**
 * Multiplicative zoom factor for one wheel/pinch event — identical to the pre-rAF handler so a
 * single mouse notch zooms by the same amount as before:
 *   - wheel: 2 ** (-deltaY * sensitivity(deltaMode))   (pixel 0.002, line 0.05, page 1)
 *   - pinch: 2 ** (-deltaY * 0.02)
 */
export function wheelZoomFactor(deltaY: number, deltaMode: number, pinching: boolean): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return 1;
  const perUnit = pinching
    ? PINCH_ZOOM_SENSITIVITY
    : deltaMode === 1
      ? WHEEL_ZOOM_LINE_SENSITIVITY
      : deltaMode
        ? WHEEL_ZOOM_PAGE_SENSITIVITY
        : WHEEL_ZOOM_PIXEL_SENSITIVITY;
  return 2 ** (-deltaY * perUnit);
}

/**
 * The factor to actually apply, given the current zoom (read at flush time so the clamp is against
 * the latest transform) and the existing bounds. Returns 1 when the bounds leave no room to move.
 */
export function clampZoomFactor(zoom: number, factor: number, minZoom: number, maxZoom: number): number {
  if (Number.isNaN(factor) || factor < 0) return 1;
  if (!Number.isFinite(zoom) || zoom <= 0 || !Number.isFinite(minZoom) || !Number.isFinite(maxZoom) || maxZoom < minZoom) {
    return Number.isFinite(factor) && factor > 0 ? factor : 1;
  }
  const target = Math.min(maxZoom, Math.max(minZoom, zoom * factor));
  return target / zoom;
}

export interface WheelZoomAccumulatorOptions<TSource = unknown> {
  /** Current zoom scale (d3 transform k), read when the frame flushes. */
  zoom: () => number;
  /** Current zoom limits — [min, max]. */
  bounds: () => readonly [number, number];
  /** Apply one frame's combined factor. `factor` is already clamped; `point` is the last anchor. */
  apply: (factor: number, point: ZoomAnchorPoint | undefined, source: TSource | undefined) => void;
  requestFrame?: (callback: () => void) => number;
  cancelFrame?: (handle: number) => void;
}

export interface WheelZoomAccumulator<TSource = unknown> {
  /** Record one event's factor. Never applies synchronously; schedules one frame if none pending. */
  add: (factor: number, point?: ZoomAnchorPoint, source?: TSource) => void;
  /** Cancel any pending frame and drop the accumulator (component unmount / scope dispose). */
  dispose: () => void;
}

export function createWheelZoomAccumulator<TSource = unknown>(
  options: WheelZoomAccumulatorOptions<TSource>
): WheelZoomAccumulator<TSource> {
  const requestFrame = options.requestFrame ?? ((callback: () => void) => requestAnimationFrame(callback));
  const cancelFrame = options.cancelFrame ?? ((handle: number) => cancelAnimationFrame(handle));
  let handle = 0;
  let pendingFactor = 1;
  let pendingPoint: ZoomAnchorPoint | undefined;
  let pendingSource: TSource | undefined;
  let disposed = false;

  function flush() {
    handle = 0;
    const factor = pendingFactor;
    const point = pendingPoint;
    const source = pendingSource;
    pendingFactor = 1;
    pendingPoint = undefined;
    pendingSource = undefined;
    if (disposed) return;
    const [minZoom, maxZoom] = options.bounds();
    const clamped = clampZoomFactor(options.zoom(), factor, minZoom, maxZoom);
    if (clamped === 1) return;
    options.apply(clamped, point, source);
  }

  return {
    add(factor, point, source) {
      if (disposed) return;
      if (!(factor > 0) || !Number.isFinite(factor) || factor === 1) return;
      pendingFactor *= factor;
      if (point) pendingPoint = point;
      if (source !== undefined) pendingSource = source;
      if (!handle) handle = requestFrame(flush);
    },
    dispose() {
      disposed = true;
      pendingFactor = 1;
      pendingPoint = undefined;
      pendingSource = undefined;
      if (handle) cancelFrame(handle);
      handle = 0;
    },
  };
}
