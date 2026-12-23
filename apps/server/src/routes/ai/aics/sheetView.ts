import { Router } from "express";
import { z } from "zod";
import { error } from "@/lib/responseFormat";
import u from "@/utils";
import { resolveAicsProject } from "@/utils/media/aicsCanvas";
import { aicsStudioMedia, previsSheetViewPath } from "@/utils/media/aicsPrevisWorkspace";
import { saasIdentityOf } from "../../../../../../aics/saas";

const querySchema = z.object({
  directory: z.string().min(1).max(4096),
  kind: z.enum(["character", "location"]),
  id: z.string().uuid(),
  role: z.string().regex(/^[A-Za-z0-9_.-]{1,40}$/),
  // the studio builds only these thumbnail widths (422 bad_width for anything else)
  w: z.coerce.number().int().refine((value) => [96, 320, 640, 1280].includes(value), "w must be one of 96, 320, 640, 1280").optional(),
});

// GET /api/ai/aics/sheet-view?directory=<dir>&kind=character|location&id=<recordId>&role=<role>
// — one sheet view (pose.front / turn.* / plate.master) of a cast or location record, streamed
// from the studio with the forwarded workspace token. The previs workspace's reference rail draws
// its 4-up cards from this: the studio needs the token, the browser <img> has none.
export default Router().get("/", async (req, res) => {
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json(error("参数错误", parsed.error.issues, 400));
  const identity = saasIdentityOf(req);
  const cwd = await u.workspace.resolveWorkspace(req, parsed.data.directory);
  try {
    const { projectId } = await resolveAicsProject(cwd, identity.authorization);
    const media = await aicsStudioMedia(
      identity.authorization,
      previsSheetViewPath(projectId, parsed.data.kind, parsed.data.id, parsed.data.role, parsed.data.w ?? 320),
    );
    if (!media.contentType.startsWith("image/")) {
      return res.status(502).json(error(`the studio answered ${media.contentType} for that sheet view`, null, 502));
    }
    res.set("Cache-Control", "private, max-age=120").set("Content-Type", media.contentType).send(Buffer.from(media.bytes));
  } catch (failure) {
    const status = Number((failure as { status?: unknown }).status) || 502;
    const code = typeof (failure as { code?: unknown }).code === "string" ? String((failure as { code: unknown }).code) : undefined;
    res.status(status).json({ code: status, message: failure instanceof Error ? failure.message : String(failure), data: code ? { code } : null });
  }
});
