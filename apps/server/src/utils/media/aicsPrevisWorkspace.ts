import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  AicsClient,
  ControlPlaneError,
  type PrevisBlockoutImportResult,
  type PrevisBlockoutImportRow,
  type PrevisView,
} from "../../../../../aics/api-client.ts";
import { resolveSaasMode } from "../../../../../aics/saas.ts";
import { resolveAicsProject } from "./aicsCanvas.ts";
import { planEpisodes, type EpisodePlan, type PlanBeat, type PlanShot } from "./aicsEpisodePlan.ts";

/**
 * The per-episode previs workspace: the studio's director slate for one episode PLUS the mount
 * table that ties each of its scenes to the workspace's 3D previs scene.
 *
 * The studio stays the authority for the slate (needs, refs, shot rows, blockout imports); the
 * workspace only contributes the 3D document itself — `assets/<nodeId>/scene.json`, which the
 * trumanMap node owns. The link between the two is the desk's blockout import: its `sceneKey`
 * names the folder under `assets/` the scene lives in (`assets/<nodeId>/blockout/EP16-SC18` →
 * nodeId = the first segment after `assets/`). A scene the desk has never imported (or whose
 * import points at a scene another workspace holds) is still found through its own
 * `source.blockouts[]` (written by the Load-episode cut), so the page can always offer to load
 * or re-cut it.
 */

export function aicsStudioClient(authorization: string): AicsClient {
  const saas = resolveSaasMode(process.env);
  if (!saas.enabled || !saas.apiUrl) {
    throw Object.assign(new Error("AICS_API_URL is required for the canvas gateway"), { status: 503 });
  }
  return new AicsClient({ baseUrl: saas.apiUrl, authorization });
}

/** The bits of a workspace scene document this module reads (never the objects' payloads). */
interface WorkspaceSceneSource {
  episode?: number;
  title?: string;
  loadedAt?: string;
  takeCut?: { shots?: number; seconds?: number; cameras?: unknown[] };
  blockouts?: Array<{ sceneId?: string; sceneHeading?: string; sceneKey?: string; shots?: number; seconds?: number }>;
}

interface WorkspaceSceneDoc {
  source?: WorkspaceSceneSource;
  objects?: unknown[];
  cameras?: unknown[];
}

interface CachedScene {
  mtimeMs: number;
  size: number;
  doc: WorkspaceSceneDoc;
}

// The scene documents are megabytes (mesh payloads ride in objects); a page load reads a handful of
// them, so keep the parsed head by mtime and re-read only when the file changes.
const sceneCache = new Map<string, CachedScene>();

function readSceneDoc(path: string): WorkspaceSceneDoc | null {
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(path);
  } catch {
    return null;
  }
  const cached = sceneCache.get(path);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.doc;
  try {
    const doc = JSON.parse(readFileSync(path, "utf8")) as WorkspaceSceneDoc;
    sceneCache.set(path, { mtimeMs: stat.mtimeMs, size: stat.size, doc });
    return doc;
  } catch {
    return null;
  }
}

/** `assets/<nodeId>/blockout/EP16-SC18` → `<nodeId>`; anything else → null. */
export function sceneNodeId(sceneKey: string | null | undefined): string | null {
  if (typeof sceneKey !== "string") return null;
  const match = /^assets\/([A-Za-z0-9_.-]+)(?:\/|$)/.exec(sceneKey.trim());
  return match ? match[1]! : null;
}

/** The workspace-relative folder of a scene's 3D document (`assets/<nodeId>`), when it exists. */
interface WorkspaceScene {
  nodeId: string;
  sceneKey: string;
  doc: WorkspaceSceneDoc;
}

/** Every readable scene document under `<workspace>/assets/<nodeId>/scene.json`. */
function listWorkspaceScenes(directory: string): WorkspaceScene[] {
  const assetsDirectory = join(directory, "assets");
  let names: string[];
  try {
    names = readdirSync(assetsDirectory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^[A-Za-z0-9_.-]+$/.test(entry.name))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
  const scenes: WorkspaceScene[] = [];
  for (const name of names) {
    const doc = readSceneDoc(join(assetsDirectory, name, "scene.json"));
    if (doc) scenes.push({ nodeId: name, sceneKey: `assets/${name}`, doc });
  }
  return scenes;
}

export interface PrevisSceneMount {
  sceneId: string;
  sceneHeading: string;
  /** shots of the episode slate in this scene */
  shots: number;
  /** seconds of the episode slate in this scene */
  seconds: number;
  /** the desk's blockout import for this scene (null → never imported / import cleaned) */
  imported: { sceneKey: string; shots: number; seconds: number; docSha256: string; cameras: number | null } | null;
  /** the trumanMap node id (= the folder under assets/) that holds this scene's 3D document */
  nodeId: string | null;
  /** workspace-relative scene path (`assets/<nodeId>/scene.json`) — what the node's trumanMapPath holds */
  scenePath: string | null;
  /** where the scene's derived blockout document lives for this episode (what the auto-import posts) */
  blockoutSceneKey: string | null;
  /** the scene document is readable in this workspace */
  exists: boolean;
  /** the episode the 3D scene was loaded from (`scene.source.episode`); null when it has no studio source */
  sourceEpisode: number | null;
  sourceTitle: string | null;
  sourceLoadedAt: string | null;
  /** the 3D scene's take grid, when the Load-episode cut stamped it */
  takeCutShots: number | null;
  objects: number | null;
  cameras: number | null;
}

export interface PrevisWorkspaceView extends PrevisView {
  project: { id: string; title: string };
  /** one entry per episode scene, in slate order — the 3D mount table */
  scenes: PrevisSceneMount[];
  fetchedAt: string;
}

function episodeBlockoutFolder(episode: number, sceneId: string): string {
  // episodeTakes.ts names the derived per-scene folder EP<episode>-<sceneId> (no zero padding).
  const safe = sceneId.replace(/[^A-Za-z0-9_.-]/g, "");
  return `EP${episode}-${safe}`;
}

function mountFor(
  directory: string,
  episode: number,
  sceneId: string,
  sceneHeading: string,
  shots: number,
  seconds: number,
  imports: PrevisBlockoutImportRow[],
  workspaceScenes: WorkspaceScene[],
): PrevisSceneMount {
  const importRow = (imports ?? []).find((row) => row.sceneId === sceneId) ?? null;
  let scene: WorkspaceScene | undefined;
  const importedNodeId = importRow ? sceneNodeId(importRow.sceneKey) : null;
  if (importedNodeId) {
    const directPath = join(directory, "assets", importedNodeId, "scene.json");
    if (existsSync(directPath)) {
      const doc = readSceneDoc(directPath);
      if (doc) scene = { nodeId: importedNodeId, sceneKey: `assets/${importedNodeId}`, doc };
    }
  }
  if (!scene) {
    // The desk's import can point at a folder another workspace holds (or a scene since deleted):
    // fall back to the workspace's own scene that was loaded for this episode and names this scene.
    scene = workspaceScenes.find((candidate) => {
      const source = candidate.doc.source;
      if (!source || Number(source.episode) !== episode) return false;
      return (source.blockouts ?? []).some((blockout) => blockout.sceneId === sceneId);
    });
  }
  const source = scene?.doc.source;
  const blockout = (source?.blockouts ?? []).find((entry) => entry.sceneId === sceneId);
  const blockoutSceneKey = blockout?.sceneKey
    ?? (scene ? `${scene.sceneKey}/blockout/${episodeBlockoutFolder(episode, sceneId)}` : null);
  return {
    sceneId,
    sceneHeading,
    shots,
    seconds,
    imported: importRow
      ? { sceneKey: importRow.sceneKey, shots: importRow.shots, seconds: importRow.seconds, docSha256: importRow.docSha256, cameras: importRow.cameras ?? null }
      : null,
    nodeId: scene?.nodeId ?? null,
    scenePath: scene ? `${scene.sceneKey}/scene.json` : null,
    blockoutSceneKey,
    exists: !!scene,
    sourceEpisode: source && Number.isFinite(Number(source.episode)) ? Number(source.episode) : null,
    sourceTitle: source?.title ?? null,
    sourceLoadedAt: source?.loadedAt ?? null,
    takeCutShots: source?.takeCut && Number.isFinite(Number(source.takeCut.shots)) ? Number(source.takeCut.shots) : null,
    objects: scene?.doc.objects ? scene.doc.objects.length : null,
    cameras: scene?.doc.cameras ? scene.doc.cameras.length : null,
  };
}

/**
 * GET /api/ai/aics/previs?directory=…&episode=16 — the studio slate for one episode plus the
 * workspace mount table (which 3D scene each scene of the episode is, and whether it was loaded
 * for this episode). Read-only.
 */
export async function getAicsPrevisView(
  directory: string,
  episode: number,
  authorization: string,
): Promise<PrevisWorkspaceView> {
  if (!Number.isSafeInteger(episode) || episode < 1 || episode > 500) {
    throw Object.assign(new Error("episode must be an episode number (EP16 = 16)"), { status: 400, code: "invalid_episode" });
  }
  const client = aicsStudioClient(authorization);
  const { projectId, title } = await resolveAicsProject(directory, authorization);
  const view = await client.getPrevis(projectId, episode);
  const workspaceScenes = listWorkspaceScenes(directory);
  const imports = view.blockout?.imports ?? [];
  const scenes: PrevisSceneMount[] = [];
  for (const shot of view.shots ?? []) {
    const sceneId = String(shot.sceneId ?? "");
    if (!sceneId || scenes.some((scene) => scene.sceneId === sceneId)) continue;
    const own = (view.shots ?? []).filter((item) => String(item.sceneId ?? "") === sceneId);
    scenes.push(
      mountFor(
        directory,
        episode,
        sceneId,
        String(shot.sceneHeading ?? own[0]?.sceneHeading ?? ""),
        own.length,
        own.reduce((sum, item) => sum + Number(item.duration ?? 0), 0),
        imports,
        workspaceScenes,
      ),
    );
  }
  return { ...view, project: { id: projectId, title }, scenes, fetchedAt: new Date().toISOString() };
}

export interface PrevisEpisodePlanEntry {
  index: number;
  id: string;
  /** The authored marker's title, when the script named its episodes. */
  title?: string;
  shots: number;
  /** whole seconds, as the picker prints them */
  duration: number;
  beats: number;
  hook: string;
  cliffhanger: string;
  weakBreak: boolean;
}

export interface PrevisEpisodePlan extends Pick<EpisodePlan, "schemaVersion" | "format" | "totals"> {
  project: { id: string; title: string };
  targetSeconds: number;
  episodes: PrevisEpisodePlanEntry[];
}

/**
 * GET /api/ai/aics/episode-plan?directory=… — the episode picker's list: the studio's own episode
 * cut of the stored script.v1 (planEpisodes, same numbers as the Script hub and previs desk), read
 * through the studio's /script + /projects/:id reads.
 */
export async function getAicsEpisodePlan(directory: string, authorization: string): Promise<PrevisEpisodePlan> {
  const client = aicsStudioClient(authorization);
  const { projectId, title } = await resolveAicsProject(directory, authorization);
  const [contract, project] = await Promise.all([client.getScript(projectId), client.getProject(projectId)]);
  const targetSeconds = Number(project.target_seconds) || 90;
  const beats = (contract.beats ?? []).filter(
    (beat): beat is PlanBeat => !!beat && typeof beat === "object" && typeof beat.id === "string" && !beat.deleted,
  );
  const shots: PlanShot[] = (contract.shots ?? []).flatMap((shot) => {
    const candidate = shot as { beatIds?: unknown; duration?: unknown } | null;
    if (!candidate || !Array.isArray(candidate.beatIds) || candidate.beatIds.length === 0) return [];
    const duration = Number(candidate.duration);
    if (!Number.isFinite(duration) || duration <= 0) return [];
    return [{ beatIds: candidate.beatIds.map(String), duration }];
  });
  const scenes = (contract.scenes ?? []) as Array<{ id?: string; location?: string }>;
  const episodes = (contract.episodes ?? []) as Array<{ number?: number; title?: string; firstBeatId: string }>;
  const plan = planEpisodes(beats, shots, { targetSeconds, scenes, episodes });
  return {
    schemaVersion: plan.schemaVersion,
    format: plan.format,
    totals: plan.totals,
    project: { id: projectId, title },
    targetSeconds,
    episodes: plan.episodes.map((entry) => ({
      index: entry.index,
      id: entry.id,
      ...(entry.title ? { title: entry.title } : {}),
      shots: entry.shots,
      duration: Math.round(entry.duration),
      beats: entry.beats,
      hook: entry.hook,
      cliffhanger: entry.cliffhanger,
      weakBreak: entry.weakBreak,
    })),
  };
}

/** The studio media path of one previs still (the browser <img> cannot carry the workspace token). */
export function previsStillPath(projectId: string, episode: number, shotId: string): string {
  return `/v1/projects/${projectId}/previs/still/${encodeURIComponent(shotId)}.png?episode=${episode}`;
}

/**
 * The studio media path of one sheet view: `/characters/:cid/sheet/views/<role>` for a character,
 * `/assets/:aid/sheet/views/<role>` for a location (plate.master). `w` asks the studio for a
 * thumbnail — the studio builds only 96/320/640/1280 px copies and refuses anything else (422
 * bad_width), so the rail's 4-up cards ask for 320.
 */
export function previsSheetViewPath(
  projectId: string,
  kind: "character" | "location",
  recordId: string,
  role: string,
  width = 320,
): string {
  const segment = kind === "character" ? "characters" : "assets";
  return `/v1/projects/${projectId}/${segment}/${encodeURIComponent(recordId)}/sheet/views/${encodeURIComponent(role)}?w=${width}`;
}

/** Read one studio media path with the forwarded token; returns the bytes and their content type. */
export async function aicsStudioMedia(
  authorization: string,
  path: string,
): Promise<{ contentType: string; bytes: Uint8Array }> {
  return aicsStudioClient(authorization).getMedia(path);
}

export interface PrevisBlockoutImportRequest {
  episode: number;
  sceneId: string;
  sceneKey: string;
}

export interface PrevisBlockoutImportOutcome extends PrevisBlockoutImportResult {
  projectId: string;
}

/**
 * POST /api/ai/aics/previs-blockout-import — fire the studio's blockout import for one scene of one
 * episode (what the 3D studio calls after it saves a scene that was loaded from an episode).
 * Idempotent: the desk upserts the scene's import row and rewrites its takes' blockout rows.
 * A scene whose 3D program no longer has one shot per take answers 409 `shot_count_mismatch` — the
 * caller surfaces that as the drift chip, never as a crash.
 */
export async function importAicsPrevisBlockout(
  directory: string,
  input: PrevisBlockoutImportRequest,
  authorization: string,
): Promise<PrevisBlockoutImportOutcome> {
  if (!Number.isSafeInteger(input.episode) || input.episode < 1 || input.episode > 500) {
    throw Object.assign(new Error("episode must be an episode number (EP16 = 16)"), { status: 400, code: "invalid_episode" });
  }
  if (typeof input.sceneId !== "string" || !/^[A-Za-z0-9_.-]{1,40}$/.test(input.sceneId)) {
    throw Object.assign(new Error("sceneId is required (e.g. SC18)"), { status: 400, code: "invalid_scene_id" });
  }
  if (typeof input.sceneKey !== "string" || input.sceneKey.length > 120 || input.sceneKey.split("/").includes("..")
    || !/^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*$/.test(input.sceneKey)) {
    throw Object.assign(new Error("sceneKey must be a workspace-relative folder (e.g. assets/<node>/blockout/EP16-SC18)"), { status: 400, code: "invalid_scene_key" });
  }
  const client = aicsStudioClient(authorization);
  const { projectId } = await resolveAicsProject(directory, authorization);
  try {
    const result = await client.importPrevisBlockout(projectId, input);
    return { ...result, projectId };
  } catch (error) {
    if (error instanceof ControlPlaneError) {
      // Carry the studio's refusal code and status through unchanged (409 shot_count_mismatch → the
      // drift chip; 404 blockout_scene_not_found → the page names the folder).
      throw Object.assign(new Error(error.message), { status: error.status, code: error.code });
    }
    throw error;
  }
}
