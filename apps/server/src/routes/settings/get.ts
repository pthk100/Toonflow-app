import u from "@/utils";
import { Router } from "express";
import { success } from "@/lib/responseFormat";
import { isSaasEnabled } from "../../../../../aics/saas.ts";
import { readWorkspaceStores, withoutStores } from "@/utils/workspace/settingsStores";

const router = Router();

export default router.get("/", async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  res.set("Cache-Control", "no-store");
  // 多租户只读写当前账号的个人偏好，不接触单机设置；管理员与成员规则相同。
  if (u.multiTenant.isEnabled()) {
    const user = u.multiTenant.requestIdentity(req);
    if (!user) throw Object.assign(new Error("请先登录 Toonflow"), { status: 401 });
    const saved = await u.multiTenant.accountSettings().read(user.id);
    res.set("X-Toonflow-Settings-Revision", String(saved.revision));
    return res.json(success({ ...u.multiTenant.userSettings(saved.settings), helloCompleted: true }));
  }
  const settings = u.conf.get("settings", {});
  const removedLegacySettings = u.removeLegacySettings(settings);
  if (u.cleanNodeMenuSettings(settings) || removedLegacySettings) u.conf.set("settings", settings);
  // ACT (AICS SaaS isolation): the client stores (last-opened project list, document layouts keyed
  // by absolute directory) belong to the caller's workspace, never to the install-global file —
  // otherwise one tenant's project name and directory path are served to another tenant's shell.
  if (isSaasEnabled()) {
    const workspaceRoot = await u.workspace.getWorkspaceRoot(req);
    const effective = { ...withoutStores(settings), stores: await readWorkspaceStores(workspaceRoot) };
    res.set("X-Toonflow-Settings-Revision", String(u.settingsRevision(effective)));
    return res.json(success(effective));
  }
  res.set("X-Toonflow-Settings-Revision", String(u.settingsRevision(u.conf.get("settings", {}))));
  res.json(success(settings));
});
