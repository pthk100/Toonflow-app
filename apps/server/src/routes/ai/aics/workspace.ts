import { Router } from "express";
import { success } from "@/lib/responseFormat";
import { AicsClient } from "../../../../../../aics/api-client";
import { resolveSaasMode, saasIdentityOf } from "../../../../../../aics/saas";

// GET /api/ai/aics/workspace — the studio-backed account summary for the canvas settings
// "Workspace" panel: the verified workspace identity (GET /v1/whoami) plus the token wallet and
// 30-day usage report (GET /v1/workspaces/usage). The fork holds no key: the workspace token is
// forwarded unchanged, exactly like every other /api/ai/aics route.
export default Router().get("/", async (req, res) => {
  const identity = saasIdentityOf(req);
  const saas = resolveSaasMode(process.env);
  if (!saas.enabled || !saas.apiUrl) {
    throw Object.assign(new Error("AICS_API_URL is required for the canvas gateway"), { status: 503 });
  }
  const client = new AicsClient({ baseUrl: saas.apiUrl, authorization: identity.authorization });
  const [whoami, usage] = await Promise.all([client.whoami(), client.getWorkspaceUsage()]);
  res.set("Cache-Control", "no-store").json(success({ whoami, usage }));
});
