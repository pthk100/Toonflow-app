import { reactive } from "vue";
import { locale as activeLocale, setLocale } from "@mymypanda/i18n/vue";
import { aicsApiBaseUrl } from "./aicsWorkspaceToken";
import {
  ACCOUNT_LOCALE_STORAGE_KEY,
  CANVAS_LOCALE_COOKIE,
  canvasLocaleForBoot,
  type CanvasLocale,
} from "../../../../aics/canvas-i18n.ts";
import {
  applyPlatformBrand,
  fetchPlatformProfile,
  type BrandLogo,
  type PlatformProfile,
} from "../../../../aics/platform.ts";

/**
 * The canvas's platform boot (B1, platform-profile.v1): one read of `GET /v1/platform` at boot
 * drives the shell's title, logo mark and theme CSS variables, and the B1 locale order picks the
 * UI language: `?lang=` → the `aics_lang` cookie → the account's locale (stored by the handoff
 * from the exchange answer) → the platform's `default_locale`.
 *
 * The control-plane base URL is the existing AICS API config (`/aics/config.json`); standalone
 * mode answers 404, the profile is null and the canvas keeps its own default title and locale.
 * Nothing here throws: the canvas must boot even when the control plane is unreachable.
 */
export interface AicsBrandState {
  /** True once boot ran (successfully or not) — the mark renders only after it has data. */
  loaded: boolean;
  /** The platform name when the cell names one, the shell's default otherwise. */
  title: string;
  /** The logo mark: an image URL, a short text mark, or the platform name as text. */
  logo: BrandLogo | null;
  profile: PlatformProfile | null;
}

export const aicsBrand = reactive<AicsBrandState>({
  loaded: false,
  title: "",
  logo: null,
  profile: null,
});

function hashQueryQuery(hash: string): string {
  const index = hash.indexOf("?");
  return index >= 0 ? hash.slice(index) : "";
}

function readStorage(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** Apply a locale to the fork's i18n package and the document element. */
export function applyCanvasLocale(locale: CanvasLocale): void {
  setLocale(locale);
  document.documentElement.lang = locale;
}

/** Persist the operator's choice in the `aics_lang` cookie (the B1 locale cookie) and apply it. */
export function chooseCanvasLocale(locale: CanvasLocale): void {
  document.cookie = `${CANVAS_LOCALE_COOKIE}=${locale}; Path=/; Max-Age=31536000; SameSite=Lax`;
  applyCanvasLocale(locale);
}

/** The current canvas locale as the fork's i18n package holds it (only en|th are canvas locales). */
export function currentCanvasLocale(): CanvasLocale {
  return activeLocale.value === "th" ? "th" : "en";
}

let bootOnce: Promise<AicsBrandState> | undefined;

/** Read `/v1/platform` once at boot, apply the brand and resolve the locale. Memoised. */
export function bootAicsPlatform(): Promise<AicsBrandState> {
  if (!bootOnce) bootOnce = runBoot();
  return bootOnce;
}

async function runBoot(): Promise<AicsBrandState> {
  const apiUrl = await aicsApiBaseUrl().catch(() => null);
  const profile = await fetchPlatformProfile(apiUrl);
  const applied = applyPlatformBrand(profile, document);
  aicsBrand.title = applied.title;
  aicsBrand.logo = applied.logo;
  aicsBrand.profile = profile;
  aicsBrand.loaded = true;

  const resolved = canvasLocaleForBoot({
    search: `${typeof location !== "undefined" ? location.search : ""}${typeof location !== "undefined" ? hashQueryQuery(location.hash) : ""}`,
    cookie: typeof document !== "undefined" ? document.cookie : "",
    accountLocale: readStorage(ACCOUNT_LOCALE_STORAGE_KEY),
    profile,
  });
  applyCanvasLocale(resolved);
  return aicsBrand;
}

/** Test seam: forget the memoised boot so a unit test can boot against another profile. */
export function resetAicsPlatformBootForTests(): void {
  bootOnce = undefined;
}
