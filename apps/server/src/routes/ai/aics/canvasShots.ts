import { Router } from "express";
import { z } from "zod";
import { success, error } from "@/lib/responseFormat";
import u from "@/utils";
import { listAicsCanvasShots, syncAicsCanvasShots } from "@/utils/media/aicsCanvas";
import { saasIdentityOf } from "../../../../../../aics/saas";
import type { CanvasShotInput } from "../../../../../../aics/api-client";

const querySchema = z.object({ directory: z.string().min(1).max(4096) });
const shotSchema = z
  .object({
    id: z.string().uuid().optional(),
    sceneId: z.string().uuid(),
    ordinal: z.number().int().positive(),
    durationS: z.number().finite().positive().max(30).optional(),
    prompt: z.record(z.string(), z.unknown()).optional(),
    narration: z.string().max(4096).optional(),
  })
  .strict();
const bodySchema = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
    shots: z.array(shotSchema).max(500),
  })
  .strict();

// GET /api/ai/aics/canvas/shots — the project's shot rows (AicsClient.getCanvasShots): the
// canvas reads its shot list from the rows, never out of the opaque canvas document.
// POST /api/ai/aics/canvas/shots — a canvas edit that changes the shot list: the control plane
// reconciles the rows and bumps the document revision in the same call.
export default Router()
  .get("/", async (req, res) => {
    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) return res.status(400).json(error("参数错误", parsed.error.issues, 400));
    const identity = saasIdentityOf(req);
    const cwd = await u.workspace.resolveWorkspace(req, parsed.data.directory);
    res.set("Cache-Control", "no-store").json(success(await listAicsCanvasShots(cwd, identity.authorization)));
  })
  .post("/", async (req, res) => {
    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) return res.status(400).json(error("参数错误", parsed.error.issues, 400));
    const body = bodySchema.safeParse(req.body);
    if (!body.success) return res.status(400).json(error("参数错误", body.error.issues, 400));
    const identity = saasIdentityOf(req);
    const cwd = await u.workspace.resolveWorkspace(req, parsed.data.directory);
    res
      .set("Cache-Control", "no-store")
      .json(
        success(
          await syncAicsCanvasShots(
            cwd,
            { expectedRevision: body.data.expectedRevision, shots: body.data.shots as CanvasShotInput[] },
            identity.authorization,
          ),
        ),
      );
  });
