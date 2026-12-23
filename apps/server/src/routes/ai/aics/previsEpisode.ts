import { Router } from "express";
import { z } from "zod";
import { success, error } from "@/lib/responseFormat";
import u from "@/utils";
import { getAicsPrevisEpisode } from "@/utils/media/aicsPrevis";
import { saasIdentityOf } from "../../../../../../aics/saas";

const querySchema = z.object({
  directory: z.string().min(1).max(4096),
  episode: z.coerce.number().int().min(1).max(500),
});

// GET /api/ai/aics/previs-episode?directory=<dir>&episode=16 — the studio episode manifest for the
// 3D previs studio (the trumanMap Blockout Previs node): the episode's script text + revision, its
// cast with each character's approved master sheet view + revision + state, and its places with each
// location's master plate, thumbnails inlined. Composed from the studio's own reads the previs desk
// makes (GET /v1/projects/:id/previs?episode=N + /script + /records) for the project the workspace
// directory is bound to; the workspace token is forwarded unchanged (this fork holds no key).
export default Router().get("/", async (req, res) => {
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json(error("参数错误", parsed.error.issues, 400));
  const identity = saasIdentityOf(req);
  const cwd = await u.workspace.resolveWorkspace(req, parsed.data.directory);
  res.set("Cache-Control", "no-store").json(success(await getAicsPrevisEpisode(cwd, parsed.data.episode, identity.authorization)));
});
