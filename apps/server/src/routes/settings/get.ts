import u from "@/utils";
import { Router } from "express";
import { success } from "@/lib/responseFormat";
import { isSaasEnabled } from "../../../../../aics/saas.ts";
import { setSettingsRevision } from "@/utils/conf";
import { readWorkspaceSettings } from "@/utils/workspace/workspaceSettings";

const router = Router();

export default router.get("/", async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  res.set("Cache-Control", "no-store");
  // 多租户只读写当前账号的个人偏好，不接触单机设置；管理员与成员规则相同。
  if (u.multiTenant.isEnabled()) {
    const user = u.multiTenant.requestIdentity(req);
    if (!user) throw Object.assign(new Error("请先登录 Toonflow"), { status: 401 });
    const saved = await u.multiTenant.accountSettings().read(user.id);
    setSettingsRevision(res, saved.revision);
    return res.json(success({ ...u.multiTenant.userSettings(saved.settings), helloCompleted: true }));
  }
  // ACT (AICS SaaS isolation): a workspace token never sees the install-global settings.json.
  // Its document is its own `<workspace root>/settings.json` — personal preference fields only
  // (ui/general/privacy/stores/…); provider configs, mcp, ffmpeg and desktop* stay install-level.
  if (isSaasEnabled()) {
    const workspaceRoot = await u.workspace.getWorkspaceRoot(req);
    const effective = await readWorkspaceSettings(workspaceRoot);
    setSettingsRevision(res, u.settingsRevision(effective));
    return res.json(success(effective));
  }
  const settings = u.conf.get("settings", {});
  const removedLegacySettings = u.removeLegacySettings(settings);
  if (u.cleanNodeMenuSettings(settings) || removedLegacySettings) u.conf.set("settings", settings);
  setSettingsRevision(res, u.settingsRevision(u.conf.get("settings", {})));
  res.json(success(settings));
});
