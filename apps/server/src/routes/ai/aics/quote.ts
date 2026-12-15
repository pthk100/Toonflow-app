import { Router } from "express";
import { z } from "zod";
import { success, error } from "@/lib/responseFormat";
import u from "@/utils";
import { quoteAicsCanvas } from "@/utils/media/aicsStudio";
import { saasIdentityOf } from "../../../../../../aics/saas";

const bodySchema = z.object({
  directory: z.string().min(1).max(4096).optional(),
  mediaType: z.enum(["image", "video", "audio"]),
  fresh: z.boolean().optional(),
}).passthrough();

// POST /api/ai/aics/quote — the canvas price surface. It prepares the exact
// reference bytes, asks the studio for a quote, and keeps the bytes server-side
// until the render. The browser receives only the price and a one-time token.
export default Router().post("/", async (req, res) => {
  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(error("参数错误", parsed.error.issues, 400));
  const { directory, mediaType, fresh: _fresh, ...request } = parsed.data;
  if (!directory) throw Object.assign(new Error("工作目录是报价所必需的"), { status: 400 });
  const identity = saasIdentityOf(req);
  const cwd = await u.workspace.resolveWorkspace(req, directory);
  res.set("Cache-Control", "no-store").json(success(await quoteAicsCanvas(cwd, mediaType, request as never, identity.authorization)));
});
