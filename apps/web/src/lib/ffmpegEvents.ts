import { onScopeDispose, ref, shallowRef } from "vue";
import { openAicsEventStream, EVENT_STREAM_OPEN, type AicsEventStream } from "../../../../aics/event-stream.ts";
import { aicsAuthorizationHeader } from "@/lib/aicsWorkspaceToken";

export type DownloadState = { phase: "idle" | "downloading" | "verifying" | "installing" | "completed" | "error" | "cancelled"; file?: string; received: number; total?: number; error?: string };
export const ffmpegProgress = shallowRef<DownloadState>();
export const ffmpegDisconnected = ref(false);
let events: AicsEventStream | undefined;
let required: (() => void) | undefined;

export function connectFfmpegEvents() {
  if (events || !required) return;
  // EventSource cannot send the workspace bearer (SaaS mode, TOONFLOW_AUTH=disabled); the fetch+stream
  // helper opens the same SSE endpoint with Authorization attached.
  const source = events = openAicsEventStream("/api/ffmpeg/events", {
    getAuthorization: aicsAuthorizationHeader,
    pageOrigin: location.origin,
  });
  source.onopen = () => { ffmpegDisconnected.value = false; };
  source.onmessage = event => { if (JSON.parse(event.data)?.type === "required") required?.(); };
  source.addEventListener("progress", event => { ffmpegProgress.value = JSON.parse(event.data); });
  source.onerror = () => {
    source.close();
    if (source !== events) return;
    events = undefined;
    ffmpegDisconnected.value = true;
  };
}

export function useFfmpegRequired(listener: () => void) {
  required = listener;
  function handleRequired(event: Event) {
    event.preventDefault();
    if (events?.readyState !== EVENT_STREAM_OPEN) listener();
  }
  window.addEventListener("mymypanda:ffmpeg-required", handleRequired);
  connectFfmpegEvents();
  window.addEventListener("online", connectFfmpegEvents);
  window.addEventListener("focus", connectFfmpegEvents);
  onScopeDispose(() => {
    window.removeEventListener("mymypanda:ffmpeg-required", handleRequired);
    window.removeEventListener("online", connectFfmpegEvents);
    window.removeEventListener("focus", connectFfmpegEvents);
    events?.close();
    required = undefined;
    events = undefined;
    ffmpegProgress.value = undefined;
  });
}
