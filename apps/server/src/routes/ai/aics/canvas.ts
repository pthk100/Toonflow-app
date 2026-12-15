import { Router } from "express";
import { z } from "zod";
import { success, error } from "@/lib/responseFormat";
import u from "@/utils";
import { getAicsCanvas, putAicsCanvas } from "@/utils/media/aicsCanvas";
import { saasIdentityOf } from "../../../../../../aics/saas";
import type { CanvasDocument } from "../../../../../../aics/api-client";

const querySchema = z.object({ directory: z.string().min(1).max(4096) });
const documentSchema = z
  .object({
    revision: z.number().int().positive(),
    updatedAt: z.string().min(1).max(64),
    nodes: z.array(z.unknown()),
    edges: z.array(z.unknown()),
  })
  .passthrough();

// GET /api/ai/aics/canvas — the project's opaque canvas document (AicsClient.getCanvas).
// PUT /api/ai/aics/canvas — replace it; the control plane enforces revision CAS and a stale
// write answers 409 stale_revision, which the canvas panel surfaces as a conflict.
export default Router()
  .get("/", async (req, res) => {
    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) return res.status(400).json(error("参数错误", parsed.error.issues, 400));
    const identity = saasIdentityOf(req);
    const cwd = await u.workspace.resolveWorkspace(req, parsed.data.directory);
    res.set("Cache-Control", "no-store").json(success(await getAicsCanvas(cwd, identity.authorization)));
  })
  .put("/", async (req, res) => {
    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) return res.status(400).json(error("参数错误", parsed.error.issues, 400));
    const document = documentSchema.safeParse(req.body);
    if (!document.success) return res.status(400).json(error("参数错误", document.error.issues, 400));
    const identity = saasIdentityOf(req);
    const cwd = await u.workspace.resolveWorkspace(req, parsed.data.directory);
    res
      .set("Cache-Control", "no-store")
      .json(success(await putAicsCanvas(cwd, document.data as CanvasDocument, identity.authorization)));
  });
