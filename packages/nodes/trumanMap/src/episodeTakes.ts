/**
 * episodeTakes — cut a 3D previs scene to the episode's TAKE GRID.
 *
 * A scene built by "Load episode → script" cuts its program by DIALOGUE timing: `previsFromScript`
 * lays shots out by how long each spoken line takes (`分镜·群戏全景` 15 shots / 29 s for EP16), so the
 * program cut is neither the slate's take count nor its take durations. The studio's previs desk
 * imports a blockout document per episode scene and REFUSES one whose program cut does not match
 * that scene's takes (`shot_count_mismatch`: "blockout … has 8 camera shots and episode 16 scene
 * SC18 has 14 takes").
 *
 * So, when the scene was loaded from an episode (`scene.source.episode`), the studio cuts it to the
 * slate instead: one camera shot per take, in take order, each with the take's own duration — scene
 * grouped by `sceneId` — while the dialogue coverage that was already there stays as the framing
 * (and as the alternative choices on the program row, behind the takes).
 *
 * The cut produces two things:
 *   1. the edited 3D scene document: the take cameras (one per take, `front` above every dialogue
 *      shot so they win the program row) are added, the dialogue coverage cameras are untouched.
 *   2. one derived blockout document per episode scene (`blockouts[]`), laid out from t = 0 over
 *      that scene's own takes: a slim copy of the world (objects + film format + a camera set that
 *      is exactly that scene's take cameras) written to the workspace next to the scene, which is
 *      what the studio desk's `POST …/previs/blockout/import` reads (services/control/src/
 *      blockout.ts `blockoutProgram` on the studio side).
 *
 * Framing for take k: the dialogue coverage's program camera at the take's proportional position in
 * the dialogue timeline ((k + 0.5) / N). The script the studio hands the 3D studio is the episode's
 * own take lines in slate order (services `episodeScriptText`), so the dialogue program runs in the
 * same order as the takes and the framing follows the beats (EP16: the street takes land on the
 * street coverage). A scene with no coverage cameras keeps its editor view framing for every take.
 */
import {
  cameraTrackSchema, getCamerasDuration, getCoveringCameras, getFilmFrameHeight, getTopShotFront, minShotSeconds,
  type CameraFraming, type CameraShot, type CameraTracking, type SceneCamera,
} from "./cameraDocument";
import type { SceneDocument, SceneTerrain, SceneObject, Vector3Value } from "./sceneDocument";
import type { StudioEpisodeTake } from "./studioEpisode";

/** The character between a take's shot id and the coverage camera that framed it: `S338 · 分镜·群戏全景`. */
export const takeCameraSeparator = " · ";
/** The workspace folder under the scene holding the derived per-scene blockout documents. */
export const blockoutFolderPrefix = "blockout";

/** One take placed on the episode's take timeline. */
export interface EpisodeTakeSlot {
  shotId: string;
  sceneId: string;
  sceneHeading: string;
  ordinal: number;
  duration: number;
  /** seconds from the first take's start on the episode take timeline */
  start: number;
  end: number;
  /** the dialogue-coverage shot the take camera took its framing from (null = no coverage in the scene) */
  framing: { cameraId: string; cameraName: string; shotId: string; start: number; end: number } | null;
}

/** A slim blockout object: what the studio desk derives cast / overhead from (no model payloads). */
export interface EpisodeBlockoutObject {
  id: string;
  name: string;
  position: Vector3Value;
  visible?: boolean;
  asset?: { shape?: string; name?: string };
}

/** The derived blockout document (the studio's `BlockoutSceneRaw`): the take cameras + the world. */
export interface EpisodeBlockoutDocument {
  version: 1;
  film?: { format?: string };
  objects: EpisodeBlockoutObject[];
  cameras: SceneCamera[];
  terrain?: Pick<SceneTerrain, "size" | "segments" | "heights">;
}

/** One derived blockout document for one episode scene, ready to write to the workspace. */
export interface EpisodeBlockoutFile {
  /** the workspace folder under the scene's own directory: `EP16-SC18` */
  folder: string;
  sceneId: string;
  sceneHeading: string;
  shots: number;
  seconds: number;
  document: EpisodeBlockoutDocument;
}

export interface EpisodeTakeCut {
  /** the scene with the take cut applied (dialogue coverage cameras kept) */
  document: SceneDocument;
  /** ids of the take cameras the cut created, one per take */
  cameras: string[];
  /** the take grid, in slate order */
  takes: EpisodeTakeSlot[];
  /** one derived blockout document per episode scene, in first-appearance (slate) order */
  blockouts: EpisodeBlockoutFile[];
  /** true when the takes borrowed their framing from the scene's dialogue coverage cameras */
  dialogueCoverage: boolean;
}

export interface CutEpisodeTakesInput {
  episode: number;
  takes: readonly StudioEpisodeTake[];
  /** the take cameras a previous cut created (`scene.source.takeCut.cameras`): a re-cut replaces exactly those */
  previousCameraIds?: readonly string[];
  /** id generator (tests pass a deterministic one) */
  createId?: () => string;
}

const cloneValue = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const roundSeconds = (value: number) => Math.round(value * 1000) / 1000;

/** Normalize the take grid: drop unusable rows, default the ordinal, order by ordinal. */
export function episodeTakeGrid(takes: readonly StudioEpisodeTake[]): StudioEpisodeTake[] {
  return [...(takes ?? [])]
    .filter(take => !!take && typeof take.shotId === "string" && take.shotId.trim().length > 0
      && Number.isFinite(Number(take.duration)) && Number(take.duration) > 0)
    .map((take, index) => ({
      shotId: String(take.shotId).trim(),
      sceneId: String(take.sceneId ?? ""),
      sceneHeading: String(take.sceneHeading ?? ""),
      ordinal: Number.isFinite(Number(take.ordinal)) && Number(take.ordinal) > 0 ? Number(take.ordinal) : index + 1,
      duration: roundSeconds(Number(take.duration)),
    }))
    .sort((left, right) => left.ordinal - right.ordinal);
}

/** A take camera is named `<shotId> · <coverage camera name>`; this reads the shot id back. */
export function takeCameraShotId(camera: Pick<SceneCamera, "name">): string {
  return String(camera.name ?? "").split(takeCameraSeparator)[0]?.trim() ?? "";
}

function takeCameraName(shotId: string, sourceName: string): string {
  const room = Math.max(1, 160 - shotId.length - takeCameraSeparator.length);
  const base = String(sourceName ?? "").trim().slice(0, room) || "take";
  return `${shotId}${takeCameraSeparator}${base}`;
}

/** The workspace folder for one episode scene's derived blockout: `EP16-SC18`. */
export function blockoutFolder(episode: number, sceneId: string, fallbackIndex: number): string {
  const raw = String(sceneId || "").trim();
  const safe = raw.replace(/[^A-Za-z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "");
  return `EP${episode}-${safe || `SCENE${fallbackIndex + 1}`}`;
}

function defaultFraming(scene: SceneDocument): CameraFraming {
  const view = scene.view;
  const fov = typeof view?.fov === "number" && view.fov >= 10 && view.fov <= 120 ? view.fov : 50;
  const focal = Math.min(200, Math.max(12, getFilmFrameHeight() / 2 / Math.tan((fov * Math.PI) / 360)));
  const position = view?.position ? { ...view.position } : { x: 0, y: 1.6, z: 8 };
  const target = view?.target ? { ...view.target } : { x: 0, y: 1.2, z: 0 };
  if (Math.hypot(position.x - target.x, position.y - target.y, position.z - target.z) <= 0.001) {
    return { position: { x: 0, y: 1.6, z: 8 }, target: { x: 0, y: 1.2, z: 0 }, focalLength: 24 };
  }
  return { position, target, focalLength: Math.round(focal * 10) / 10 };
}

function shotDistance(shot: CameraShot, time: number): number {
  if (time < shot.start) return shot.start - time;
  if (time > shot.end) return time - shot.end;
  return 0;
}

const normalizeHeading = (value: unknown) => String(value ?? "").trim().replace(/\s+/g, " ").toUpperCase();

/** One episode scene's stretch of the dialogue timeline, delimited by the coverage's scene headings. */
interface CoverageSpan {
  sceneId: string;
  heading: string;
  start: number;
  end: number;
}

/**
 * The dialogue timeline's scene spans. The script previs stamps the script's scene heading onto the
 * camera shot that cuts into each scene (`sceneHeading`), so a heading matching an episode scene
 * opens that scene's span at the shot's start and the next different heading closes it.
 */
function coverageSpans(coverage: readonly SceneCamera[], coverageEnd: number, scenes: ReadonlyArray<{ sceneId: string; heading: string }>): CoverageSpan[] {
  const markers: Array<{ time: number; heading: string }> = [];
  for (const camera of coverage) {
    for (const shot of camera.shots ?? []) {
      const heading = normalizeHeading(shot.sceneHeading);
      if (heading && shot.start >= 0 && shot.start < coverageEnd) markers.push({ time: shot.start, heading });
    }
  }
  markers.sort((left, right) => left.time - right.time);
  const spans: CoverageSpan[] = [];
  for (const scene of scenes) {
    const heading = normalizeHeading(scene.heading);
    const marker = heading ? markers.find(item => item.heading === heading) : undefined;
    if (!marker) continue;
    const next = markers.find(item => item.time > marker.time + 0.0001 && item.heading !== marker.heading);
    const end = next ? next.time : coverageEnd;
    if (end - marker.time > 0.001) spans.push({ sceneId: scene.sceneId, heading: scene.heading, start: marker.time, end });
  }
  return spans;
}

/**
 * The dialogue-coverage shot to frame a take from at `time`: the program camera covering that time
 * (front priority = what the program row was showing). Inside a scene span only that scene's
 * coverage shots are considered, so a take of one scene never borrows the framing of another; in a
 * gap the nearest shot wins.
 */
function sampleFraming(
  coverage: readonly SceneCamera[],
  coverageEnd: number,
  time: number,
  span?: CoverageSpan,
): { camera: SceneCamera; shot: CameraShot } | undefined {
  if (!coverage.length || coverageEnd <= 0) return undefined;
  const at = Math.min(coverageEnd - 0.0001, Math.max(0, time));
  const candidates: SceneCamera[] = span
    ? coverage
      .map(camera => ({ ...camera, shots: (camera.shots ?? []).filter(shot => shot.start >= span.start - 0.001 && shot.start < span.end - 0.0001) }))
      .filter(camera => (camera.shots?.length ?? 0) > 0)
    : [...coverage];
  const covering = getCoveringCameras(candidates, at);
  if (covering.length) return { camera: covering[0]!.camera, shot: covering[0]!.shot };
  let best: { camera: SceneCamera; shot: CameraShot; distance: number } | undefined;
  for (const camera of candidates) {
    for (const shot of camera.shots ?? []) {
      const distance = shotDistance(shot, at);
      if (!best || distance < best.distance) best = { camera, shot, distance };
    }
  }
  return best ? { camera: best.camera, shot: best.shot } : undefined;
}

interface TakeCameraSource {
  frame: CameraFraming;
  motion: Partial<Pick<CameraShot, "path" | "aimEnd" | "easing" | "track" | "keys" | "shake" | "shakeRate">>;
  cameraTrack?: CameraTracking;
  framingName: string;
  cameraId: string;
  shotId: string;
  shotStart: number;
  shotEnd: number;
}

function takeCamera(
  slot: Pick<EpisodeTakeSlot, "shotId" | "start" | "end">,
  source: TakeCameraSource,
  front: number,
  cameraId: string,
  shotId: string,
): SceneCamera {
  const frame: CameraFraming = cloneValue(source.frame);
  const camera: SceneCamera = {
    id: cameraId,
    name: takeCameraName(slot.shotId, source.framingName),
    frame,
    ...(source.cameraTrack ? { track: cloneValue(source.cameraTrack) } : {}),
    shots: [{
      id: shotId,
      start: roundSeconds(slot.start),
      end: roundSeconds(slot.end),
      frame: cloneValue(frame),
      front,
      ...(source.motion.path ? { path: cloneValue(source.motion.path) } : {}),
      ...(source.motion.aimEnd ? { aimEnd: cloneValue(source.motion.aimEnd) } : {}),
      ...(source.motion.easing ? { easing: source.motion.easing } : {}),
      ...(source.motion.track ? { track: cloneValue(source.motion.track) } : {}),
      ...(source.motion.keys ? { keys: cloneValue(source.motion.keys) } : {}),
      ...(source.motion.shake !== undefined ? { shake: source.motion.shake } : {}),
      ...(source.motion.shakeRate !== undefined ? { shakeRate: source.motion.shakeRate } : {}),
    }],
  };
  return cameraTrackSchema.parse(camera);
}

function slimObjects(objects: readonly SceneObject[]): EpisodeBlockoutObject[] {
  return (objects ?? []).map(object => ({
    id: object.id,
    name: object.name,
    position: { ...object.position },
    ...(object.visible === false ? { visible: false } : {}),
    asset: {
      ...(object.asset?.shape ? { shape: object.asset.shape } : {}),
      ...(object.asset?.name ? { name: object.asset.name } : {}),
    },
  }));
}

/** Terrain matters to the desk's cameraHeightM only when it is not flat. */
function slimTerrain(terrain: SceneTerrain | undefined): EpisodeBlockoutDocument["terrain"] | undefined {
  if (!terrain || !Array.isArray(terrain.heights)) return undefined;
  if (!terrain.heights.some(height => Math.abs(Number(height)) > 0.000001)) return undefined;
  return { size: terrain.size, segments: terrain.segments, heights: [...terrain.heights] };
}

/**
 * Cut a scene to the episode take grid.
 *
 * Take cameras from a previous cut (ids in `previousCameraIds`, or named after a take's shot id) are
 * removed first, so running the cut twice yields the same scene (idempotent), and every other
 * camera — the dialogue coverage — is kept as it was and stays available on the program row behind
 * the takes.
 */
export function cutEpisodeTakes(scene: SceneDocument, input: CutEpisodeTakesInput): EpisodeTakeCut {
  const createId = input.createId ?? (() => crypto.randomUUID());
  const takes = episodeTakeGrid(input.takes);
  const shotIds = new Set(takes.map(take => take.shotId));
  const previousIds = new Set(input.previousCameraIds ?? []);
  const isTakeCamera = (camera: SceneCamera) => previousIds.has(camera.id) || shotIds.has(takeCameraShotId(camera));
  const sceneCameras = scene.cameras ?? [];
  const coverageCameras = sceneCameras.filter(camera => !isTakeCamera(camera));
  const dialogue = coverageCameras.filter(camera => camera.enabled !== false && (camera.shots?.length ?? 0) > 0);
  const coverageEnd = getCamerasDuration(dialogue);
  const dialogueCoverage = dialogue.length > 0 && coverageEnd > 0;
  const takeFront = Math.max(1, getTopShotFront(coverageCameras) + 1);
  const fallback = defaultFraming(scene);

  // Take slots on the episode take timeline: takes tile [0, total] in slate order, each with its
  // own duration (the duration floors at the camera document's minimum shot length).
  //
  // Framing: each take samples the dialogue coverage that covered the SAME episode scene — its
  // scene heading marks the dialogue timeline's span for that scene, and the take's position among
  // its scene's takes walks that span. A scene whose heading was not stamped on the coverage
  // samples the whole dialogue timeline by the take's position in the episode.
  const sceneGroups: Array<{ sceneId: string; heading: string; indices: number[] }> = [];
  for (const [index, take] of takes.entries()) {
    const group = sceneGroups.find(item => item.sceneId === take.sceneId);
    if (group) group.indices.push(index);
    else sceneGroups.push({ sceneId: take.sceneId, heading: take.sceneHeading, indices: [index] });
  }
  const spans = dialogueCoverage ? coverageSpans(dialogue, coverageEnd, sceneGroups.map(group => ({ sceneId: group.sceneId, heading: group.heading }))) : [];
  const samples: Array<{ camera: SceneCamera; shot: CameraShot } | undefined> = new Array(takes.length).fill(undefined);
  if (dialogueCoverage) {
    for (const group of sceneGroups) {
      const span = spans.find(item => item.sceneId === group.sceneId);
      for (const [position, index] of group.indices.entries()) {
        const time = span
          ? span.start + ((position + 0.5) / group.indices.length) * (span.end - span.start)
          : ((index + 0.5) / takes.length) * coverageEnd;
        samples[index] = sampleFraming(dialogue, coverageEnd, time, span);
      }
    }
  }
  let cursor = 0;
  const slots: EpisodeTakeSlot[] = takes.map((take, index) => {
    const duration = Math.max(minShotSeconds, take.duration);
    const start = roundSeconds(cursor);
    cursor = roundSeconds(cursor + duration);
    const end = cursor;
    const sample = samples[index];
    return {
      shotId: take.shotId,
      sceneId: take.sceneId,
      sceneHeading: take.sceneHeading,
      ordinal: take.ordinal,
      duration: take.duration,
      start,
      end,
      framing: sample
        ? { cameraId: sample.camera.id, cameraName: sample.camera.name, shotId: sample.shot.id, start: sample.shot.start, end: sample.shot.end }
        : null,
    };
  });

  const sourceFor = (sample: { camera: SceneCamera; shot: CameraShot } | undefined): TakeCameraSource => {
    if (!sample) {
      return { frame: cloneValue(fallback), motion: {}, framingName: "", cameraId: "", shotId: "", shotStart: 0, shotEnd: 0 };
    }
    const shot = sample.shot;
    return {
      frame: cloneValue(shot.frame),
      motion: {
        ...(shot.path ? { path: shot.path } : {}),
        ...(shot.aimEnd ? { aimEnd: shot.aimEnd } : {}),
        ...(shot.easing ? { easing: shot.easing } : {}),
        ...(shot.track ? { track: shot.track } : {}),
        ...(shot.keys ? { keys: shot.keys } : {}),
        ...(shot.shake !== undefined ? { shake: shot.shake } : {}),
        ...(shot.shakeRate !== undefined ? { shakeRate: shot.shakeRate } : {}),
      },
      ...(sample.camera.track ? { cameraTrack: sample.camera.track } : {}),
      framingName: sample.camera.name,
      cameraId: sample.camera.id,
      shotId: shot.id,
      shotStart: shot.start,
      shotEnd: shot.end,
    };
  };

  const takeCameras: SceneCamera[] = [];
  const createTakeCamera = (slot: EpisodeTakeSlot, sample: { camera: SceneCamera; shot: CameraShot } | undefined, start: number, end: number): SceneCamera =>
    takeCamera({ shotId: slot.shotId, start, end }, sourceFor(sample), takeFront, createId(), createId());
  for (const [index, slot] of slots.entries()) takeCameras.push(createTakeCamera(slot, samples[index], slot.start, slot.end));

  const cameras = [...coverageCameras, ...takeCameras];
  const document: SceneDocument = { ...scene, cameras };

  // Derived blockout documents: one per episode scene, that scene's takes laid out from t = 0.
  const groups: Array<{ sceneId: string; sceneHeading: string; slots: Array<{ slot: EpisodeTakeSlot; sample: { camera: SceneCamera; shot: CameraShot } | undefined }> }> = [];
  for (const [index, slot] of slots.entries()) {
    const existing = groups.find(group => group.sceneId === slot.sceneId);
    if (existing) existing.slots.push({ slot, sample: samples[index] });
    else groups.push({ sceneId: slot.sceneId, sceneHeading: slot.sceneHeading, slots: [{ slot, sample: samples[index] }] });
  }
  const objects = slimObjects(scene.objects);
  const terrain = slimTerrain(scene.terrain);
  const blockouts: EpisodeBlockoutFile[] = groups.map((group, groupIndex) => {
    let clock = 0;
    const camerasForScene: SceneCamera[] = group.slots.map(item => {
      const duration = Math.max(minShotSeconds, roundSeconds(item.slot.end - item.slot.start));
      const start = roundSeconds(clock);
      clock = roundSeconds(clock + duration);
      return createTakeCamera(item.slot, item.sample, start, clock);
    });
    const seconds = roundSeconds(group.slots.reduce((total, item) => total + (item.slot.end - item.slot.start), 0));
    return {
      folder: blockoutFolder(input.episode, group.sceneId, groupIndex),
      sceneId: group.sceneId,
      sceneHeading: group.sceneHeading,
      shots: group.slots.length,
      seconds,
      document: {
        version: 1,
        ...(scene.film?.format ? { film: { format: scene.film.format } } : {}),
        objects,
        cameras: camerasForScene,
        ...(terrain ? { terrain } : {}),
      },
    };
  });

  return { document, cameras: takeCameras.map(camera => camera.id), takes: slots, blockouts, dialogueCoverage };
}
