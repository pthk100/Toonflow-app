// 在 Vue、业务依赖和动态插件加载前补齐浏览器能力。
import "@/lib/secureContext";
import "@/lib/browserCompatibility";
import { createApp, h, nextTick, ref, type App } from "vue";
import axios from "axios";
import { migrateBrandStorage } from "@/lib/brandStorage";
import { bootCanvasSession, installAicsFetchAuth, installAicsWorkspaceAuth } from "@/lib/aicsWorkspaceToken";
import { bootAicsPlatform } from "@/lib/aicsPlatform";
import { ElButton, ElResult } from "element-plus";
import { isRtlLocale } from "@mymypanda/i18n";
import "@/assets/main.scss";
import "element-plus/es/components/message-box/style/css";
import "element-plus/es/components/button/style/css";
import "element-plus/es/components/result/style/css";
import "element-plus/theme-chalk/dark/css-vars.css";

import { initializeMultiTenant } from "@/bootstrap/multiTenant";
import { actualPlatform } from "@/lib/platform";
import titleBar from "@mymypanda/title-bar/titleBar";
import { getMissingBrowserFeatures } from "@/lib/browserCapabilities";
import { publicWeb } from "@/stores/multiTenant";
import { detectLocale, locale, setLocale, translate } from "@mymypanda/i18n/vue";

migrateBrandStorage();
installAicsWorkspaceAuth(axios);
installAicsFetchAuth();
setLocale(detectLocale(navigator.languages));
document.documentElement.classList.toggle("dark", window.matchMedia("(prefers-color-scheme: dark)").matches);
document.documentElement.lang = locale.value;
document.documentElement.dir = isRtlLocale(locale.value) ? "rtl" : "ltr";
let app: App<Element> | undefined;
const missingBrowserFeatures = getMissingBrowserFeatures().length > 0;
const requiresWebView2Update = actualPlatform.isDesktop && actualPlatform.isWindows && missingBrowserFeatures;
const requiresMobileWebViewUpdate = actualPlatform.isMobile && missingBrowserFeatures;
let isMounted = false;

async function notifyDesktopReady(failed = false) {
  if (!actualPlatform.isDesktop || publicWeb.value) return;
  const response = await fetch("/api/desktop/ready", {
    method: "POST",
    headers: { "x-mymypanda-desktop": "1", "Content-Type": "application/json", "Accept-Language": locale.value },
    body: JSON.stringify({ failed }),
  });
  if (!response.ok) throw new Error((await response.json()).message || `Failed to notify the desktop that the app is ready (${response.status})`);
}

// ACT: 已安装客户端的自动更新不经过 NSIS；启动时阻止缺少所需 API 的旧 WebView2 进入业务页面。
async function initialize() {
  // Canvas handoff (OPERATOR-DECISIONS.v1 H1): when the studio opened this tab with a one-time
  // ticket in the fragment, exchange it for the workspace token and strip it from the URL before
  // the router reads the route. A refused ticket (expired, reused) is surfaced, never swallowed;
  // no ticket at all (or standalone mode with no control plane) is a no-op.
  const handoff = await bootCanvasSession();
  if (handoff.error && handoff.error !== "api_unavailable") {
    throw new Error(`Canvas handoff failed (${handoff.error}) — reopen the canvas from Studio.`);
  }
  if (requiresWebView2Update) throw new Error("当前 Microsoft Edge WebView2 Runtime 版本过旧。请以管理员身份运行微软最新版安装器；若仍提示已安装，请修复 WebView2 或联系管理员检查更新服务。更新完成后，请完全退出 Toonflow 再重新打开。");
  if (requiresMobileWebViewUpdate) throw new Error("当前移动端浏览器内核缺少 Toonflow 所需能力。请更新 Toonflow 和系统浏览器内核；部分系统需要通过系统更新升级。更新完成后，请完全退出并重新打开 Toonflow。");
  const { session, app: tenantApp, stop } = await initializeMultiTenant();
  app = tenantApp ?? await (await import("@/bootstrap/creation")).createCreationApp(session);
  if (stop) app.onUnmount(stop);
  // Platform brand + locale (B1): one read of GET /v1/platform drives the shell's title, logo mark
  // and theme CSS variables, and picks the locale in the B1 order (?lang → aics_lang cookie →
  // account locale from the handoff → platform default_locale). Fail-soft.
  await bootAicsPlatform();
  app.mount("#app");
  isMounted = true;
  if (!actualPlatform.isDesktop || session.enabled) return;
  await nextTick();
  // ACT: 隐藏的 WebView 不依赖 requestAnimationFrame；等待首页挂载和页面资源就绪。
  if (document.readyState !== "complete") {
    await new Promise<void>((resolve) => window.addEventListener("load", () => resolve(), { once: true }));
  }
  await notifyDesktopReady();
}

void initialize().catch(async (error) => {
  console.error("Page initialization failed:", error);
  if (isMounted) app?.unmount();
  const disconnecting = ref(false);
  const recoveryError = ref("");
  async function disconnectRemote() {
    if (disconnecting.value) return;
    disconnecting.value = true;
    recoveryError.value = "";
    try {
      const response = await fetch("/api/connection/disconnect", { method: "POST", headers: { "x-mymypanda-workspace": "1" } });
      if (!response.ok) throw new Error((await response.json()).message || "切回本机失败，请重试");
      if ((await response.json()).restart === "mobile") window.location.href = "toonflow://restart";
    } catch (cause) {
      recoveryError.value = cause instanceof Error ? cause.message : "切回本机失败，请重试";
      disconnecting.value = false;
    }
  }
  createApp({
    // 窗口没有系统标题栏，错误页同样需要拖动区和窗口按钮。
    render: () => [actualPlatform.isDesktop ? h(titleBar, { platform: actualPlatform.isMac ? "mac" : "windows" }) : null, h(ElResult, {
      icon: "error",
      title: requiresWebView2Update ? translate("需要更新 WebView2") : requiresMobileWebViewUpdate ? "需要更新系统浏览器内核" : translate("启动失败"),
      subTitle: error instanceof Error ? error.message : translate("无法加载应用，请重试。"),
    }, {
      extra: () => [h(ElButton, {
        type: "primary",
        disabled: disconnecting.value,
        onClick: () => requiresWebView2Update
          ? window.open("https://developer.microsoft.com/microsoft-edge/webview2/#download", "_blank")
          : window.location.reload(),
      }, () => requiresWebView2Update ? translate("前往微软官网更新") : translate("重试")),
      actualPlatform.isRemoteConnection ? h(ElButton, { loading: disconnecting.value, onClick: disconnectRemote }, () => translate("断开并独立运行")) : null,
      recoveryError.value ? h("p", { role: "alert" }, recoveryError.value) : null],
    })],
  }).mount("#app");
  await nextTick();
  // ACT: 错误页也要结束启动动画，但不能消费尚未注册监听的安装请求。
  await notifyDesktopReady(true).catch((error) => console.error("Failed to show startup error page:", error));
});
