import { createRouter, createWebHashHistory } from "vue-router";
import { useHelloStore } from "@/stores/hello";
import { useWorkspaceStore } from "@/stores/workspace";
import { publicWeb } from "@/stores/multiTenant";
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
      // A workspace page without a project is inert (measured: SaaS handoff landed at #/workspace
      // with no working directory and nothing explained why). Send the operator to /home instead.
      beforeEnter: async () => {
        if (useWorkspaceStore().project) return true;
        return publicWeb.value || (await aicsIsSaasCanvas()) ? { path: "/home", replace: true } : true;
      },
      component: () => import("@/pages/workspace/host.vue"),
    },
    {
      // The pre-production visualisation workspace (Option D): one per-episode page beside the 3D
      // editor — reference rail, the trumanMap studio in-page (no iframe, no canvas page), shot
      // strip, Script/Scene panel. Opened as `#/previs?directory=<workspace dir>&episode=16` (the
      // studio's /previs-link carries a one-time ticket, exchanged at boot like #/workspace).
      path: "/previs",
      component: () => import("@/pages/previs/index.vue"),
    },
    { path: "/multiTenant/:pathMatch(.*)*", redirect: "/home" },
  ],
});
export default router;
