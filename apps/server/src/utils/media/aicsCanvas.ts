import { basename, dirname, join } from "node:path";
import { mkdir, readFile, writeAtomic } from "@mymypanda/file";
import { AicsClient, ControlPlaneError, type CanvasDocument, type CanvasShotInput } from "../../../../../aics/api-client.ts";
import { isSaasEnabled, resolveSaasMode } from "../../../../../aics/saas.ts";
import { currentSaasWorkspaceId } from "../../../../../aics/request-context.ts";

/**
 * The canvas document + shot-list proxy backend (ADR-0001).
 *
 * The fork holds no signing key and no canvas state of its own: every call takes the verified
 * workspace token off the request and forwards it unchanged through `AicsClient`, so the control
 * plane remains the only authority for the document (`getCanvas`/`putCanvas`), the shot rows
 * (`syncCanvasShots`) and the document revision. The local binding file only remembers which
 * control-plane project a local project directory belongs to — it is a pointer that can be rebuilt
 * from the project title, not shot or canvas state.
 */
function clientFor(authorization: string): AicsClient {
  const saas = resolveSaasMode(process.env);
  if (!saas.enabled || !saas.apiUrl) {
    throw Object.assign(new Error("AICS_API_URL is required for the canvas gateway"), { status: 503 });
  }
  return new AicsClient({ baseUrl: saas.apiUrl, authorization });
}

interface ProjectBinding {
  projectId: string;
  title: string;
}
type ProjectBindings = Record<string, ProjectBinding>;

/**
 * The local pointer file (never canvas or shot content).
 *
 * In SaaS mode it is PER WORKSPACE — `<data>/workspaces/<workspaceId>/aicsProjects.json` — so one
 * tenant's directory → project bindings are never readable or writable by another tenant's token.
 * The workspace id comes from the AsyncLocalStorage context `createSaasAuth` opens for the request
 * (`currentSaasWorkspaceId()`); with SaaS on and no verified request context the call is refused
 * instead of falling back to the shared legacy file.
 *
 * Non-SaaS modes keep the legacy `<data>/aicsProjects.json` unchanged (desktop / standalone installs).
 */
function bindingsPath(): string {
  const dataDirectory = process.env.TOONFLOW_DATA_DIR ?? join(process.cwd(), "data");
  if (isSaasEnabled()) {
    const workspaceId = currentSaasWorkspaceId();
    if (!workspaceId) {
      throw Object.assign(new Error("this route requires a verified workspace token (SaaS mode)"), {
        status: 401, code: "unauthenticated", aicsError: "unauthenticated",
      });
    }
    return join(dataDirectory, "workspaces", workspaceId, "aicsProjects.json");
  }
  return join(dataDirectory, "aicsProjects.json");
}

async function readBindings(): Promise<ProjectBindings> {
  try {
    const parsed = JSON.parse(await readFile(bindingsPath(), "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const bindings: ProjectBindings = {};
    for (const [directory, value] of Object.entries(parsed as Record<string, unknown>)) {
      const entry = value as Partial<ProjectBinding> | null;
      if (entry && typeof entry.projectId === "string" && typeof entry.title === "string") {
        bindings[directory] = { projectId: entry.projectId, title: entry.title };
      }
    }
    return bindings;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

async function writeBindings(bindings: ProjectBindings): Promise<void> {
  const path = bindingsPath();
  await mkdir(dirname(path), { recursive: true });
  await writeAtomic(path, `${JSON.stringify(bindings, null, 2)}\n`);
}

const resolving = new Map<string, Promise<ProjectBinding>>();

/**
 * Bind a local project directory (already canonicalised by `resolveWorkspace`) to its
 * control-plane project. The binding is verified against the control plane; when it is absent or
 * stale the project is recovered by title when exactly one matches, otherwise created.
 */
export function resolveAicsProject(directory: string, authorization: string): Promise<ProjectBinding> {
  const inflight = resolving.get(directory);
  if (inflight) return inflight;
  const task = (async () => {
    const client = clientFor(authorization);
    const bindings = await readBindings();
    const bound = bindings[directory];
    if (bound) {
      try {
        const project = await client.getProject(bound.projectId);
        return { projectId: project.id, title: project.title };
      } catch (error) {
        // a deleted or foreign project pointer is dropped and rebuilt, never trusted blind
        if (!(error instanceof ControlPlaneError) || error.status !== 404) throw error;
        delete bindings[directory];
      }
    }
    const title = basename(directory) || "Project";
    const listing = await client.listProjects();
    const matches = listing.projects.filter((project) => project.title === title);
    const projectId = matches.length === 1 ? matches[0]!.id : (await client.createProject({ title })).id;
    const binding = { projectId, title };
    bindings[directory] = binding;
    await writeBindings(bindings);
    return binding;
  })().finally(() => {
    resolving.delete(directory);
  });
  resolving.set(directory, task);
  return task;
}

/** GET /api/ai/aics/canvas — the project's opaque canvas document and its revision. */
export async function getAicsCanvas(directory: string, authorization: string) {
  const { projectId } = await resolveAicsProject(directory, authorization);
  const canvas = await clientFor(authorization).getCanvas(projectId);
  return { projectId, ...canvas };
}

/** PUT /api/ai/aics/canvas — write the opaque document (the control plane enforces revision CAS). */
export async function putAicsCanvas(directory: string, document: CanvasDocument, authorization: string) {
  const { projectId } = await resolveAicsProject(directory, authorization);
  const canvas = await clientFor(authorization).putCanvas(projectId, document);
  return { projectId, ...canvas };
}

/** GET /api/ai/aics/canvas/shots — the shot rows (the canvas's shot list; rows win). */
export async function listAicsCanvasShots(directory: string, authorization: string) {
  const { projectId } = await resolveAicsProject(directory, authorization);
  const listed = await clientFor(authorization).getCanvasShots(projectId);
  return { projectId, ...listed };
}

/**
 * POST /api/ai/aics/canvas/shots — a canvas edit that changes the shot list: the control plane
 * reconciles the rows and bumps the document revision in the same call.
 */
export async function syncAicsCanvasShots(
  directory: string,
  input: { expectedRevision: number; shots: CanvasShotInput[] },
  authorization: string,
) {
  const { projectId } = await resolveAicsProject(directory, authorization);
  const synced = await clientFor(authorization).syncCanvasShots(projectId, input);
  return { projectId, ...synced };
}
