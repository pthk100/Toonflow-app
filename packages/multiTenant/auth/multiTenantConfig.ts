import { createMultiTenantConfig } from "@mymypanda/multi-tenant-scaffold/build";

export default createMultiTenantConfig({
  name: "auth",
  displayName: "账号管理",
  description: "管理成员账号、登录权限和注册开关。",
  packageId: "mymypanda.auth",
  roles: [
    "admin",
    "user"
  ],
  provides: [
    "account.registration"
  ],
  bundle: true,
  api: "module",
  entries: {
    server: "server/index.ts",
    admin: "admin/index.ts"
  },
  routes: [
    {
      directory: "server/routes",
      prefix: "auth"
    }
  ]
}, import.meta.url);
