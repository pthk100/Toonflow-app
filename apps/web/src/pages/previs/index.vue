<template>
  <div class="previsPage">
    <header class="top">
      <span class="title" :title="directory">{{ projectTitle }}</span>
      <nav class="stages" aria-label="Stages">
        <span>SCRIPT</span><span class="sep">›</span>
        <span class="on">PRE-PRODUCTION</span><span class="sep">›</span>
        <span>PRODUCTION</span>
      </nav>
      <span class="sp" />
      <select class="episodeSelect" aria-label="Episode" :value="episode" :disabled="!episodes.length" @change="onEpisodeChange">
        <option v-for="entry in episodes" :key="entry.index" :value="entry.index">
          EP{{ entry.index }} · {{ shotCount(entry.shots) }} · {{ entry.duration }}s
        </option>
      </select>
    </header>

    <p v-if="loadError" class="pageError" role="alert">{{ loadError }}</p>
    <div v-else-if="loading && !view" class="pageLoading" role="status">Loading EP{{ episode }}…</div>

    <div v-else-if="view" class="work">
      <!-- ── left rail: the episode's references (needs + sheet views) ─────────────────────── -->
      <aside class="rail" aria-label="References">
        <div class="grp">
          <h3>Cast · {{ characters.length }}</h3>
          <div v-for="need in characters" :key="need.recordId ?? need.label" class="card" :title="need.label">
            <div class="ch">
              <b>{{ need.label }}</b>
              <span class="chip" :class="need.state === 'approved' ? 'ok' : 'warn'">{{ need.state }}</span>
            </div>
            <div class="v4">
              <img
                v-for="view in characterViews"
                :key="view.role"
                :src="images[`char:${need.recordId}:${view.role}`]"
                :alt="`${need.label} ${view.label}`"
                loading="lazy"
              />
            </div>
            <div class="cf">
              <span>sheet rev {{ shortRev(need.sheetRevision) }}</span>
              <span>{{ shotCount(refCount(need.recordId)) }}</span>
            </div>
          </div>
        </div>

        <div class="grp">
          <h3>Locations · {{ locations.length }}</h3>
          <div v-for="need in locations" :key="need.recordId ?? need.label" class="card" :title="need.label">
            <div class="ch">
              <b>{{ need.label }}</b>
              <span class="chip" :class="need.state === 'approved' ? 'ok' : 'warn'">{{ need.state }}</span>
            </div>
            <div class="plate">
              <img :src="images[`loc:${need.recordId}:plate.master`]" :alt="need.label" loading="lazy" />
            </div>
            <div class="cf">
              <span>plate {{ shortRev(need.sheetRevision) }}</span>
              <span>{{ shotCount(refCount(need.recordId)) }}</span>
            </div>
          </div>
        </div>

        <div class="grp">
          <h3>Props · {{ props.length }}</h3>
          <p v-if="!props.length" class="none">none in EP{{ episode }}</p>
          <p v-for="need in props" :key="need.recordId ?? need.label" class="none">{{ need.label }}</p>
        </div>
      </aside>

      <!-- ── centre: 3D previs (the trumanMap editor, in-page) + the frame tab ─────────────── -->
      <main class="stage">
        <div class="subtabs">
          <button type="button" class="stab" :class="{ on: mode === '3d' }" @click="mode = '3d'">3D previs</button>
          <button type="button" class="stab" :class="{ on: mode === 'frame' }" @click="mode = 'frame'">Previs frame</button>
          <span class="sp" />
          <template v-if="mode === '3d' && studioReady && studioOpen">
            <button type="button" class="playBtn" :title="playing ? 'Pause the 3D film' : 'Play the 3D film — the camera cuts of the take programme'" @click="togglePlay">
              {{ playing ? '❚❚ Pause' : '▶ Play 3D film' }}
            </button>
          </template>
          <button v-if="mode === '3d' && studioReady && !studioOpen" type="button" class="playBtn" @click="reopenStudio">Reopen 3D studio</button>
          <span class="note">{{ modeNote }}</span>
        </div>

        <div class="viewport">
          <!-- 3D previs layer (always mounted while a scene exists; the frame tab overlays it) -->
          <div class="tp3d" :class="{ behind: mode === 'frame' }">
            <div class="sceneTabs" role="tablist" aria-label="Episode scenes">
              <button
                v-for="mount in sceneMounts"
                :key="mount.sceneId"
                type="button"
                class="sceneTab"
                :class="{ on: mount.sceneId === sceneId }"
                :title="mount.sceneId + ' · ' + mount.sceneHeading"
                @click="selectScene(mount.sceneId)"
              >
                {{ mount.sceneId }} · {{ mount.sceneHeading }}
              </button>
              <span class="sp" />
              <span v-if="activeMount && activeMount.exists" class="mountNote">
                {{ activeMount.nodeId }} · {{ activeMount.objects ?? 0 }} objects · {{ activeMount.cameras ?? 0 }} cameras
                <template v-if="activeMount.takeCutShots"> · take cut {{ shotCount(activeMount.takeCutShots) }}</template>
              </span>
            </div>

            <div class="studioWrap">
              <template v-if="activeMount && activeMount.exists && activeMount.nodeId && activeMount.scenePath">
                <div v-if="bootstrapping" class="loadBanner" role="status">
                  Building the 3D previs from EP{{ episode }} — loading the episode record, cutting the take grid and syncing the blockout import…
                </div>
                <div v-else-if="mountNeedsLoad" class="loadBanner" role="status">
                  {{ activeMount.sceneId }} was not loaded from EP{{ episode }} — use <b>Load episode…</b> in the studio header to build it from the episode record
                  <template v-if="activeMount.sourceEpisode">(this scene was loaded from EP{{ activeMount.sourceEpisode }})</template>.
                </div>
                <studioHost
                  ref="studioHostRef"
                  :key="activeMount.nodeId"
                  :directory="directory"
                  :nodeId="activeMount.nodeId"
                  :sceneId="activeMount.sceneId"
                  :scenePath="activeMount.scenePath"
                  :newScene="mountIsBootstrap"
                  @ready="onStudioReady"
                  @failed="onStudioFailed"
                />
                <div v-if="studioError" class="studioToast" role="alert">{{ studioError }}</div>
                <div v-if="bootstrapError" class="studioToast" role="alert">{{ bootstrapError }}</div>
                <div v-if="studioReady && !studioOpen" class="vpEmpty closedStudio">
                  <span class="cap">3D previs</span>
                  <b>{{ sceneId }} · the 3D studio is closed</b>
                  <span class="hint">Saving on close already synced the episode's blockout import with the desk.</span>
                  <button type="button" class="playBtn" @click="reopenStudio">Reopen 3D studio</button>
                </div>
              </template>
              <div v-else class="vpEmpty">
                <span class="cap">3D previs</span>
                <b>{{ sceneId }} · {{ sceneHeading }}</b>
                <span>{{ activeMount ? (activeMount.imported ? `the desk's blockout import points at ${activeMount.imported.sceneKey}, which is not in this workspace` : 'no 3D scene for this scene in this workspace yet') : '' }}</span>
                <span class="hint">Build the 3D previs for {{ sceneId }} from EP{{ episode }}: the studio loads the episode's script, cast and locations, cuts the take grid and writes the blockout files the previs desk imports.</span>
                <button type="button" class="playBtn bootstrapBtn" :disabled="bootstrapping" @click="startBootstrap">
                  {{ bootstrapping ? `Loading EP${episode} into a new 3D scene…` : `New 3D scene + Load episode EP${episode}` }}
                </button>
                <p v-if="bootstrapError" class="pageError" role="alert">{{ bootstrapError }}</p>
              </div>
            </div>
          </div>

          <!-- Previs frame layer: the studio's 2D still for the selected shot -->
          <div v-if="mode === 'frame'" class="frameWrap">
            <img v-if="frameUrl" class="still" :src="frameUrl" :alt="`Previs frame ${selectedShotId}`" />
            <div v-else class="vpEmpty">
              <span class="cap">Previs frame</span>
              <b>{{ selectedShotId }} — no frame yet · {{ selectedShot?.state ?? '' }}</b>
              <span class="hint">The 2D previs frame is rendered on the studio's previs desk; the 3D cut is under 3D previs.</span>
            </div>
          </div>
        </div>

        <!-- ── shot bar: the selected take's blockout numbers ─────────────────────────────── -->
        <div v-if="selectedShot" class="shotbar">
          <b>{{ selectedShot.shotId }}</b>
          <span class="chip">{{ selectedShot.state }}</span>
          <span class="cam">
            {{ selectedShot.duration }}s · {{ selectedShot.sceneId }} · {{ cameraLine(selectedShot) }} · in frame: {{ inFrameLine(selectedShot) }}
          </span>
        </div>

        <!-- ── bottom: storyboard strip, grouped per scene ────────────────────────────────── -->
        <div class="strip" aria-label="Storyboard">
          <div v-if="driftMessage" class="driftChip" role="status" :title="driftMessage">3D timeline out of date — re-cut</div>
          <div v-else-if="blockoutSync.state === 'synced'" class="syncChip" role="status" :title="blockoutSync.scenes.map((s) => `${s.sceneId} ${s.sceneKey}${s.message ? ` — ${s.message}` : ''}`).join('\n')">
            {{ blockoutSync.message }}
          </div>
          <div v-else-if="blockoutSync.state === 'failed'" class="syncFail" role="status" :title="blockoutSync.scenes.map((s) => `${s.sceneId} — ${s.message}`).join('\n')">
            blockout import failed — {{ blockoutSync.message }}
          </div>
          <div v-for="group in sceneGroups" :key="group.sceneId" class="sgrp">
            <div class="sh">{{ group.sceneId }} · {{ group.sceneHeading }} · {{ shotCount(group.shots.length) }}</div>
            <div class="tiles">
              <button
                v-for="shot in group.shots"
                :key="shot.shotId"
                type="button"
                class="stile"
                :class="{ sel: shot.shotId === selectedShotId }"
                :data-state="shot.state"
                :title="`${shot.shotId} · ${shot.duration}s · ${shot.state}`"
                @click="selectShot(shot.shotId)"
              >
                <span class="sid">{{ shot.shotId }}</span>
                <span class="sd">{{ shot.duration }}s</span>
                <span class="ss">{{ shot.state }}</span>
              </button>
            </div>
          </div>
        </div>
      </main>

      <!-- ── right panel: Script | Scene ─────────────────────────────────────────────────── -->
      <aside class="side">
        <div class="sidetabs">
          <button type="button" class="sidetab" :class="{ on: side === 'script' }" @click="side = 'script'">Script</button>
          <button type="button" class="sidetab" :class="{ on: side === 'scene' }" @click="side = 'scene'">Scene</button>
        </div>

        <div v-if="side === 'script'">
          <template v-for="group in sceneGroups" :key="group.sceneId">
            <div class="sceneh">{{ group.sceneId }} · {{ group.sceneHeading }}</div>
            <button
              v-for="shot in group.shots"
              :key="shot.shotId"
              type="button"
              class="sline"
              :class="{ sel: shot.shotId === selectedShotId }"
              :title="shot.prompt"
              @click="selectShot(shot.shotId)"
            >
              <span class="sid">{{ shot.shotId }}</span>{{ takeLine(shot) }}
            </button>
          </template>
        </div>

        <div v-else-if="selectedShot">
          <div class="kv">
            <span class="k">shot</span><span class="v">{{ selectedShot.shotId }} · {{ selectedShot.duration }}s · {{ selectedShot.state }}</span>
            <span class="k">camera</span><span class="v">{{ blockoutOf(selectedShot)?.cameraName || '—' }}</span>
            <span class="k">lens</span><span class="v">{{ lensValue(selectedShot) }}</span>
            <span class="k">height</span><span class="v">{{ heightValue(selectedShot) }}</span>
            <span class="k">distance</span><span class="v">{{ distanceValue(selectedShot) }}</span>
            <span class="k">angle</span><span class="v">{{ blockoutOf(selectedShot)?.angle || '—' }}</span>
            <span class="k">movement</span><span class="v">{{ blockoutOf(selectedShot)?.movement || '—' }}</span>
            <span class="k">cast</span><span class="v">{{ (blockoutOf(selectedShot)?.cast || []).join(', ') || '—' }}</span>
            <span class="k">sceneKey</span><span class="v">{{ blockoutOf(selectedShot)?.sceneKey || '—' }}</span>
            <span class="k">3D scene</span>
            <span class="v">{{ sceneMount?.scenePath || '—' }}<template v-if="blockoutDriftNote"> · {{ blockoutDriftNote }}</template></span>
            <span class="k">take</span>
            <span class="v">{{ filmTakeFor(selectedShot.shotId) ? `film shot ${filmTakeFor(selectedShot.shotId)!.shot} · ${filmTakeFor(selectedShot.shotId)!.start}–${filmTakeFor(selectedShot.shotId)!.end}s` : '—' }}</span>
            <span class="k">in frame</span><span class="v">{{ inFrameLine(selectedShot) }}</span>
          </div>
          <p class="note">blockout numbers are read off the imported trumanMap scene doc — the camera the desk plays back.</p>
        </div>
      </aside>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import studioHost from "./studioHost.vue";

interface PrevisNeed {
  kind: "character" | "location" | "prop";
  label: string;
  name: string;
  recordId: string | null;
  state: string;
  sheetRevision: string | null;
  sheetApprovedAt?: string | null;
}

interface PrevisRef {
  recordId: string;
  kind: string;
  label: string;
  name: string;
  role: string;
  sha256: string;
  revision: string;
}

interface PrevisBlockout {
  cameraName?: string;
  lensMm?: number | null;
  cameraHeightM?: number | null;
  subjectDistanceM?: number | null;
  angle?: string | null;
  movement?: string | null;
  cast?: string[];
  sceneKey?: string;
  seconds?: number;
  note?: string | null;
}

interface PrevisShot {
  shotId: string;
  sceneId: string;
  sceneHeading: string;
  ordinal: number;
  duration: number;
  prompt: string;
  refs?: PrevisRef[];
  inFrame?: string[];
  still?: { state?: string; sha256?: string; w?: number; h?: number } | null;
  blockout?: PrevisBlockout | null;
  state: string;
  locked?: boolean;
}

interface PrevisSceneMount {
  sceneId: string;
  sceneHeading: string;
  shots: number;
  seconds: number;
  imported: { sceneKey: string; shots: number; seconds: number; docSha256: string; cameras: number | null } | null;
  nodeId: string | null;
  scenePath: string | null;
  blockoutSceneKey: string | null;
  exists: boolean;
  sourceEpisode: number | null;
  sourceTitle: string | null;
  takeCutShots: number | null;
  objects: number | null;
  cameras: number | null;
}

interface PrevisView {
  project: { id: string; title: string };
  projectId: string;
  episode: { index: number; id: string; duration: number; shots: number };
  aspect: string;
  targetSeconds: number;
  needs: PrevisNeed[];
  shots: PrevisShot[];
  blockout?: { imports: Array<{ sceneId: string; sceneKey: string; shots: number; seconds: number; docSha256: string }> };
  scenes: PrevisSceneMount[];
}

interface PrevisEpisodePlan {
  project: { id: string; title: string };
  targetSeconds: number;
  episodes: Array<{ index: number; id: string; shots: number; duration: number; beats: number }>;
}

interface BlockoutSyncState {
  state: "idle" | "syncing" | "synced" | "drift" | "failed" | "unavailable" | "no_blockouts";
  at: string;
  message: string;
  scenes: Array<{ sceneId: string; sceneKey: string; state: string; shots?: number; seconds?: number; message?: string }>;
}

interface StudioState {
  open?: boolean;
  film?: { shots?: Array<{ shot: number; camera: string; start: number; end: number }> };
  blockoutSync?: BlockoutSyncState;
}

/** Same event name the trumanMap node's blockoutSync.ts dispatches (packages/nodes/trumanMap/src/blockoutSync.ts). */
const BLOCKOUT_SYNC_EVENT = "mymypanda:trumanmap-blockout-sync";
/** The studio's 'Load episode…' record route: where a scene without an episode source is built from. */
const CHARACTER_VIEWS = [
  { role: "pose.front", label: "front" },
  { role: "turn.threeQuarter", label: "three-quarter" },
  { role: "turn.side", label: "side" },
  { role: "turn.back", label: "back" },
] as const;
/** template alias: the 4-up card of one character sheet, in the order the rail draws it */
const characterViews = CHARACTER_VIEWS;

const route = useRoute();
const router = useRouter();
const directory = computed(() => String(route.query.directory ?? ""));
const episode = computed(() => {
  const value = Number(route.query.episode ?? 16);
  return Number.isFinite(value) && value >= 1 ? Math.trunc(value) : 16;
});

const view = shallowRef<PrevisView | null>(null);
const plan = shallowRef<PrevisEpisodePlan | null>(null);
const loading = ref(true);
const loadError = ref("");
const selectedShotId = ref(String(route.query.shot ?? ""));
const mode = ref<"3d" | "frame">("3d");
const side = ref<"script" | "scene">("script");
const images = reactive<Record<string, string>>({});
const pendingImages = new Set<string>();
const studioHostRef = ref<InstanceType<typeof studioHost> | null>(null);
const studioReady = ref(false);
const studioOpen = ref(true);
const studioError = ref("");
/** The previs page's bootstrap: a freshly minted node id while the 3D scene is being built from the episode. */
const bootstrap = ref<{ nodeId: string; sceneId: string } | null>(null);
const bootstrapping = ref(false);
const bootstrapError = ref("");
const playing = ref(false);
const filmShots = shallowRef<Array<{ shot: number; camera: string; start: number; end: number }>>([]);
const blockoutSync = shallowRef<BlockoutSyncState>({ state: "idle", at: "", message: "", scenes: [] });
let loadSequence = 0;

const projectTitle = computed(() => view.value?.project?.title || plan.value?.project?.title || directory.value.split("/").filter(Boolean).pop() || "Previs workspace");
const episodes = computed(() => plan.value?.episodes ?? []);
const characters = computed(() => (view.value?.needs ?? []).filter((need) => need.kind === "character"));
const locations = computed(() => (view.value?.needs ?? []).filter((need) => need.kind === "location"));
const props = computed(() => (view.value?.needs ?? []).filter((need) => need.kind === "prop"));
const sceneMounts = computed(() => view.value?.scenes ?? []);

const selectedShot = computed(() => view.value?.shots.find((shot) => shot.shotId === selectedShotId.value) ?? null);
const sceneId = computed(() => selectedShot.value?.sceneId ?? sceneMounts.value[0]?.sceneId ?? "");
const sceneHeading = computed(() => sceneMounts.value.find((mount) => mount.sceneId === sceneId.value)?.sceneHeading ?? selectedShot.value?.sceneHeading ?? "");
const sceneMount = computed(() => sceneMounts.value.find((mount) => mount.sceneId === sceneId.value) ?? null);
/** The scene document is readable in this workspace (the studio can mount on it). */
function mountReady(mount: PrevisSceneMount | null | undefined): boolean {
  return !!(mount && mount.exists && mount.nodeId && mount.scenePath);
}
/**
 * The mount the 3D viewport renders: the workspace's own scene, or the freshly minted node of a
 * "New 3D scene + Load episode" bootstrap (no scene.json yet; the node creates it on the first save).
 */
const activeMount = computed<PrevisSceneMount | null>(() => {
  const real = sceneMount.value;
  if (mountReady(real)) return real;
  if (!bootstrap.value) return real;
  return {
    sceneId: bootstrap.value.sceneId || sceneId.value,
    sceneHeading: real?.sceneHeading ?? sceneHeading.value,
    shots: real?.shots ?? 0,
    seconds: real?.seconds ?? 0,
    imported: real?.imported ?? null,
    nodeId: bootstrap.value.nodeId,
    scenePath: `assets/${bootstrap.value.nodeId}/scene.json`,
    blockoutSceneKey: null,
    exists: true,
    sourceEpisode: episode.value,
    sourceTitle: null,
    sourceLoadedAt: null,
    takeCutShots: null,
    objects: real?.objects ?? null,
    cameras: real?.cameras ?? null,
  };
});
/** true while studioHost mounts a brand-new scene document (mount it without trumanMapPath). */
const mountIsBootstrap = computed(() => !!bootstrap.value && activeMount.value?.nodeId === bootstrap.value.nodeId && !mountReady(sceneMount.value));
const mountNeedsLoad = computed(() => !!activeMount.value && activeMount.value.sourceEpisode !== episode.value);
const blockoutDriftNote = computed(() => (blockoutSync.value.state === "drift" ? "3D timeline out of date — re-cut" : ""));

const sceneGroups = computed(() => {
  const shots = view.value?.shots ?? [];
  const groups: Array<{ sceneId: string; sceneHeading: string; shots: PrevisShot[] }> = [];
  for (const mount of sceneMounts.value) {
    groups.push({ sceneId: mount.sceneId, sceneHeading: mount.sceneHeading, shots: shots.filter((shot) => shot.sceneId === mount.sceneId) });
  }
  // A scene in the slate that the mount table did not carry (should not happen) still gets a group.
  for (const shot of shots) {
    if (!groups.some((group) => group.sceneId === shot.sceneId)) {
      groups.push({ sceneId: shot.sceneId, sceneHeading: shot.sceneHeading, shots: shots.filter((item) => item.sceneId === shot.sceneId) });
    }
  }
  return groups.filter((group) => group.shots.length > 0);
});

const modeNote = computed(() =>
  mode.value === "3d"
    ? `${sceneId.value} · the trumanMap Blockout Previs scene, in this page (no canvas)`
    : "the studio's 2D still for the selected take",
);
const driftMessage = computed(() => (blockoutSync.value.state === "drift" ? blockoutSync.value.message || "3D timeline out of date — re-cut" : ""));

const frameUrl = computed(() => {
  const shot = selectedShot.value;
  if (!shot) return "";
  return images[`still:${shot.shotId}:${episode.value}`] ?? "";
});

function shortRev(value: string | null | undefined): string {
  return String(value ?? "").slice(0, 8) || "—";
}

function refCount(recordId: string | null): number {
  if (!recordId) return 0;
  return (view.value?.shots ?? []).filter((shot) => (shot.refs ?? []).some((ref) => ref.recordId === recordId)).length;
}

/** "1 shot" / "N shots" — a rail card or a one-take group must not read "1 shots". */
function shotCount(n: number): string {
  return `${n} shot${n === 1 ? "" : "s"}`;
}

function needName(recordId: string): string {
  const need = (view.value?.needs ?? []).find((item) => item.recordId === recordId);
  return need ? need.label : recordId;
}

function blockoutOf(shot: PrevisShot): PrevisBlockout | null {
  return shot.blockout ?? null;
}

function takeLine(shot: PrevisShot): string {
  const lines = String(shot.prompt ?? "").split("\n").map((line) => line.trim()).filter(Boolean);
  return lines.length > 1 ? lines.slice(1).join(" ") : (lines[0] ?? "");
}

function cameraLine(shot: PrevisShot): string {
  const blockout = blockoutOf(shot) ?? {};
  const parts = [
    blockout.angle,
    blockout.movement,
    blockout.lensMm != null ? `${blockout.lensMm}mm` : null,
    blockout.cameraHeightM != null ? `${blockout.cameraHeightM}m high` : null,
    blockout.subjectDistanceM != null ? `${blockout.subjectDistanceM}m dist` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "camera —";
}

function inFrameLine(shot: PrevisShot): string {
  const names = (shot.inFrame ?? []).map(needName);
  return names.length ? names.join(", ") : "—";
}

function lensValue(shot: PrevisShot): string {
  const value = blockoutOf(shot)?.lensMm;
  return value != null ? `${value} mm` : "— mm";
}

function heightValue(shot: PrevisShot): string {
  const value = blockoutOf(shot)?.cameraHeightM;
  return value != null ? `${value} m` : "— m";
}

function distanceValue(shot: PrevisShot): string {
  const value = blockoutOf(shot)?.subjectDistanceM;
  return value != null ? `${value} m` : "— m";
}

function filmTakeFor(shotId: string) {
  return filmShots.value.find((entry) => entry.camera === shotId || entry.camera.startsWith(`${shotId} · `)) ?? null;
}

async function fetchData<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: "no-store" });
  const payload = (await response.json().catch(() => null)) as { data?: T; message?: string; error?: string } | null;
  if (!response.ok || !payload || payload.data === undefined || payload.data === null) {
    throw new Error(payload?.message || payload?.error || `HTTP ${response.status}`);
  }
  return payload.data;
}

function clearImages() {
  for (const key of Object.keys(images)) {
    URL.revokeObjectURL(images[key]!);
    delete images[key];
  }
  pendingImages.clear();
}

async function loadImage(key: string, url: string) {
  if (images[key] || pendingImages.has(key)) return;
  pendingImages.add(key);
  try {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) return;
    const blob = await response.blob();
    if (!blob.size) return;
    images[key] = URL.createObjectURL(blob);
  } catch {
    /* a missing view is a blank tile — the card still names the record */
  } finally {
    pendingImages.delete(key);
  }
}

function sheetViewUrl(kind: "character" | "location", recordId: string, role: string, width: number): string {
  const query = new URLSearchParams({ directory: directory.value, kind, id: recordId, role, w: String(width) });
  return `/api/ai/aics/sheet-view?${query.toString()}`;
}

function stillUrl(shotId: string): string {
  const query = new URLSearchParams({ directory: directory.value, episode: String(episode.value) });
  return `/api/ai/aics/previs/still/${encodeURIComponent(shotId)}.png?${query.toString()}`;
}

function loadRailImages() {
  for (const need of characters.value) {
    if (!need.recordId) continue;
    for (const view_ of CHARACTER_VIEWS) {
      void loadImage(`char:${need.recordId}:${view_.role}`, sheetViewUrl("character", need.recordId, view_.role, 320));
    }
  }
  for (const need of locations.value) {
    if (!need.recordId) continue;
    void loadImage(`loc:${need.recordId}:plate.master`, sheetViewUrl("location", need.recordId, "plate.master", 320));
  }
}

function loadStillIfReady() {
  const shot = selectedShot.value;
  if (!shot) return;
  if (shot.still?.state === "ready") {
    void loadImage(`still:${shot.shotId}:${episode.value}`, stillUrl(shot.shotId));
  }
}

async function load() {
  if (!directory.value) {
    loadError.value = "This page needs a workspace project directory (?directory=…&episode=16).";
    loading.value = false;
    return;
  }
  const sequence = ++loadSequence;
  loading.value = true;
  loadError.value = "";
  try {
    const [nextView, nextPlan] = await Promise.all([
      fetchData<PrevisView>(`/api/ai/aics/previs?${new URLSearchParams({ directory: directory.value, episode: String(episode.value) })}`),
      fetchData<PrevisEpisodePlan>(`/api/ai/aics/episode-plan?${new URLSearchParams({ directory: directory.value })}`),
    ]);
    if (sequence !== loadSequence) return;
    clearImages();
    view.value = nextView;
    plan.value = nextPlan;
    studioReady.value = false;
    studioEverOpen.value = false;
    studioError.value = "";
    playing.value = false;
    filmShots.value = [];
    blockoutSync.value = { state: "idle", at: "", message: "", scenes: [] };
    const shotIds = new Set(nextView.shots.map((shot) => shot.shotId));
    if (!selectedShotId.value || !shotIds.has(selectedShotId.value)) {
      // ?scene=SC19 (no ?shot) selects that scene's first take; otherwise the episode's first take.
      const queryScene = typeof route.query.scene === "string" ? route.query.scene : "";
      const firstOfScene = queryScene ? nextView.shots.find((shot) => shot.sceneId === queryScene) : undefined;
      selectedShotId.value = firstOfScene?.shotId ?? nextView.shots[0]?.shotId ?? "";
    }
    loadRailImages();
    loadStillIfReady();
  } catch (error) {
    if (sequence !== loadSequence) return;
    loadError.value = error instanceof Error ? error.message : String(error);
    view.value = null;
  } finally {
    if (sequence === loadSequence) loading.value = false;
  }
}

async function reloadView() {
  if (!directory.value) return;
  try {
    const nextView = await fetchData<PrevisView>(`/api/ai/aics/previs?${new URLSearchParams({ directory: directory.value, episode: String(episode.value) })}`);
    if (view.value) view.value = nextView;
    loadStillIfReady();
  } catch {
    /* a view refresh never blanks a working page */
  }
}

function onEpisodeChange(event: Event) {
  const value = Number((event.target as HTMLSelectElement).value);
  if (!Number.isFinite(value) || value === episode.value) return;
  void router.replace({ path: "/previs", query: { ...route.query, directory: directory.value, episode: String(value), shot: undefined, scene: undefined } });
}

function selectScene(targetSceneId: string) {
  const first = (view.value?.shots ?? []).find((shot) => shot.sceneId === targetSceneId);
  if (first) selectShot(first.shotId);
}

function selectShot(shotId: string) {
  if (!shotId || !(view.value?.shots ?? []).some((shot) => shot.shotId === shotId)) return;
  selectedShotId.value = shotId;
  void loadStillIfReady();
  if (mode.value === "3d") void syncStudioToShot(shotId);
}

/* ── the trumanMap studio (node tools through the hidden host) ─────────────────────────────── */

const studioEverOpen = ref(false);

/**
 * Read the studio's own state (editorState through the node tool). The node opens its editor on
 * mount, so the first read can arrive a moment before `editing` flips true — retry briefly until
 * the studio has opened once, and only treat `open: false` as "the operator closed it" after that.
 */
async function refreshStudioState(attempt = 0): Promise<StudioState | null> {
  const host = studioHostRef.value;
  if (!host) return null;
  try {
    const state = (await host.callTool("editorState", { objects: false })) as StudioState | null;
    if (!state) return null;
    if (state.open === false && !studioEverOpen.value && attempt < 60) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      if (!studioHostRef.value) return state;
      return refreshStudioState(attempt + 1);
    }
    if (state.open !== false) studioEverOpen.value = true;
    studioOpen.value = state.open !== false;
    if (state.film?.shots) filmShots.value = state.film.shots;
    if (state.blockoutSync) blockoutSync.value = state.blockoutSync;
    studioError.value = "";
    return state;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // While the 3D viewport is still building the node tool rejects with a transient message; keep
    // the viewport state rather than blanking the studio.
    if (/没有|not|尚未|未注册|已关闭/i.test(message)) studioError.value = message;
    return null;
  }
}

function onStudioReady() {
  studioReady.value = true;
  studioOpen.value = true;
  studioError.value = "";
  if (bootstrap.value && bootstrapping.value) {
    void runBootstrapLoad();
    return;
  }
  void refreshStudioState().then(() => {
    if (selectedShotId.value && mode.value === "3d") void syncStudioToShot(selectedShotId.value);
  });
}

/**
 * "New 3D scene + Load episode": mint a node id, mount the studio on it (no scene document yet) and
 * let the node's own Load-episode path build the scene, save it and fire the desk's blockout import.
 */
function startBootstrap() {
  if (bootstrapping.value || bootstrap.value) return;
  bootstrap.value = { nodeId: crypto.randomUUID(), sceneId: sceneId.value || sceneMounts.value[0]?.sceneId || "" };
  bootstrapping.value = true;
  bootstrapError.value = "";
  studioReady.value = false;
  studioEverOpen.value = false;
  studioOpen.value = true;
  studioError.value = "";
  playing.value = false;
  filmShots.value = [];
  blockoutSync.value = { state: "idle", at: "", message: "", scenes: [] };
}

/** Drive editorLoadEpisode (the node's Load episode path), waiting out its background job, then re-read the view. */
async function runBootstrapLoad() {
  const host = studioHostRef.value;
  const pending = bootstrap.value;
  if (!host || !pending) return;
  bootstrapError.value = "";
  try {
    let result = (await host.callTool("editorLoadEpisode", { episode: episode.value })) as Record<string, unknown> | null;
    for (let rounds = 0; result && typeof result === "object" && (result as { running?: boolean }).running && (result as { jobId?: string }).jobId; rounds++) {
      if (rounds >= 12) throw new Error("The Load episode job is still running.");
      result = (await host.callTool("editorWait", { jobId: (result as { jobId: string }).jobId, seconds: 100 })) as Record<string, unknown> | null;
    }
    if (result && typeof result === "object" && result.blockoutSync && typeof result.blockoutSync === "object") {
      blockoutSync.value = result.blockoutSync as BlockoutSyncState;
    }
    await reloadView();
    const mounted = (view.value?.scenes ?? []).find((mount) => mount.nodeId === pending.nodeId && mountReady(mount));
    if (!mounted) {
      bootstrapError.value = `The 3D scene was built (assets/${pending.nodeId}/scene.json) but this page does not list it yet — reload to see it.`;
    }
  } catch (error) {
    bootstrapError.value = error instanceof Error ? error.message : String(error);
  } finally {
    bootstrapping.value = false;
    await refreshStudioState();
    if (selectedShotId.value && mode.value === "3d") void syncStudioToShot(selectedShotId.value);
  }
}

function onStudioFailed(message: string) {
  studioReady.value = false;
  studioError.value = message;
}

async function syncStudioToShot(shotId: string) {
  const host = studioHostRef.value;
  if (!host || !studioReady.value || !studioOpen.value) return;
  try {
    if (!filmShots.value.length) {
      const state = await refreshStudioState();
      if (!state?.film?.shots?.length) return;
    }
    const entry = filmTakeFor(shotId);
    if (!entry) return;
    await host.callTool("editorSelect", { shot: entry.shot });
  } catch (error) {
    studioError.value = error instanceof Error ? error.message : String(error);
  }
}

async function togglePlay() {
  const host = studioHostRef.value;
  if (!host) return;
  try {
    const result = (await host.callTool("editorPlayback", { action: playing.value ? "pause" : "play" })) as { running?: boolean } | null;
    playing.value = result?.running ?? !playing.value;
  } catch (error) {
    studioError.value = error instanceof Error ? error.message : String(error);
  }
}

async function reopenStudio() {
  const host = studioHostRef.value;
  if (!host) return;
  try {
    await host.callTool("editorOpen", {});
    studioOpen.value = true;
    await refreshStudioState();
  } catch (error) {
    studioError.value = error instanceof Error ? error.message : String(error);
  }
}

function onBlockoutSync(event: Event) {
  const detail = (event as CustomEvent<BlockoutSyncState>).detail;
  if (!detail || typeof detail.state !== "string") return;
  blockoutSync.value = detail;
  // A synced import rewrote the desk's per-shot blockout rows for this episode: re-read the view so
  // the shot bar / Scene tab show the numbers the desk now holds.
  if (detail.state === "synced") void reloadView();
  // The sync fires after a save — which is also what closing the studio does. Re-read the studio's
  // own state so a closed editor shows the Reopen panel instead of a blank viewport.
  if (studioEverOpen.value) void refreshStudioState();
}

watch(selectedShotId, () => {
  void loadStillIfReady();
});

// Coming back from the Previs frame tab re-snaps the 3D studio to the selected take: the selection
// can move while the frame tab is up (the strip and script still select shots there), and the
// studio keeps playing on the hidden monitor.
watch(mode, (next) => {
  if (next === "3d" && selectedShotId.value) void syncStudioToShot(selectedShotId.value);
});

// A different trumanMap node (another scene's 3D document) mounts a fresh studio: wait for its
// tools again and re-read its film programme. Two scenes on ONE node (the take cut writes one scene
// with both sets) keep the host mounted and only re-snap the viewport to the scene's first take.
watch(
  () => activeMount.value?.nodeId ?? "",
  (next, previous) => {
    if (!next || next === previous) return;
    studioReady.value = false;
    studioEverOpen.value = false;
    studioOpen.value = true;
    filmShots.value = [];
    playing.value = false;
    studioError.value = "";
  },
);

watch([directory, episode], () => {
  bootstrap.value = null;
  bootstrapping.value = false;
  bootstrapError.value = "";
  selectedShotId.value = String(route.query.shot ?? "");
  void load();
});

onMounted(() => {
  window.addEventListener(BLOCKOUT_SYNC_EVENT, onBlockoutSync);
  void load();
});

onBeforeUnmount(() => {
  window.removeEventListener(BLOCKOUT_SYNC_EVENT, onBlockoutSync);
  clearImages();
});
</script>

<style lang="scss" scoped>
.previsPage {
  --pv-bg: var(--el-bg-color);
  --pv-panel: color-mix(in srgb, var(--el-text-color-primary) 4%, var(--el-bg-color));
  --pv-card: color-mix(in srgb, var(--el-text-color-primary) 5%, var(--el-bg-color));
  --pv-line: color-mix(in srgb, var(--el-text-color-primary) 12%, transparent);
  --pv-fg: var(--el-text-color-primary);
  --pv-dim: var(--el-text-color-secondary);
  --pv-faint: var(--el-text-color-placeholder);
  --pv-acc: var(--el-color-primary);
  --pv-ok: var(--el-color-success);
  --pv-warn: var(--el-color-warning);
  --pv-bad: var(--el-color-danger);
  --pv-auto: var(--el-color-primary);
  --pv-mono: ui-monospace, SFMono-Regular, Menlo, monospace;

  display: flex;
  flex-direction: column;
  height: calc(100vh - var(--titleBarHeight, 0px));
  min-height: 0;
  overflow: hidden;
  background: var(--pv-bg);
  color: var(--pv-fg);
  font-size: 12.5px;
  line-height: 1.45;

  button { font: inherit; color: inherit; background: none; border: none; padding: 0; cursor: pointer; }
  .chip { display: inline-flex; align-items: center; border: 1px solid var(--pv-line); border-radius: 99px; padding: 1px 7px; font: 10px var(--pv-mono); color: var(--pv-dim); white-space: nowrap; }
  .chip.ok { color: var(--pv-ok); border-color: color-mix(in srgb, var(--pv-ok) 45%, var(--pv-line)); }
  .chip.warn { color: var(--pv-warn); border-color: color-mix(in srgb, var(--pv-warn) 45%, var(--pv-line)); }
  .cap { font: 10px/1 var(--pv-mono); letter-spacing: 0.09em; text-transform: uppercase; color: var(--pv-dim); }
  .sp { flex: 1; }

  .top {
    display: flex; align-items: center; gap: 16px; flex: none;
    padding: 7px 14px; border-bottom: 1px solid var(--pv-line); background: var(--pv-panel);

    .title { font-weight: 650; font-size: 13.5px; max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .stages { display: flex; gap: 6px; align-items: center; margin-left: 12px; font: 10.5px var(--pv-mono); letter-spacing: 0.08em; color: var(--pv-faint);
      span { padding: 4px 8px; border-radius: 6px; }
      .on { color: var(--pv-fg); background: color-mix(in srgb, var(--pv-acc) 24%, transparent); border: 1px solid color-mix(in srgb, var(--pv-acc) 55%, var(--pv-line)); }
      .sep { color: var(--pv-faint); padding: 0; }
    }
    .episodeSelect { background: var(--pv-card); border: 1px solid var(--pv-line); border-radius: 7px; color: var(--pv-fg); font: 11px var(--pv-mono); padding: 4px 6px; max-width: 260px; }
  }

  .pageError { margin: 24px auto; max-width: 640px; color: var(--pv-bad); }
  .pageLoading { margin: 40px auto; color: var(--pv-dim); font: 11px var(--pv-mono); }

  .work { flex: 1; display: grid; grid-template-columns: 252px minmax(0, 1fr) 300px; min-height: 0; }

  .rail, .side { overflow: auto; background: var(--pv-panel); padding: 10px 10px 20px; }
  .rail { border-right: 1px solid var(--pv-line); }
  .side { border-left: 1px solid var(--pv-line); }
  .rail h3, .side h3 { margin: 0 0 6px; font: 10px var(--pv-mono); letter-spacing: 0.09em; text-transform: uppercase; color: var(--pv-dim); font-weight: 500; }
  .rail .grp { margin-bottom: 14px; }

  .card { border: 1px solid var(--pv-line); border-radius: 9px; background: var(--pv-card); margin: 0 0 8px; overflow: hidden;
    .ch { display: flex; align-items: center; gap: 6px; padding: 6px 8px 4px;
      b { font-size: 12px; font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .chip { margin-left: auto; flex: none; }
    }
    .v4 { display: grid; grid-template-columns: repeat(4, 1fr); gap: 2px; padding: 2px; background: color-mix(in srgb, var(--pv-fg) 6%, transparent);
      img { display: block; width: 100%; height: 86px; object-fit: contain; background: color-mix(in srgb, var(--pv-fg) 4%, transparent); }
    }
    .plate { padding: 2px; background: color-mix(in srgb, var(--pv-fg) 6%, transparent);
      img { display: block; width: 100%; height: 76px; object-fit: contain; }
    }
    .cf { display: flex; justify-content: space-between; gap: 6px; padding: 5px 8px 6px; color: var(--pv-dim); font: 10px var(--pv-mono); }
  }
  .rail .none { color: var(--pv-faint); font-size: 11px; padding: 2px 0 6px; margin: 0; }

  .stage { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
  .subtabs { display: flex; gap: 6px; align-items: center; flex: none; padding: 6px 10px; border-bottom: 1px solid var(--pv-line);
    .stab { border: 1px solid var(--pv-line); border-radius: 99px; padding: 2px 10px; font: 11px var(--pv-mono); color: var(--pv-dim);
      &.on { color: var(--pv-fg); background: color-mix(in srgb, var(--pv-acc) 24%, transparent); border-color: var(--pv-acc); }
    }
    .playBtn { border: 1px solid var(--pv-line); border-radius: 99px; padding: 2px 10px; font: 11px var(--pv-mono); color: var(--pv-fg);
      &:hover { border-color: var(--pv-acc); } }
    .note { font: 10px var(--pv-mono); color: var(--pv-faint); margin-left: 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 46%; }
  }

  .viewport { position: relative; flex: 1; min-height: 0; overflow: hidden; border-bottom: 1px solid var(--pv-line); background: color-mix(in srgb, var(--pv-fg) 4%, var(--pv-bg)); }

  .tp3d { position: absolute; inset: 0; display: flex; flex-direction: column; min-height: 0;
    &.behind { visibility: hidden; }
    .sceneTabs { display: flex; align-items: center; gap: 6px; flex: none; padding: 5px 10px; border-bottom: 1px solid var(--pv-line);
      .sceneTab { border: 1px solid var(--pv-line); border-radius: 6px; padding: 2px 9px; font: 10.5px var(--pv-mono); color: var(--pv-dim); white-space: nowrap;
        &.on { color: var(--pv-fg); border-color: var(--pv-acc); background: color-mix(in srgb, var(--pv-acc) 18%, transparent); }
      }
      .mountNote { font: 10px var(--pv-mono); color: var(--pv-faint); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    }
    .studioWrap { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }
    .loadBanner { flex: none; padding: 5px 10px; border-bottom: 1px solid var(--pv-line); background: color-mix(in srgb, var(--pv-warn) 14%, transparent); color: var(--pv-fg); font-size: 11.5px; }
    .studioToast { position: absolute; left: 10px; bottom: 10px; max-width: 60%; padding: 4px 9px; border-radius: 6px; font-size: 11px;
      background: color-mix(in srgb, var(--pv-bad) 18%, var(--pv-bg)); border: 1px solid color-mix(in srgb, var(--pv-bad) 45%, var(--pv-line)); }
  }

  .frameWrap { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; overflow: hidden; background: color-mix(in srgb, var(--pv-fg) 6%, var(--pv-bg));
    .still { max-width: 100%; max-height: 100%; object-fit: contain; display: block; }
  }

  .vpEmpty.closedStudio { position: absolute; inset: 0; background: color-mix(in srgb, var(--pv-fg) 4%, var(--pv-bg)); }
  .vpEmpty { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; padding: 24px; text-align: center; color: var(--pv-dim); font: 11px/1.7 var(--pv-mono);
    b { color: var(--pv-fg); font-size: 13px; }
    .hint { max-width: 460px; color: var(--pv-faint); }
    .bootstrapBtn { margin-top: 6px; border: 1px solid var(--pv-acc); border-radius: 99px; padding: 5px 14px; background: transparent; color: var(--pv-fg); font: 11.5px var(--pv-mono); cursor: pointer;
      &:hover:not(:disabled) { background: color-mix(in srgb, var(--pv-acc) 22%, transparent); }
      &:disabled { opacity: 0.6; cursor: progress; }
    }
  }

  .shotbar { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; flex: none; padding: 6px 12px; border-bottom: 1px solid var(--pv-line); background: var(--pv-panel);
    b { font-size: 12.5px; }
    .cam { color: var(--pv-dim); font: 10.5px var(--pv-mono); }
  }

  .strip { flex: none; max-height: 34%; overflow: auto; padding: 6px 10px 10px; background: var(--pv-bg);
    .driftChip, .syncChip, .syncFail { display: inline-flex; align-items: center; margin: 0 0 6px; padding: 2px 9px; border-radius: 99px; font: 10.5px var(--pv-mono); white-space: nowrap; }
    .driftChip { color: var(--pv-fg); border: 1px solid color-mix(in srgb, var(--pv-bad) 55%, var(--pv-line)); background: color-mix(in srgb, var(--pv-bad) 16%, transparent); }
    .syncChip { color: var(--pv-ok); border: 1px solid color-mix(in srgb, var(--pv-ok) 45%, var(--pv-line)); }
    .syncFail { color: var(--pv-bad); border: 1px solid color-mix(in srgb, var(--pv-bad) 45%, var(--pv-line)); }
    .sgrp { margin-bottom: 6px; }
    .sh { font: 10px var(--pv-mono); letter-spacing: 0.05em; color: var(--pv-dim); padding: 2px 2px 3px; border-top: 2px solid color-mix(in srgb, var(--pv-acc) 45%, var(--pv-line)); margin-bottom: 3px; }
    .tiles { display: flex; gap: 4px; flex-wrap: nowrap; }
    .stile { flex: none; width: 58px; border: 1px solid var(--pv-line); border-radius: 6px; padding: 4px 5px; background: var(--pv-card); text-align: left;
      &:hover { border-color: color-mix(in srgb, var(--pv-fg) 30%, var(--pv-line)); }
      &.sel { border-color: var(--pv-acc); outline: 1px solid var(--pv-acc); }
      .sid { display: block; font: 10.5px var(--pv-mono); color: var(--pv-fg); }
      .sd { display: block; font: 9px var(--pv-mono); color: var(--pv-dim); }
      .ss { display: block; font: 8.5px var(--pv-mono); text-transform: uppercase; letter-spacing: 0.04em; color: var(--pv-dim); }
      &[data-state="framed"] .ss { color: var(--pv-auto); }
      &[data-state="approved"] .ss { color: var(--pv-ok); }
    }
  }

  .sidetabs { display: flex; gap: 4px; margin-bottom: 8px;
    .sidetab { border: 1px solid var(--pv-line); border-radius: 6px; padding: 2px 10px; font: 10.5px var(--pv-mono); color: var(--pv-dim);
      &.on { color: var(--pv-fg); background: color-mix(in srgb, var(--pv-acc) 22%, transparent); border-color: var(--pv-acc); }
    }
  }
  .sline { display: block; width: 100%; text-align: left; padding: 3px 4px; border-radius: 5px; margin: 0 0 1px; font-size: 12px; line-height: 1.45;
    &:hover { background: color-mix(in srgb, var(--pv-fg) 6%, transparent); }
    &.sel { background: color-mix(in srgb, var(--pv-acc) 18%, transparent); }
    .sid { font: 10px var(--pv-mono); color: var(--pv-dim); margin-right: 5px; }
  }
  .sceneh { font: 10px var(--pv-mono); letter-spacing: 0.06em; color: var(--pv-dim); margin: 10px 0 3px; }
  .sceneh:first-child { margin-top: 0; }
  .kv { display: grid; grid-template-columns: 84px 1fr; gap: 2px 8px; font-size: 11.5px;
    .k { color: var(--pv-dim); font: 10px var(--pv-mono); }
    .v { font: 10.5px var(--pv-mono); overflow-wrap: anywhere; }
  }
  .note { font-size: 10.5px; color: var(--pv-faint); margin-top: 10px; }

  @media (max-width: 1100px) {
    .work { grid-template-columns: 200px minmax(0, 1fr) 250px; }
  }
}
</style>
