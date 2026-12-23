/**
 * studioEpisode — the studio's episode record behind the 3D previs studio's "Load episode…" flow.
 *
 * The trumanMap Blockout Previs node used to receive a script only as text (an upstream STRING, the
 * paste-script popover, the chat agent). This module is the other input: the studio keeps one record
 * per episode — the script text, the cast (each character's approved master sheet + revision) and
 * the places (each location's master plate + revision) — and the fork's `/api/ai/aics/previs-episode`
 * proxy serves it for the bound studio project, thumbnails inlined.
 *
 * The scene stores only WHICH episode it was loaded from (SceneDocument.episode); the manifest itself
 * is always re-read from the studio record, never reconstructed from the scene.
 */
import { matchSetTemplate, sceneTemplateMatch, type SetTemplate } from "./setTemplates";

/** The fork's episode manifest route (mounted only in SaaS mode: the fork must have a studio behind it). */
export const STUDIO_EPISODE_API = "/api/ai/aics/previs-episode";

export interface StudioEpisodeSheet {
  role: string;
  key: string;
  sha256: string;
  revision: string;
  approvedAt: string | null;
}

export interface StudioEpisodeEntry {
  id: string | null;
  kind: "character" | "location";
  name: string;
  label: string;
  state: "approved" | "draft" | "none";
  rev: string | null;
  sheetKey: string | null;
  plateKey: string | null;
  plateRev: string | null;
  sheet: StudioEpisodeSheet | null;
  thumbPath: string | null;
  thumb: string | null;
  thumbError?: string;
}

export interface StudioEpisodeTake {
  /** the episode contract's shot id — the take's stable identity in the scene (S338) */
  shotId: string;
  /** the episode scene the take belongs to (SC18); one scene's takes are contiguous in slate order */
  sceneId: string;
  sceneHeading: string;
  /** 1-based position in the slate; the take grid is laid out in this order */
  ordinal: number;
  /** seconds */
  duration: number;
}

export interface StudioEpisodeManifest {
  projectId: string;
  projectTitle: string;
  episode: { number: number; id: string; title: string; duration: number; shots: number; scenes: string[]; cast: string[]; locations: string[] };
  aspect: string;
  targetSeconds: number;
  scenes: Array<{ sceneId: string; heading: string }>;
  /** the episode's take grid: one entry per slate shot, in contract (ordinal) order */
  shots: StudioEpisodeTake[];
  script: { text: string; rev: string; chars: number; updatedAt: string | null };
  characters: StudioEpisodeEntry[];
  locations: StudioEpisodeEntry[];
  blockout: { imports: Array<{ sceneId: string; sceneKey: string; shots: number; seconds: number; docSha256: string }> } | null;
  fetchedAt: string;
}

/**
 * scene.source — the studio episode reference the trumanMap scene keeps (design: previs-links.v1
 * "scene.source shape"): which episode, which cast records' sheets and which locations' plates were
 * applied, by studio record id + revision. The manifest itself is never stored here; the "Using
 * EP16 · script · N characters · M locations" chip reads this back and the dialog re-reads the record.
 */
export interface SceneSourceCast {
  /** the script's casing ("MORPHEUS") — the stand-in figure's name in the scene */
  name: string;
  /** the studio character record id (characters.id) */
  recordId: string;
  /** the character sheet revision the figure was loaded against (character_sheets.revision) */
  sheetRevision: string | null;
  /** the sheet state at load time (approved / draft / none) — a draft is loaded but flagged */
  state?: string;
}

export interface SceneSourceLocation {
  /** the script's casing ("NEO'S APARTMENT") */
  name: string;
  /** the studio location record id (project_assets.id) */
  recordId: string;
  /** the location sheet revision the plate was loaded against (location_sheets.revision) */
  plateRevision: string | null;
  /** the set template it was built as (setTemplates id), null when no set matched (plate only) */
  set: string | null;
  state?: string;
}

/** One episode scene's slice of the take grid: how many takes it has and how long they run. */
export interface StudioEpisodeTakeScene {
  sceneId: string;
  sceneHeading: string;
  takes: number;
  seconds: number;
}

/** The take grid grouped by episode scene, in first-appearance (slate) order. */
export function episodeTakeScenes(takes: readonly StudioEpisodeTake[]): StudioEpisodeTakeScene[] {
  const out: StudioEpisodeTakeScene[] = [];
  for (const take of takes) {
    const sceneId = String(take.sceneId || "");
    const scene = out.find(item => item.sceneId === sceneId);
    const seconds = Math.round(Number(take.duration || 0) * 1000) / 1000;
    if (scene) { scene.takes += 1; scene.seconds = Math.round((scene.seconds + seconds) * 1000) / 1000; }
    else out.push({ sceneId, sceneHeading: String(take.sceneHeading || ""), takes: 1, seconds });
  }
  return out;
}

/**
 * The blockout document the take cut wrote for one episode scene — a derived copy the studio's
 * previs desk imports (one camera shot per take of that scene, in take order). The desk reads the
 * folder through the workspace: `sceneKey` is the workspace-relative folder of the derived
 * `scene.json` (`assets/<nodeId>/blockout/EP16-SC18`).
 */
export interface SceneSourceBlockout {
  sceneId: string;
  sceneHeading: string;
  sceneKey: string;
  shots: number;
  seconds: number;
}

export interface SceneEpisodeSource {
  /** the studio project the episode belongs to */
  projectId: string;
  /** the episode number (EP16 = 16) */
  episode: number;
  /** the episode title as the studio held it at load time */
  title?: string;
  /** the script that was applied: the episode's takes, the script revision and its length; null = script skipped */
  script: { takes: number; rev: string | null; chars: number } | null;
  cast: SceneSourceCast[];
  locations: SceneSourceLocation[];
  /** the take cut applied to the program: the take cameras it created (a re-cut replaces exactly these) */
  takeCut?: { cameras: string[]; shots: number; seconds: number } | null;
  /** the per-scene blockout documents written for the studio desk's import */
  blockouts?: SceneSourceBlockout[];
  loadedAt: string;
}

/**
 * Read one episode's studio manifest for a workspace directory.
 *
 * The web app wraps `fetch` so every same-origin `/api` call in SaaS mode carries the workspace
 * token (and refreshes it once); a 404 means this fork has no studio connection at all (standalone /
 * multiTenant mode), which is a different failure from the studio refusing the episode.
 */
export async function fetchStudioEpisode(directory: string, episode: number, signal?: AbortSignal): Promise<StudioEpisodeManifest> {
  const query = new URLSearchParams({ directory, episode: String(episode) });
  const response = await fetch(`${STUDIO_EPISODE_API}?${query.toString()}`, { cache: "no-store", signal });
  const payload = (await response.json().catch(() => null)) as { data?: StudioEpisodeManifest; message?: string; error?: string } | null;
  if (response.status === 404 || response.status === 405) {
    throw Object.assign(new Error("no studio connection"), { code: "studio_unavailable" });
  }
  if (!response.ok || !payload || !payload.data) {
    const detail = payload?.message || payload?.error || `HTTP ${response.status}`;
    throw Object.assign(new Error(String(detail)), { status: response.status, code: "studio_refused" });
  }
  return payload.data;
}

/**
 * The set template a location matches, by the episode's OWN scene heading when one names it
 * ("EXT. CITY STREET - NIGHT" → Modern street) — the same matcher the script-previs uses. A
 * location whose heading matches nothing is a plate-only reference: `undefined`, never a guess.
 */
export function locationSetTemplate(location: Pick<StudioEpisodeEntry, "label" | "name">, scenes: ReadonlyArray<{ sceneId: string; heading: string }>): SetTemplate | undefined {
  const label = location.label || location.name || "";
  const needle = label.toLowerCase().replace(/\s+/g, " ").trim();
  const byHeading = needle
    ? scenes.find((scene) => scene.heading && scene.heading.toLowerCase().replace(/\s+/g, " ").includes(needle))
    : undefined;
  const heading = byHeading?.heading?.trim() || (label ? `INT. ${label}` : "");
  return heading ? matchSetTemplate(heading) : undefined;
}

/** The same match, with the heading + exterior reading the dialog shows beside the template. */
export function locationSetInfo(location: Pick<StudioEpisodeEntry, "label" | "name">, scenes: ReadonlyArray<{ sceneId: string; heading: string }>) {
  const label = location.label || location.name || "";
  const needle = label.toLowerCase().replace(/\s+/g, " ").trim();
  const byHeading = needle ? scenes.find((scene) => scene.heading && scene.heading.toLowerCase().replace(/\s+/g, " ").includes(needle)) : undefined;
  const heading = byHeading?.heading?.trim() || (label ? `INT. ${label}` : "");
  const info = heading ? sceneTemplateMatch(heading) : { template: undefined as SetTemplate | undefined, heading, place: label, exterior: false, interior: false, outdoor: false };
  return { template: info.template, heading, exterior: info.exterior };
}
