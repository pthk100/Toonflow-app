/**
 * The episode cut of a script (the studio's `scripts/lib/episode-plan.mjs`, ported verbatim).
 *
 * The previs workspace's episode picker lists the same episodes the studio's Script hub and previs
 * desk list: the deterministic, scored cut of the stored script.v1 into microdrama episodes. The
 * studio API exposes the script (`GET /v1/projects/:id/script`) but not its plan cut, so the fork
 * carries the same pure function and runs it over the script the studio answered.
 *
 * Keep this file a mechanical mirror of the studio's `planEpisodes`: every score, tier and
 * threshold is the studio's, so the same script always yields the same series on both sides (the
 * fork never invents an episode the studio's desk does not have). `aicsEpisodePlan.test` in the
 * t670 verification compares this port against the studio module on the real EP16 script.
 */

export interface PlanBeat {
  id: string;
  sceneId?: string;
  kind?: string;
  text?: string;
  speakerTag?: string;
  cueModifier?: string;
  deleted?: boolean;
}

export interface PlanShot {
  beatIds: string[];
  duration: number;
}

export interface PlanEpisode {
  number?: number;
  title?: string;
  firstBeatId: string;
}

export interface PlanOptions {
  targetSeconds?: number;
  flexSeconds?: number;
  minSeconds?: number;
  maxSeconds?: number;
  hardMaxSeconds?: number;
  graceSeconds?: number;
  scenes?: Array<{ id?: string; location?: string }>;
  /** Authored episode boundaries from the source ("EPISODE 1: THE VECTOR"), when it declared them. */
  episodes?: PlanEpisode[];
}

export interface PlannedEpisode {
  id: string;
  index: number;
  sceneIds: string[];
  firstBeat: string;
  lastBeat: string;
  beats: number;
  shots: number;
  duration: number;
  hook: string;
  cliffhanger: string;
  /** The authored marker's title, when the script named its episodes. */
  title?: string;
  cutReason: string;
  breakStrength: number;
  weakBreak: boolean;
  overTarget: number;
  mergedTail?: boolean;
  stub?: boolean;
  cast: string[];
  locations: string[];
}

export interface EpisodePlan {
  schemaVersion: "episode-plan.v1";
  format: { aspect: "9:16"; targetSeconds: number; minSeconds: number; maxSeconds: number };
  episodes: PlannedEpisode[];
  totals: { episodes: number; duration: number; beats: number; shots: number };
}

const CLEAN = (value: unknown) => String(value || "").replace(/\s+/g, " ").trim();

/** How good a cut BEFORE beats[i] is. Higher is better. */
function scoreCut(beats: PlanBeat[], i: number): number {
  const last = beats[i - 1];
  const next = beats[i];
  if (!last) return -100;
  if (!next) return 10; // end of script: always a fine place to stop
  let score = 0;
  if (last.sceneId !== next.sceneId) score += 4;
  if (last.kind === "transition") score += 3;
  if (last.kind === "dialogue" && /\?$/.test(CLEAN(last.text))) score += 3;
  if (last.kind === "dialogue") score += 1;
  return score;
}

/**
 * Strength of a boundary on its own, before distance is considered.
 * 4 = scene change, 3 = transition or a line ending in "?", 1 = any dialogue end, 0 = mid-action.
 */
function breakStrength(beats: PlanBeat[], i: number): number {
  const last = beats[i - 1];
  const next = beats[i];
  if (!last) return -100;
  if (!next) return 4;
  if (last.sceneId !== next.sceneId) return 4;
  if (last.kind === "transition") return 3;
  if (last.kind === "dialogue" && /\?$/.test(CLEAN(last.text))) return 3;
  if (last.kind === "dialogue") return 1;
  return 0;
}

function cutReason(beats: PlanBeat[], i: number): string {
  const last = beats[i - 1];
  const next = beats[i];
  if (!next) return "end_of_script";
  if (!last) return "start";
  if (last.sceneId !== next.sceneId) return "scene_boundary";
  if (last.kind === "transition") return "transition";
  if (last.kind === "dialogue" && /\?$/.test(CLEAN(last.text))) return "question";
  return "duration";
}

/**
 * The episode boundaries the SOURCE declares ("EPISODE 1: THE VECTOR" → script.v1.episodes),
 * resolved to beat indices. Returns null when there are none, which is the duration-cut path every
 * unmarked script keeps. Mirrors the studio's `authoredCuts`: beats before the first marker stay
 * with the first episode, a marker whose first beat is gone is skipped, and a marker that does not
 * move forward is ignored — the first one wins.
 */
function authoredCuts(beats: PlanBeat[], episodes: PlanEpisode[] | undefined): Array<{ at: number; number: number; title: string }> | null {
  if (!Array.isArray(episodes) || episodes.length === 0) return null;
  const indexOf = new Map(beats.map((beat, index) => [beat.id, index]));
  const cuts: Array<{ at: number; number: number; title: string }> = [];
  for (const entry of episodes) {
    if (!entry || typeof entry !== "object") continue;
    const at = indexOf.get(entry.firstBeatId);
    if (at === undefined) continue;
    if (cuts.length && at <= cuts[cuts.length - 1]!.at) continue;
    cuts.push({ at, number: Number.isInteger(entry.number) ? (entry.number as number) : cuts.length + 1, title: CLEAN(entry.title) });
  }
  if (!cuts.length) return null;
  if (cuts[0]!.at > 0) cuts[0] = { ...cuts[0]!, at: 0 };
  return cuts;
}

const firstLine = (slice: PlanBeat[]) => {
  const dialogue = slice.find((beat) => beat.kind === "dialogue" && CLEAN(beat.text));
  return CLEAN((dialogue || slice[0] || {}).text).slice(0, 140);
};

const lastLine = (slice: PlanBeat[], hook: string) => {
  // Prefer a closing line that is not already the opening hook: an episode whose hook and
  // cliffhanger are the same sentence tells a reader nothing about how it ends.
  for (let i = slice.length - 1; i >= 0; i--) {
    const beat = slice[i]!;
    const text = CLEAN(beat.text);
    if (beat.kind === "dialogue" && text && text !== hook) return text.slice(0, 140);
  }
  const tail = CLEAN((slice[slice.length - 1] || {}).text);
  return (tail || hook).slice(0, 140);
};

const sceneRange = (slice: PlanBeat[]) => {
  const ids: string[] = [];
  for (const beat of slice) if (beat.sceneId !== undefined && !ids.includes(beat.sceneId)) ids.push(beat.sceneId);
  return ids;
};

/** Cut a script into microdrama episodes (the studio's `planEpisodes`, same numbers). */
export function planEpisodes(beats: PlanBeat[], shots: PlanShot[], options: PlanOptions = {}): EpisodePlan {
  const target = options.targetSeconds ?? 75;
  // The target is a BAND, not a number: a microdrama episode may run a little short or long to land
  // on a real break. ±20% by default (48-72s for a 60s show).
  const flex = options.flexSeconds ?? Math.round(target * 0.2);
  const min = options.minSeconds ?? Math.max(10, target - flex);
  const max = options.maxSeconds ?? target + flex;
  const locationOf = new Map<string, string>(
    (options.scenes || []).filter((scene) => typeof scene.id === "string").map((scene) => [scene.id as string, scene.location || ""]),
  );

  // A beat can be rendered by SEVERAL takes (a long paragraph split into clips), so time is summed
  // per beat and attributed to the episode that contains the beat. Cuts never split a beat.
  const takesByBeat = new Map<string, PlanShot[]>();
  for (const shot of shots) {
    const anchorBeat = shot.beatIds[0];
    if (anchorBeat === undefined) continue;
    const list = takesByBeat.get(anchorBeat) ?? [];
    list.push(shot);
    takesByBeat.set(anchorBeat, list);
  }
  const duration = (beat: PlanBeat) => (takesByBeat.get(beat.id) ?? []).reduce((sum, shot) => sum + shot.duration, 0);
  const isTakeStart = (index: number) => index >= 0 && index < beats.length && takesByBeat.has(beats[index]!.id);

  const episodes: PlannedEpisode[] = [];

  // A script that names its own episodes ("EPISODE 1: THE VECTOR") is cut where the writer cut it:
  // those boundaries, those titles, no clock and no tail-folding — the studio's own path, mirrored.
  const cuts = authoredCuts(beats, options.episodes);
  if (cuts) {
    for (const [index, cut] of cuts.entries()) {
      const end = index + 1 < cuts.length ? cuts[index + 1]!.at : beats.length;
      const slice = beats.slice(cut.at, end);
      if (!slice.length) continue;
      const seconds = slice.reduce((sum, beat) => sum + duration(beat), 0);
      const cast: string[] = [];
      const locations: string[] = [];
      for (const beat of slice) {
        if (beat.speakerTag) {
          const tag = beat.speakerTag.replace(/^@/, "");
          if (!cast.includes(tag)) cast.push(tag);
        }
        const location = beat.sceneId === undefined ? undefined : locationOf.get(beat.sceneId);
        if (location && !locations.includes(location)) locations.push(location);
      }
      const hook = firstLine(slice);
      const strength = breakStrength(beats, end);
      episodes.push({
        id: `E${String(episodes.length + 1).padStart(3, "0")}`,
        index: episodes.length + 1,
        sceneIds: sceneRange(slice),
        firstBeat: slice[0]!.id,
        lastBeat: slice[slice.length - 1]!.id,
        beats: slice.length,
        shots: slice.reduce((sum, beat) => sum + (takesByBeat.get(beat.id)?.length ?? 0), 0),
        duration: seconds,
        hook,
        cliffhanger: lastLine(slice, hook),
        cutReason: "episode_marker",
        breakStrength: strength,
        weakBreak: strength === 0,
        overTarget: seconds - target,
        ...(cut.title ? { title: cut.title } : {}),
        cast,
        locations,
      });
    }
    return {
      schemaVersion: "episode-plan.v1",
      format: { aspect: "9:16", targetSeconds: target, minSeconds: min, maxSeconds: max },
      episodes,
      totals: {
        episodes: episodes.length,
        duration: episodes.reduce((sum, episode) => sum + episode.duration, 0),
        beats: episodes.reduce((sum, episode) => sum + episode.beats, 0),
        shots: episodes.reduce((sum, episode) => sum + episode.shots, 0),
      },
    };
  }

  let start = 0;
  while (start < beats.length) {
    let reach = 0;
    let i = start;
    while (i < beats.length && reach < min) {
      if (isTakeStart(i)) reach += duration(beats[i]!);
      i += 1;
    }

    // From the first legal cut, look for the best one before the episode gets too long.
    //
    // A break on the clock is a break nobody wrote, so a real break beats proximity: the score weighs
    // the boundary's own strength far above its distance from the target, and the target is a BAND
    // (target ± flex) rather than a number. Only when the band contains no break at all does the
    // closest boundary win — and that episode is marked weak so the crew can see it.
    let bestAt = i;
    let bestDuration = reach;
    let bestStrength = 0;
    let cursor = i;
    let running = reach;
    const candidates: Array<{ at: number; running: number; strength: number }> = [];
    const hardMax = options.hardMaxSeconds ?? target + flex * 2;
    while (cursor <= beats.length) {
      // Never cut inside a take: its time would then be split across two episodes.
      const splitsTake = cursor > 0 && cursor < beats.length && !isTakeStart(cursor);
      if (!splitsTake) {
        candidates.push({ at: cursor, running, strength: breakStrength(beats, cursor) });
      }
      if (cursor === beats.length) break;
      if (isTakeStart(cursor)) running += duration(beats[cursor]!);
      if (running > hardMax) break;
      cursor += 1;
    }

    // Choose in tiers, closest to the target inside each tier:
    //   1. a strong break (scene change / transition / question) inside the band
    //   2. any line ending inside the band
    //   3. a line ending beyond the band, up to the hard ceiling — better a short flex than a cut
    //      in the middle of an action beat
    //   4. the closest boundary at all (mid-action), which is recorded as a weak break
    const inBand = candidates.filter((c) => c.running >= min && c.running <= max);
    // A small grace beyond the band, used ONLY to avoid stopping in the middle of an action beat:
    // running 6 s long on a line ending is a smaller sin than cutting between two action paragraphs.
    const grace = options.graceSeconds ?? Math.round(flex / 2);
    const pickClosest = (pool: typeof candidates) =>
      pool.reduce((best, c) => (Math.abs(c.running - target) < Math.abs(best.running - target) ? c : best), pool[0]!);
    const tiers = [
      inBand.filter((c) => c.strength >= 3),
      inBand.filter((c) => c.strength >= 1),
      candidates.filter((c) => c.strength >= 1 && c.running > max && c.running <= max + grace),
      inBand.length ? inBand : candidates.filter((c) => c.running <= hardMax && c.running >= min),
    ];
    const chosen = pickClosest(tiers.find((pool) => pool.length > 0) ?? []);
    if (chosen) {
      bestAt = chosen.at;
      bestDuration = chosen.running;
      bestStrength = chosen.strength;
    }

    const slice = beats.slice(start, bestAt);
    if (!slice.length) break;
    // Who is in this episode, so asset production can be planned per episode instead of per script.
    const cast: string[] = [];
    const locations: string[] = [];
    for (const beat of slice) {
      if (beat.speakerTag) {
        const tag = beat.speakerTag.replace(/^@/, "");
        if (!cast.includes(tag)) cast.push(tag);
      }
      const location = beat.sceneId === undefined ? undefined : locationOf.get(beat.sceneId);
      if (location && !locations.includes(location)) locations.push(location);
    }
    episodes.push({
      id: `E${String(episodes.length + 1).padStart(3, "0")}`,
      index: episodes.length + 1,
      sceneIds: sceneRange(slice),
      firstBeat: slice[0]!.id,
      lastBeat: slice[slice.length - 1]!.id,
      beats: slice.length,
      shots: slice.reduce((sum, beat) => sum + (takesByBeat.get(beat.id)?.length ?? 0), 0),
      duration: bestDuration,
      hook: firstLine(slice),
      cliffhanger: lastLine(slice, firstLine(slice)),
      cutReason: cutReason(beats, bestAt),
      breakStrength: bestStrength,
      // A DIALOGUE ENDING (strength 1) is a legitimate break: a line finishes. Only a strength-0
      // boundary is a cut in the middle of action, and that is the one worth flagging.
      weakBreak: bestStrength === 0,
      overTarget: bestDuration - target,
      cast,
      locations,
    });
    start = bestAt;
  }

  // A 4-second last episode is not an episode, it is a tail. Fold a stub into the one before it when
  // that does not blow past the ceiling; otherwise keep it and mark it, so it is never mistaken for
  // a planned episode.
  if (episodes.length >= 2) {
    const last = episodes[episodes.length - 1]!;
    if (last.duration < Math.max(10, min * 0.5)) {
      const previous = episodes[episodes.length - 2]!;
      if (previous.duration + last.duration <= max * 1.3) {
        previous.lastBeat = last.lastBeat;
        previous.beats += last.beats;
        previous.shots += last.shots;
        previous.duration += last.duration;
        previous.cliffhanger = last.cliffhanger;
        previous.sceneIds = [...new Set([...previous.sceneIds, ...last.sceneIds])].sort();
        previous.mergedTail = true;
        episodes.pop();
      } else {
        last.stub = true;
      }
    }
  }

  return {
    schemaVersion: "episode-plan.v1",
    format: { aspect: "9:16", targetSeconds: target, minSeconds: min, maxSeconds: max },
    episodes,
    totals: {
      episodes: episodes.length,
      duration: episodes.reduce((sum, episode) => sum + episode.duration, 0),
      beats: episodes.reduce((sum, episode) => sum + episode.beats, 0),
      shots: episodes.reduce((sum, episode) => sum + episode.shots, 0),
    },
  };
}

export { scoreCut };
