import { Router } from "express";
import { z } from "zod";
import { success, error } from "@/lib/responseFormat";
import u from "@/utils";
import { getAicsEpisodePlan } from "@/utils/media/aicsPrevisWorkspace";
import { saasIdentityOf } from "../../../../../../aics/saas";

const querySchema = z.object({ directory: z.string().min(1).max(4096) });

// GET /api/ai/aics/episode-plan?directory=<dir> — the episode picker's list: the studio's own cut
// of the stored script.v1 into episodes (the deterministic planEpisodes, read through /script +
// /projects/:id so the picker lists exactly the episodes the studio's hub and previs desk list).
export default Router().get("/", async (req, res) => {
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json(error("参数错误", parsed.error.issues, 400));
  const identity = saasIdentityOf(req);
  const cwd = await u.workspace.resolveWorkspace(req, parsed.data.directory);
  res.set("Cache-Control", "no-store").json(success(await getAicsEpisodePlan(cwd, identity.authorization)));
});
