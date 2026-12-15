import conf from "@/utils/conf";
import { resolveSaasMode } from "../../../../../aics/saas.ts";

// ACT: 端口可通过环境变量覆盖，便于并行运行测试实例；默认保持 10888。
export const creationPort = Number(process.env.TOONFLOW_CREATION_PORT ?? 10888);

// In SaaS mode multiTenant is off regardless of the stored setting: the fork must not run a
// second tenancy system or read its wallet. Every reader (settings, runtime, route guards) goes
// through this one switch.
export function isEnabled() {
  if (resolveSaasMode(process.env).enabled) return false;
  return conf.get("settings", {}).multiTenantEnabled === true;
}
