import { Router } from "express";
import { z } from "zod";
import { success, error } from "@/lib/responseFormat";
import { renderAicsCanvas } from "@/utils/media/aicsStudio";
import { saasIdentityOf } from "../../../../../../aics/saas";

const bodySchema = z.object({
  quoteId: z.string().uuid(),
  approvalId: z.string().min(8).max(200),
  jobId: z.string().min(8).max(200),
}).strict();

// POST /api/ai/aics/render — proxy the approved canvas render to the studio,
// then read the studio artifact and return bytes. The provider never receives a
// studio credential or a bridge URL.
export default Router().post("/", async (req, res) => {
  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(error("参数错误", parsed.error.issues, 400));
  // Tenant scope for the artifact read comes from the verified token, never the body.
  const identity = saasIdentityOf(req);
  res.set("Cache-Control", "no-store").json(success(await renderAicsCanvas(parsed.data, identity)));
});
