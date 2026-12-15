import { createApp, h, type App } from "vue";
import { ElConfigProvider } from "element-plus";
import { elementLocales } from "@mymypanda/i18n/elementPlus";
import { locale } from "@mymypanda/i18n/vue";
import type { UserSession } from "@mymypanda/multi-tenant-user-web/types";
import logoUrl from "@mymypanda/assets/mymypanda-logo.png";
import http from "@/lib/http";
import { actualPlatform } from "@/lib/platform";
import { currentUser, publicWeb, hostWeb } from "@/stores/multiTenant";

export async function initializeMultiTenant(): Promise<{ session: UserSession; app: App<Element> | undefined }> {
  const hostWindow = window as Window & { mymypandaHostReady?: Promise<void> };
  await hostWindow.mymypandaHostReady;
  let session: UserSession;
  try {
    session = await http<UserSession>({ method: "GET", url: "/api/multiTenant/user/session", headers: { "Accept-Language": locale.value } });
  } catch (error) {
    // SaaS mode (TOONFLOW_AUTH=disabled): the fork's own login/session routes are unmounted, so the
    // session probe answers 404. There is no local user to read — the workspace token is the only
    // authority (ADR-0002), and the creation app boots as the workspace owner.
    if ((error as { status?: number } | null)?.status !== 404) throw error;
    session = {
      user: { id: "aics-workspace", userName: "aics", role: "admin" },
      enabled: false,
      publicWeb: false,
      host: false,
      registrationEnabled: false,
    };
  }
  currentUser.value = session.user;
  publicWeb.value = session.publicWeb;
  hostWeb.value = session.host;
  let app: App<Element> | undefined;

  if (session.publicWeb && !session.user) {
    const { default: userWeb } = await import("@mymypanda/multi-tenant-user-web");
    // No art slot: the login is the form alone. The page centres itself when $slots.art is absent.
    app = createApp({ render: () => h(ElConfigProvider, { locale: elementLocales[locale.value] }, () => h(userWeb, {
      request: http, logoUrl, registrationEnabled: session.registrationEnabled, onAuthenticated: () => window.location.reload(),
    })) });
  } else if (!session.publicWeb && (session.enabled || window.location.hash.startsWith("#/multiTenant"))) {
    const [{ createAdminRouter }, { RouterView }] = await Promise.all([
      import("@/pages/multiTenant/router"), import("vue-router"),
    ]);
    const router = createAdminRouter();
    app = createApp({ render: () => h(ElConfigProvider, { locale: elementLocales[locale.value] }, () => h(RouterView)) });
    app.use(router);
    await router.isReady();
    if (actualPlatform.isLocalDesktop) {
      const { registerDesktopProtocol } = await import("@/lib/desktopProtocol");
      app.onUnmount(registerDesktopProtocol());
    }
  }
  return { session, app };
}
