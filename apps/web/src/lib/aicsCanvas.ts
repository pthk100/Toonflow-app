import {
  CanvasApiUnavailableError,
  CanvasSessionClient,
  type CanvasLoaded,
} from "../../../../aics/canvas-client.ts";
import { aicsAuthorizationHeader } from "./aicsWorkspaceToken";

/**
 * The canvas panel's handle on the control-plane canvas document (ADR-0001).
 *
 * In SaaS mode the fork mounts `/api/ai/aics/canvas` and `/api/ai/aics/canvas/shots`; those routes
 * forward the verified workspace token to `AicsClient.getCanvas`/`putCanvas`/`syncCanvasShots`. In
 * standalone mode the routes are not mounted and the probe answers a plain 404, which the shared
 * session reports as `CanvasApiUnavailableError`: the panel then keeps using workspace files.
 *
 * One session per local project directory is cached for the page's lifetime so the panel (which
 * saves the document) and the menu (which loads it) share the same revision and conflict state.
 */
export interface AicsCanvasOpen {
  available: boolean;
  client?: CanvasSessionClient;
  loaded?: CanvasLoaded;
}

interface SessionEntry {
  client: CanvasSessionClient;
  available: boolean;
  loaded?: CanvasLoaded;
}

const sessions = new Map<string, SessionEntry>();
const inflight = new Map<string, Promise<SessionEntry>>();

function createSession(directory: string): CanvasSessionClient {
  return new CanvasSessionClient({ directory, authorization: aicsAuthorizationHeader });
}

function asOpen(entry: SessionEntry): AicsCanvasOpen {
  return entry.available ? { available: true, client: entry.client, loaded: entry.loaded } : { available: false };
}

/** Probe + cache the canvas API session for a local project directory. */
export async function openAicsCanvasSession(directory: string): Promise<AicsCanvasOpen> {
  const existing = sessions.get(directory);
  if (existing) return asOpen(existing);
  const pending = inflight.get(directory);
  if (pending) return asOpen(await pending);
  const task = (async (): Promise<SessionEntry> => {
    const client = createSession(directory);
    try {
      const loaded = await client.load();
      return { client, available: true, loaded };
    } catch (error) {
      if (error instanceof CanvasApiUnavailableError) return { client, available: false };
      throw error;
    }
  })()
    .then((entry) => {
      sessions.set(directory, entry);
      return entry;
    })
    .finally(() => {
      inflight.delete(directory);
    });
  inflight.set(directory, task);
  return asOpen(await task);
}

/** The cached SaaS canvas session for a directory, or null in standalone/local mode. */
export function activeAicsCanvasSession(directory: string | undefined): CanvasSessionClient | null {
  if (!directory) return null;
  const entry = sessions.get(directory);
  return entry?.available ? entry.client : null;
}

export function forgetAicsCanvasSession(directory: string): void {
  sessions.delete(directory);
}

export {
  CanvasRevisionConflictError,
  CanvasRequestError,
  CanvasSessionClient,
  sameShotList,
  type CanvasConflict,
  type CanvasDocument,
  type CanvasDocumentInput,
  type CanvasShotInput,
  type CanvasShotRow,
} from "../../../../aics/canvas-client.ts";
