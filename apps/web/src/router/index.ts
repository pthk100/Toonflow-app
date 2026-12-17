import { createRouter, createWebHashHistory } from "vue-router";
import { useHelloStore } from "@/stores/hello";
import { useWorkspaceStore } from "@/stores/workspace";
import { publicWeb } from "@/stores/multiTenant";
import { adminRoute } from "@/pages/multiTenant/router";
import { aicsIsSaasCanvas } from "@/lib/aicsWorkspaceToken";
import { saasCanvasRoute } from "../../../../aics/browser-auth.ts";
const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    {
      path: "/",
      // SaaS mode (the operator came from Studio with a workspace ticket): straight to /workspace.
      // Standalone keeps upstream's /hello welcome page.
      beforeEnter: async () => ({
        path: saasCanvasRoute({ saas: await aicsIsSaasCanvas(), publicWeb: publicWeb.value }),
        replace: true,
      }),
      // Never rendered: beforeEnter always redirects to /workspace (SaaS) or the welcome page.
      component: { render: () => null },
    },
    {
      path: "/hello",
      beforeEnter: async () => {
        const saas = await aicsIsSaasCanvas();
        const helloCompleted = saas ? false : await useHelloStore().load();
        const next = saasCanvasRoute({ saas, publicWeb: publicWeb.value, helloCompleted });
        return next === "/hello" ? true : { path: next, replace: true };
      },
      component: () => import("@/pages/hello/index.vue"),
    },
    {
      path: "/home",
      component: () => import("@/pages/home/index.vue"),
    },
    {
      path: "/canvas",
      redirect: "/workspace",
    },
    {
      path: "/workspace",
      beforeEnter: () => publicWeb.value && !useWorkspaceStore().project ? { path: "/home", replace: true } : true,
      component: () => import("@/pages/workspace/index.vue"),
    },
    adminRoute,
  ],
});
export default router;
