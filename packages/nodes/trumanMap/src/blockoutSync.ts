import type { SceneEpisodeSource } from "./studioEpisode";

/**
 * Auto blockout import (previs workspace):
 *
 * A scene that was loaded from a studio episode carries `scene.source.episode` and the derived
 * per-scene blockout documents the take cut wrote (`scene.source.blockouts[]`, e.g.
 * `assets/<nodeId>/blockout/EP16-SC18`). When the 3D studio saves or closes such a scene, the
 * previs desk's copy of the episode shot grid is stale until the desk imports the new document —
 * so the save path fires the studio's blockout import for each scene through the SaaS fork proxy
 * (`POST /api/ai/aics/previs-blockout-import?directory=…`), which forwards the workspace token to
 * the studio's `POST /v1/projects/:id/previs/blockout/import`.
 *
 * Rules:
 *   - idempotent: the desk upserts the scene's import row, so a plain save re-imports safely;
 *   - never blocks the save or the close: callers fire it without awaiting, and a refusal only
 *     changes the reported state;
 *   - a 409 `shot_count_mismatch` is the DRIFT signal (the 3D program no longer has one shot per
 *     take) — the workspace shows "3D timeline out of date — re-cut" instead of an error;
 *   - standalone / multiTenant forks have no studio routes mounted (404) → `unavailable`, silent.
 */

export const BLOCKOUT_IMPORT_API = "/api/ai/aics/previs-blockout-import";
/** Window event name the 3D studio dispatches whenever its blockout sync state changes. */
export const BLOCKOUT_SYNC_EVENT = "mymypanda:trumanmap-blockout-sync";

export type BlockoutSceneResult = {
  sceneId: string;
  sceneKey: string;
  /** synced = the desk took the document; drift = 409 shot_count_mismatch; failed = anything else */
  state: "synced" | "drift" | "failed";
  shots?: number;
  seconds?: number;
  message?: string;
};

export type BlockoutSyncState = {
  state: "idle" | "syncing" | "synced" | "drift" | "failed" | "unavailable" | "no_blockouts";
  at: string;
  message: string;
  scenes: BlockoutSceneResult[];
};

export type BlockoutSyncTarget = { sceneId: string; sceneKey: string };

/** The blockout documents to import for an episode-sourced scene, in scene order. */
export function blockoutSyncTargets(source: Pick<SceneEpisodeSource, "blockouts"> | null | undefined): BlockoutSyncTarget[] {
  const targets: BlockoutSyncTarget[] = [];
  for (const blockout of source?.blockouts ?? []) {
    const sceneId = String(blockout?.sceneId ?? "").trim();
    const sceneKey = String(blockout?.sceneKey ?? "").trim();
    if (!sceneId || !sceneKey) continue;
    if (targets.some((target) => target.sceneId === sceneId)) continue;
    targets.push({ sceneId, sceneKey });
  }
  return targets;
}

/** Reduce the per-scene results into the one state the workspace's drift chip reads. */
export function summarizeBlockoutSync(scenes: BlockoutSceneResult[], at: string = new Date().toISOString()): BlockoutSyncState {
  const drift = scenes.find((scene) => scene.state === "drift");
  const failed = scenes.find((scene) => scene.state === "failed");
  const synced = scenes.filter((scene) => scene.state === "synced");
  if (drift) {
    return { state: "drift", at, message: drift.message || "3D timeline out of date — re-cut", scenes };
  }
  if (failed) return { state: "failed", at, message: failed.message || "blockout import failed", scenes };
  if (synced.length) {
    const shots = synced.reduce((sum, scene) => sum + (scene.shots ?? 0), 0);
    const seconds = synced.reduce((sum, scene) => sum + (scene.seconds ?? 0), 0);
    return { state: "synced", at, message: `blockout import synced · ${shots} shots · ${Math.round(seconds)}s`, scenes };
  }
  return { state: "idle", at, message: "", scenes };
}

interface ImportPayload {
  data?: { shots?: number; blockoutSeconds?: number; sceneId?: string; warning?: string | null; code?: string };
  message?: string;
  error?: string;
}

/** Tolerant payload reader: the fork's error envelope carries `data.code` (e.g. shot_count_mismatch). */
function refusalCode(payload: ImportPayload | null): string | undefined {
  const code = payload?.data?.code;
  if (typeof code === "string" && code) return code;
  if (typeof payload?.error === "string" && payload.error) return payload.error;
  return undefined;
}

/**
 * Fire the studio's blockout import for every scene document of an episode-sourced scene.
 * Never throws: returns the aggregate state (the caller publishes it, the save path ignores it).
 */
export async function syncEpisodeBlockout(input: {
  directory: string;
  episode: number;
  targets: BlockoutSyncTarget[];
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<BlockoutSyncState> {
  const at = new Date().toISOString();
  const targets = input.targets;
  if (!input.directory || !Number.isFinite(input.episode) || input.episode < 1 || targets.length === 0) {
    return { state: "no_blockouts", at, message: "no episode blockout documents to import", scenes: [] };
  }
  const doFetch = input.fetchImpl ?? fetch;
  const scenes: BlockoutSceneResult[] = [];
  let unavailable = false;
  for (const target of targets) {
    const query = new URLSearchParams({ directory: input.directory });
    try {
      const response = await doFetch(`${BLOCKOUT_IMPORT_API}?${query.toString()}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ episode: input.episode, sceneId: target.sceneId, sceneKey: target.sceneKey }),
        signal: input.signal,
      });
      const payload = (await response.json().catch(() => null)) as ImportPayload | null;
      if (response.status === 404 || response.status === 405) {
        unavailable = true;
        break;
      }
      if (response.ok) {
        scenes.push({
          sceneId: target.sceneId,
          sceneKey: target.sceneKey,
          state: "synced",
          shots: Number(payload?.data?.shots) || undefined,
          seconds: Number(payload?.data?.blockoutSeconds) || undefined,
          ...(payload?.data?.warning ? { message: payload.data.warning } : {}),
        });
        continue;
      }
      const code = refusalCode(payload);
      const message = payload?.message || `HTTP ${response.status}`;
      if (response.status === 409 && code === "shot_count_mismatch") {
        scenes.push({ sceneId: target.sceneId, sceneKey: target.sceneKey, state: "drift", message });
        continue;
      }
      scenes.push({ sceneId: target.sceneId, sceneKey: target.sceneKey, state: "failed", message });
    } catch (error) {
      if (input.signal?.aborted) {
        scenes.push({ sceneId: target.sceneId, sceneKey: target.sceneKey, state: "failed", message: "blockout import cancelled" });
        continue;
      }
      scenes.push({
        sceneId: target.sceneId,
        sceneKey: target.sceneKey,
        state: "failed",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  if (unavailable) {
    return { state: "unavailable", at, message: "this build has no studio blockout route (standalone mode)", scenes };
  }
  return summarizeBlockoutSync(scenes, at);
}

/** Publish the sync state where the previs workspace (same window, different component tree) reads it. */
export function publishBlockoutSync(state: BlockoutSyncState): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new CustomEvent(BLOCKOUT_SYNC_EVENT, { detail: state }));
  } catch {
    /* a page without CustomEvent ignores the notification; the state is also on editorState */
  }
}
