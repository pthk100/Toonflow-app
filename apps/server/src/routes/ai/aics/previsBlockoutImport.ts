import { Router } from "express";
import { z } from "zod";
import { success, error } from "@/lib/responseFormat";
import u from "@/utils";
import { importAicsPrevisBlockout } from "@/utils/media/aicsPrevisWorkspace";
import { saasIdentityOf } from "../../../../../../aics/saas";

const querySchema = z.object({ directory: z.string().min(1).max(4096) });
const bodySchema = z
  .object({
    episode: z.number().int().min(1).max(500),
    sceneId: z.string().min(1).max(40),
    sceneKey: z.string().min(1).max(120),
  })
  .strict();

// POST /api/ai/aics/previs-blockout-import?directory=<dir>
// {episode, sceneId, sceneKey} — fire the studio's blockout import for one episode scene after the
// 3D previs studio saves a scene that was loaded from that episode: the desk copies the derived
// blockout doc (`assets/<nodeId>/blockout/EP16-SC18`) and writes the per-shot blockout numbers
// onto the scene's takes. Idempotent (the desk upserts the scene's import). A scene whose 3D
// program no longer has one shot per take answers 409 `shot_count_mismatch` — the caller shows the
// drift chip instead of an error, so the studio's save/close never blocks on it.
export default Router().post("/", async (req, res) => {
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json(error("参数错误", parsed.error.issues, 400));
  const body = bodySchema.safeParse(req.body);
  if (!body.success) return res.status(400).json(error("参数错误", body.error.issues, 400));
  const identity = saasIdentityOf(req);
  const cwd = await u.workspace.resolveWorkspace(req, parsed.data.directory);
  try {
    res.set("Cache-Control", "no-store").json(success(await importAicsPrevisBlockout(cwd, body.data, identity.authorization)));
  } catch (failure) {
    const status = Number((failure as { status?: unknown }).status) || 502;
    const code = typeof (failure as { code?: unknown }).code === "string" ? String((failure as { code: unknown }).code) : "blockout_import_failed";
    res.status(status).json({ code: status, message: failure instanceof Error ? failure.message : String(failure), data: { code } });
  }
});
