/**
 * Authenticated SSE over fetch (ADR-0002; OPERATOR-DECISIONS.v1 H1).
 *
 * `new EventSource(url)` cannot attach an Authorization header — the browser API has no way to set
 * one — so every EventSource call site in SaaS mode hit the fork's /api middleware bare and got a
 * 401. This helper opens the event stream with `fetch`, sets the workspace bearer on the same-origin
 * /api request, and parses the SSE frames off the response body (`data:`, named `event:`, comments
 * ignored). It exposes the small EventSource surface the call sites use (`onopen`, `onmessage`,
 * `addEventListener(name)`, `onerror`, `readyState`, `close`).
 *
 * On stream end or transport error it fires `onerror` once instead of reconnecting itself: both
 * call sites already own their retry policy (providerBilling backs off, ffmpegEvents retries on
 * online/focus).
 *
 * Dependency-free so the web bundle and the gate check import the same file.
 */
import { workspaceAuthorizationFor } from "./browser-auth.ts";

export const EVENT_STREAM_CONNECTING = 0;
export const EVENT_STREAM_OPEN = 1;
export const EVENT_STREAM_CLOSED = 2;

export interface SseEvent {
  event: string;
  data: string;
}

/**
 * Split complete SSE frames out of `buffer`. A frame ends at a blank line; `event:` defaults to
 * `message`, multiple `data:` lines join with `\n`, comment lines (`:`) are ignored. The unfinished
 * tail is returned as `rest` so the caller can append the next chunk.
 */
export function parseSseBuffer(buffer: string): { frames: SseEvent[]; rest: string } {
  const frames: SseEvent[] = [];
  let rest = buffer;
  for (;;) {
    const match = /\r?\n\r?\n/.exec(rest);
    if (!match || match.index === undefined) break;
    const raw = rest.slice(0, match.index);
    rest = rest.slice(match.index + match[0].length);
    const event = parseSseFrame(raw);
    if (event) frames.push(event);
  }
  return { frames, rest };
}

function parseSseFrame(raw: string): SseEvent | null {
  let event = "message";
  const data: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (line === "" || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }
  if (data.length === 0) return null;
  return { event, data: data.join("\n") };
}

export interface AicsEventStream {
  readyState: number;
  onopen: (() => void) | null;
  onmessage: ((event: { data: string }) => void) | null;
  onerror: (() => void) | null;
  addEventListener(type: string, listener: (event: { data: string }) => void): void;
  removeEventListener(type: string, listener: (event: { data: string }) => void): void;
  close(): void;
}

export interface AicsEventStreamOptions {
  /** `Bearer <token>` or "" — read once when the stream opens. */
  getAuthorization: () => string;
  /** The page's origin so the bearer is only attached to same-origin /api requests. */
  pageOrigin?: string;
  /** Defaults to globalThis.fetch. */
  fetchImpl?: (input: string, init?: { method?: string; headers?: Record<string, string>; cache?: string }) => Promise<any>;
}

export function openAicsEventStream(url: string, options: AicsEventStreamOptions): AicsEventStream {
  const listeners = new Map<string, Set<(event: { data: string }) => void>>();
  const headers: Record<string, string> = { Accept: "text/event-stream", "Cache-Control": "no-cache" };
  const authorization = workspaceAuthorizationFor(url, {
    pageOrigin: options.pageOrigin ?? "",
    authorization: options.getAuthorization(),
    headers,
  });
  if (authorization) headers.Authorization = authorization;

  let closed = false;
  let readerCancel: (() => void) | undefined;

  const stream: AicsEventStream = {
    readyState: EVENT_STREAM_CONNECTING,
    onopen: null,
    onmessage: null,
    onerror: null,
    addEventListener(type, listener) {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    close() {
      if (closed) return;
      closed = true;
      stream.readyState = EVENT_STREAM_CLOSED;
      try {
        readerCancel?.();
      } catch {
        /* reader already gone */
      }
    },
  };

  const fail = () => {
    if (closed || stream.readyState === EVENT_STREAM_CLOSED) return;
    stream.readyState = EVENT_STREAM_CLOSED;
    stream.onerror?.();
  };

  const dispatch = (frame: SseEvent) => {
    if (closed) return;
    const event = { data: frame.data };
    if (frame.event === "message") stream.onmessage?.(event);
    for (const listener of [...(listeners.get(frame.event) ?? [])]) {
      if (!closed) listener(event);
    }
  };

  const fetchImpl =
    options.fetchImpl ??
    ((input: string, init?: { method?: string; headers?: Record<string, string>; cache?: string }) =>
      (globalThis as unknown as { fetch: (input: string, init?: unknown) => Promise<any> }).fetch(input, init));

  void (async () => {
    let response: any;
    try {
      response = await fetchImpl(url, { method: "GET", headers, cache: "no-store" });
    } catch {
      fail();
      return;
    }
    if (closed) return;
    if (!response?.ok || !response?.body || typeof response.body.getReader !== "function") {
      fail();
      return;
    }
    stream.readyState = EVENT_STREAM_OPEN;
    stream.onopen?.();
    const reader = response.body.getReader();
    readerCancel = () => reader.cancel();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (closed) return;
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parsed = parseSseBuffer(buffer);
        buffer = parsed.rest;
        for (const frame of parsed.frames) dispatch(frame);
      }
      fail();
    } catch {
      fail();
    }
  })();

  return stream;
}
