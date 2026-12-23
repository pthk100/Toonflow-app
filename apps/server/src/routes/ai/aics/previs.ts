import { Router } from "express";
import { z } from "zod";
import { success, error } from "@/lib/responseFormat";
import u from "@/utils";
import { resolveAicsProject } from "@/utils/media/aicsCanvas";
import { aicsStudioMedia, getAicsPrevisView, previsStillPath } from "@/utils/media/aicsPrevisWorkspace";
import { saasIdentityOf } from "../../../../../../aics/saas";

const viewQuerySchema = z.object({
  directory: z.string().min(1).max(4096),
  episode: z.coerce.number().int().min(1).max(500),
});
const stillFileSchema = z.string().regex(/^[A-Za-z0-9_.-]{1,64}\.png$/);

/** A thrown studio refusal (ControlPlaneError carries status + code) → the fork's error envelope. */
function refusal(error_: unknown): { status: number; body: unknown; } {
  const status = Number((error_ as { status?: unknown }).status) || 502;
  const code = typeof (error_ as { code?: unknown }).code === "string" ? String((error_ as { code: unknown }).code) : undefined;
  const message = error_ instanceof Error ? error_.message : String(error_);
  return { status, body: { code: status, message, data: code ? { code } : null } };
}

// GET /api/ai/aics/previs?directory=<dir>&episode=16 — the per-episode previs workspace view:
// the studio's director slate (needs, shots with refs/blockout/still, blockout imports) PLUS the
// mount table tying each scene to the workspace's 3D previs scene (assets/<nodeId>/scene.json).
// GET /api/ai/aics/previs/still/<shotId>.png?directory=<dir>&episode=16 — the studio still bytes,
// streamed with the forwarded workspace token (a browser <img> cannot carry a bearer header).
export default Router()
  .get("/", async (req, res) => {
    const parsed = viewQuerySchema.safeParse(req.query);
    if (!parsed.success) return res.status(400).json(error("参数错误", parsed.error.issues, 400));
    const identity = saasIdentityOf(req);
    const cwd = await u.workspace.resolveWorkspace(req, parsed.data.directory);
    res.set("Cache-Control", "no-store").json(success(await getAicsPrevisView(cwd, parsed.data.episode, identity.authorization)));
  })
  .get("/still/:file", async (req, res) => {
    const query = viewQuerySchema.safeParse(req.query);
    if (!query.success) return res.status(400).json(error("参数错误", query.error.issues, 400));
    const file = stillFileSchema.safeParse(req.params.file);
    if (!file.success) return res.status(400).json(error("参数错误", file.error.issues, 400));
    const shotId = file.data.slice(0, -".png".length);
    const identity = saasIdentityOf(req);
    const cwd = await u.workspace.resolveWorkspace(req, query.data.directory);
    try {
      const { projectId } = await resolveAicsProject(cwd, identity.authorization);
      const media = await aicsStudioMedia(identity.authorization, previsStillPath(projectId, query.data.episode, shotId));
      if (!media.contentType.startsWith("image/")) {
        return res.status(502).json(error(`the studio answered ${media.contentType} for still ${shotId}`, null, 502));
      }
      res.set("Cache-Control", "private, max-age=60").set("Content-Type", media.contentType).send(Buffer.from(media.bytes));
    } catch (failure) {
      const { status, body } = refusal(failure);
      res.status(status).json(body);
    }
  });
