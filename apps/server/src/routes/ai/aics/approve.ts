import { Router } from "express";
import { z } from "zod";
import { success, error } from "@/lib/responseFormat";
import { approveAicsCanvas } from "@/utils/media/aicsStudio";
import { saasIdentityOf } from "../../../../../../aics/saas";

const bodySchema = z.object({
  quoteId: z.string().uuid(),
  credits: z.number().int().positive(),
  confirmToken: z.string().min(24).max(512),
}).strict();

// POST /api/ai/aics/approve — the canvas cost dialog's confirmation. This adds
// no authority of its own: the quote's one-time token is consumed by the studio
// before the approval exists.
export default Router().post("/", async (req, res) => {
  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(error("参数错误", parsed.error.issues, 400));
  const identity = saasIdentityOf(req);
  res.set("Cache-Control", "no-store").json(success(await approveAicsCanvas(parsed.data, identity.authorization)));
});
