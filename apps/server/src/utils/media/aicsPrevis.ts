import { AicsClient, type PrevisRef, type PrevisShot, type PrevisView, type ScriptDocument } from "../../../../../aics/api-client.ts";
import { resolveSaasMode } from "../../../../../aics/saas.ts";
import { resolveAicsProject } from "./aicsCanvas.ts";

/**
 * The studio episode manifest for the 3D previs studio (the trumanMap Blockout Previs node).
 *
 * The node has no episode concept of its own: a script only ever reached it as pasted text. This
 * proxy composes the studio's own episode record for the bound project so the 3D studio can load
 * ONE episode — its script text, its cast (each character's approved master sheet + revision + state)
 * and its places (each location's master plate + revision + state) — and show the operator exactly
 * which sheets and plates a scene was built from.
 *
 * No new studio surface: the three reads are the ones the studio's previs desk itself makes
 *   - GET /v1/projects/:id/previs?episode=N   the director's slate (episode, needs, shots with refs,
 *                                                blockout imports) — 422 episode_not_found when the
 *                                                project's episode cut has no such episode;
 *   - GET /v1/projects/:id/script             the stored script.v1 document (beat text per shot);
 *   - GET /v1/projects/:id/records            the stored script revision (sha256).
 * Every call forwards the verified workspace token unchanged (the fork holds no key and no state),
 * and the thumbnails are the studio's own sheet-view routes (`.../sheet/views/<role>?w=320`), inlined
 * here as data URLs because the browser on this origin cannot carry the workspace token to the studio.
 */

export interface PrevisEpisodeSheet {
  /** the master view role the studio cites: pose.front (character) / plate.master (location) */
  role: string;
  /** the object key of the master view in the studio store */
  key: string;
  sha256: string;
  /** the record revision the ref was cited at (a changed sheet is a new revision, not the same ref) */
  revision: string;
  approvedAt: string | null;
}

export interface PrevisEpisodeEntry {
  /** the studio record id (characters.id / project_assets.id); null when the episode names a record that does not exist */
  id: string | null;
  kind: "character" | "location";
  /** the record's stored name (a location is stored as its slug) */
  name: string;
  /** the script's own casing ("NEO", "NEO'S APARTMENT") */
  label: string;
  state: "approved" | "draft" | "none";
  /** the sheet revision on the records read model (null when the record has no sheet row) */
  rev: string | null;
  sheetKey: string | null;
  plateKey: string | null;
  plateRev: string | null;
  sheet: PrevisEpisodeSheet | null;
  /** the studio route that serves the master view (a 320px JPEG thumbnail) */
  thumbPath: string | null;
  /** the thumbnail inlined as a data URL for display on this origin (null when there is no view / it failed) */
  thumb: string | null;
  thumbError?: string;
}

/**
 * One take of the episode's slate (the studio's previs unit): the contract's shot id, the scene it
 * belongs to, its position in the slate and its duration. This is the episode's TAKE GRID — the
 * 3D previs studio cuts the scene's program to it (one camera shot per take, in slate order, each
 * with the take's own duration) so the blockout document its desk imports carries one shot per take.
 */
export interface PrevisEpisodeTake {
  shotId: string;
  sceneId: string;
  sceneHeading: string;
  /** 1-based position in the slate; the take grid is laid out in this order */
  ordinal: number;
  /** seconds */
  duration: number;
}

export interface PrevisEpisodeManifest {
  projectId: string;
  projectTitle: string;
  episode: { number: number; id: string; title: string; duration: number; shots: number; scenes: string[]; cast: string[]; locations: string[] };
  aspect: string;
  targetSeconds: number;
  /** the episode's scenes in slate order, with the heading the studio holds for each */
  scenes: Array<{ sceneId: string; heading: string }>;
  /** the episode's take grid: one entry per slate shot, in contract (ordinal) order */
  shots: PrevisEpisodeTake[];
  script: { text: string; rev: string; chars: number; updatedAt: string | null };
  characters: PrevisEpisodeEntry[];
  locations: PrevisEpisodeEntry[];
  blockout: { imports: Array<{ sceneId: string; sceneKey: string; shots: number; seconds: number; docSha256: string }> } | null;
  fetchedAt: string;
}

function clientFor(authorization: string): AicsClient {
  const saas = resolveSaasMode(process.env);
  if (!saas.enabled || !saas.apiUrl) {
    throw Object.assign(new Error("AICS_API_URL is required for the canvas gateway"), { status: 503 });
  }
  return new AicsClient({ baseUrl: saas.apiUrl, authorization });
}

interface ScriptBeat { id: string; kind?: string; text?: string; speakerTag?: string; cueModifier?: string; deleted?: boolean }
interface ScriptShot { id?: string; beatIds?: string[]; textSpan?: { start?: number; end?: number } }

export interface EpisodeScriptLine { speaker: string | null; text: string }

/**
 * One shot's lines out of the stored script.v1 document — the studio previs desk's own reading
 * (`shotLines` in docs/design/previs.v1.html): the shot's cited beats in order, a take that renders
 * one long beat carrying its `textSpan` slice of that beat, the speaker resolved through
 * `entities[].tag → name` (with the beat's cue modifier, e.g. "(V.O.)", kept beside the name).
 */
export function shotScriptLines(contract: ScriptDocument, shotId: string): EpisodeScriptLine[] {
  const shots = new Map<string, ScriptShot>();
  for (const shot of contract.shots ?? []) if (shot && typeof shot.id === "string") shots.set(shot.id, shot);
  const beats = new Map<string, ScriptBeat>();
  for (const beat of contract.beats ?? []) if (beat && typeof beat.id === "string" && !beat.deleted) beats.set(beat.id, beat as ScriptBeat);
  const entities = new Map<string, string>();
  for (const entity of contract.entities ?? []) if (entity && typeof entity.tag === "string" && entity.name) entities.set(entity.tag, String(entity.name));
  const shot = shots.get(shotId);
  if (!shot) return [];
  const one = (shot.beatIds ?? []).length === 1;
  const lines: EpisodeScriptLine[] = [];
  for (const id of shot.beatIds ?? []) {
    const beat = beats.get(id);
    if (!beat) continue;
    let raw = String(beat.text ?? "");
    if (one && shot.textSpan && Number.isInteger(shot.textSpan.start) && Number.isInteger(shot.textSpan.end)) {
      raw = raw.slice(shot.textSpan.start as number, shot.textSpan.end as number);
    }
    const text = raw.replace(/\s+/g, " ").trim();
    if (!text) continue;
    if (beat.kind === "dialogue" && beat.speakerTag) {
      const base = entities.get(beat.speakerTag) || String(beat.speakerTag).replace(/^@/, "").replace(/[_-]+/g, " ").trim().toUpperCase();
      const cue = typeof beat.cueModifier === "string" && beat.cueModifier.trim() ? ` ${beat.cueModifier.trim()}` : "";
      lines.push({ speaker: `${base}${cue}`, text });
    } else {
      lines.push({ speaker: null, text });
    }
  }
  return lines;
}

/**
 * The episode's script TEXT for the 3D studio's script-previs parser: a scene heading line whenever
 * the slate changes scene, then each shot's own lines in slate order — `NAME: line` for dialogue
 * (V.O. kept beside the name), `△ line` for an action beat, the marker the trumanMap parser reads.
 */
export function episodeScriptText(contract: ScriptDocument, shots: PrevisView["shots"]): { text: string; scenes: number; lines: number } {
  const out: string[] = [];
  let heading: string | null = null;
  let scenes = 0;
  let lines = 0;
  for (const shot of shots) {
    const next = String(shot.sceneHeading || shot.sceneId || "").trim();
    if (next && next !== heading) {
      heading = next;
      scenes += 1;
      if (out.length) out.push("");
      out.push(next);
      out.push("");
    }
    for (const line of shotScriptLines(contract, shot.shotId)) {
      out.push(line.speaker ? `${line.speaker}: ${line.text}` : `△ ${line.text}`);
      lines += 1;
    }
  }
  return { text: out.join("\n").trim(), scenes, lines };
}

/** The episode's take grid out of the studio's slate shots: one entry per take, in contract order. */
export function previsEpisodeTakes(shots: readonly PrevisShot[]): PrevisEpisodeTake[] {
  return [...(shots ?? [])]
    .filter((shot) => !!shot && typeof shot.shotId === "string" && shot.shotId.length > 0
      && Number.isFinite(Number(shot.duration)) && Number(shot.duration) > 0)
    .map((shot, index) => ({
      shotId: String(shot.shotId),
      sceneId: String(shot.sceneId ?? ""),
      sceneHeading: String(shot.sceneHeading ?? ""),
      ordinal: Number.isFinite(Number(shot.ordinal)) && Number(shot.ordinal) > 0 ? Number(shot.ordinal) : index + 1,
      duration: Math.round(Number(shot.duration) * 1000) / 1000,
    }))
    .sort((left, right) => left.ordinal - right.ordinal);
}

function sheetPathFor(projectId: string, kind: "character" | "location", recordId: string, role: string, sha256: string): string {
  const segment = kind === "character" ? "characters" : "assets";
  return `/v1/projects/${projectId}/${segment}/${recordId}/sheet/views/${encodeURIComponent(role)}?w=320&v=${sha256.slice(0, 8)}`;
}

/** One manifest entry per need, carrying the master view the slate actually cites for that record. */
function entryFor(projectId: string, kind: "character" | "location", need: PrevisView["needs"][number], refs: PrevisRef[], contract: ScriptDocument): PrevisEpisodeEntry {
  const ref = need.recordId ? refs.find((r) => r.kind === kind && r.recordId === need.recordId) : undefined;
  const sheet: PrevisEpisodeSheet | null = ref
    ? { role: ref.role, key: ref.objectKey, sha256: ref.sha256, revision: ref.revision, approvedAt: ref.approvedAt ?? null }
    : null;
  const label = String(need.label ?? need.name ?? "");
  return {
    id: need.recordId ?? null,
    kind,
    name: String(need.name ?? label),
    label,
    state: need.state,
    rev: need.sheetRevision ?? (ref ? ref.revision : null),
    sheetKey: kind === "character" && sheet ? sheet.key : null,
    plateKey: kind === "location" && sheet ? sheet.key : null,
    plateRev: kind === "location" && sheet ? sheet.revision : null,
    sheet,
    thumbPath: ref ? sheetPathFor(projectId, kind, ref.recordId, ref.role, ref.sha256) : null,
    thumb: null,
  };
}

/** Cap the inlined thumbnails so a manifest with many sheets cannot turn into a multi-megabyte response. */
const MAX_INLINE_BYTES = 3 * 1024 * 1024;

/**
 * GET /api/ai/aics/previs-episode?directory=…&episode=16 — the bound studio project's episode
 * manifest for the 3D previs studio, thumbnails inlined.
 */
export async function getAicsPrevisEpisode(
  directory: string,
  episode: number,
  authorization: string,
): Promise<PrevisEpisodeManifest> {
  if (!Number.isSafeInteger(episode) || episode < 1 || episode > 500) {
    throw Object.assign(new Error("episode must be an episode number (EP16 = 16)"), { status: 400, code: "invalid_episode" });
  }
  const client = clientFor(authorization);
  const { projectId, title } = await resolveAicsProject(directory, authorization);
  const view = await client.getPrevis(projectId, episode);
  const contract = await client.getScript(projectId);
  const records = await client.getRecords(projectId);
  const refs: PrevisRef[] = [];
  const seen = new Set<string>();
  for (const shot of view.shots ?? []) {
    for (const ref of shot.refs ?? []) {
      const key = `${ref.kind}:${ref.recordId}:${ref.role}:${ref.sha256}`;
      if (seen.has(key)) continue;
      seen.add(key);
      refs.push(ref);
    }
  }
  const characters = view.needs.filter((n) => n.kind === "character").map((need) => entryFor(projectId, "character", need, refs, contract));
  const locations = view.needs.filter((n) => n.kind === "location").map((need) => entryFor(projectId, "location", need, refs, contract));

  // Inline the thumbnails: the browser on this origin cannot send the workspace token to the studio,
  // so the proxy fetches each 320px JPEG sheet view with the forwarded token and hands back a data URL.
  let inlined = 0;
  for (const entry of [...characters, ...locations]) {
    if (!entry.thumbPath) continue;
    if (inlined >= MAX_INLINE_BYTES) {
      entry.thumbError = "thumbnail budget reached — open the sheet in the studio";
      continue;
    }
    try {
      const media = await client.getMedia(entry.thumbPath);
      if (!media.contentType.startsWith("image/")) throw new Error(`unexpected content-type ${media.contentType}`);
      inlined += media.bytes.byteLength;
      entry.thumb = `data:${media.contentType.split(";")[0]};base64,${Buffer.from(media.bytes).toString("base64")}`;
    } catch (error) {
      entry.thumbError = error instanceof Error ? error.message : String(error);
    }
  }

  const text = episodeScriptText(contract, view.shots ?? []);
  const shots = previsEpisodeTakes(view.shots ?? []);
  const heading = String(view.shots?.[0]?.sceneHeading ?? "").trim();
  const scenes: Array<{ sceneId: string; heading: string }> = [];
  for (const shot of view.shots ?? []) {
    const sceneId = String(shot.sceneId ?? "");
    const sceneHeading = String(shot.sceneHeading ?? "");
    if (!sceneId && !sceneHeading) continue;
    if (scenes.some((scene) => scene.sceneId === sceneId && scene.heading === sceneHeading)) continue;
    const known = scenes.find((scene) => scene.sceneId === sceneId);
    if (known) {
      if (!known.heading && sceneHeading) known.heading = sceneHeading;
      continue;
    }
    scenes.push({ sceneId, heading: sceneHeading });
  }
  return {
    projectId,
    projectTitle: title,
    episode: {
      number: Number(view.episode?.index ?? episode),
      id: String(view.episode?.id ?? ""),
      title: heading || `EP${String(episode).padStart(2, "0")}`,
      duration: Number(view.episode?.duration ?? 0),
      shots: Number(view.episode?.shots ?? (view.shots ?? []).length),
      scenes: Array.isArray(view.episode?.sceneIds) ? view.episode.sceneIds.map(String) : [],
      cast: Array.isArray(view.episode?.cast) ? view.episode.cast.map(String) : [],
      locations: Array.isArray(view.episode?.locations) ? view.episode.locations.map(String) : [],
    },
    aspect: String(view.aspect || "9:16"),
    targetSeconds: Number(view.targetSeconds || 0),
    scenes,
    shots,
    script: {
      text: text.text,
      rev: records.script?.sha256 ?? "",
      chars: text.text.length,
      updatedAt: records.script?.updatedAt ? new Date(records.script.updatedAt).toISOString() : null,
    },
    characters,
    locations,
    blockout: view.blockout ? { imports: view.blockout.imports ?? [] } : null,
    fetchedAt: new Date().toISOString(),
  };
}
