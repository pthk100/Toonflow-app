import conf from "@/utils/conf";

// ACT: 端口可通过环境变量覆盖，便于并行运行测试实例；默认保持 10888。
export const creationPort = Number(process.env.TOONFLOW_CREATION_PORT ?? 10888);

export function isEnabled() { return conf.get("settings", {}).multiTenantEnabled === true; }
