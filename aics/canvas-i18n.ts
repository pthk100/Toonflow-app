/**
 * The canvas locale (B1 order) and the declared canvas surface key list.
 *
 * The fork's own i18n package translates the upstream dictionary (Chinese source strings → en/th);
 * the AICS canvas surface added to the workspace flow is written in English literals and had no
 * Thai copy at all. `packages/i18n/src/locales/canvas.th.json` is that bundle and
 * `canvas.en.json` is the identity side; both are merged into the fork's `th`/`en` catalogues by
 * `packages/i18n/src/index.ts`, so `translate("Shots")` answers Thai for th and the English id
 * when a th key is missing (the fork's `translate` falls back to the message id, which IS the
 * English string — never a crash, never a raw id).
 *
 * The locale is chosen in the same order the API pages use (B1, `scripts/lib/i18n.mjs`
 * `resolveLocale`): `?lang=` → the `aics_lang` cookie → the account's locale (carried in the
 * workspace-token exchange answer) → the platform profile's `default_locale`. A locale the cell
 * does not ship (platform `locales`, e.g. the SG cell's `["en"]`) is ignored at every step.
 *
 * Dependency-free (no vue, no DOM types, no node:) so the web bundle, the gate check and the node
 * unit test import this same file.
 */
import type { PlatformProfile } from "./platform.ts";

export const CANVAS_LOCALES = ["en", "th"] as const;
export type CanvasLocale = (typeof CANVAS_LOCALES)[number];

/** The cookie the locale chooser writes and the canvas reads (same cookie as the API pages). */
export const CANVAS_LOCALE_COOKIE = "aics_lang";

/** Where the handoff keeps the account's locale from the ticket-exchange answer. */
export const ACCOUNT_LOCALE_STORAGE_KEY = "aics_account_locale";

/**
 * The declared canvas surface key list — every string the AICS canvas surface shows in the
 * workspace flow, keyed by its English source string (the fork's i18n message id). Grouped by
 * area so a reviewer can see what the bundle is expected to cover; every key MUST appear as
 * `translate("<key>")` in the fork's workspace flow, which the `canvasbrand` gate check asserts.
 */
export const CANVAS_SURFACE = {
  // workspace shell nav: the canvas switcher, the document tree, the asset library
  nav: ["Workspace", "Canvas", "Canvas root", "Asset library root", "Select canvas"],
  // workspace list and empty states: no project open, empty folder, name validation
  workspaceList: ["Untitled workspace", "Open a project first", "This folder is empty", "Enter a valid single file or folder name"],
  // the generation panel headers and controls the studio hands off to (shot list + agent)
  generation: ["Shots", "Add shot", "Shot seconds", "Shot narration", "Remove shot", "Scene id", "New conversation", "Generation stopped"],
  // common buttons and the language control
  common: ["Cancel", "Delete", "Copy", "Copied", "Language"],
} as const;

export type CanvasSurfaceArea = keyof typeof CANVAS_SURFACE;

/** Every declared key, in area order, without duplicates. */
export const CANVAS_SURFACE_KEYS: readonly string[] = Object.freeze(
  (Object.keys(CANVAS_SURFACE) as CanvasSurfaceArea[]).flatMap((area) => [...CANVAS_SURFACE[area]]),
);

/**
 * The agreed cap on declared keys with no Thai value. Zero: every declared key ships a Thai
 * translation; a new key lands with its copy in the same change. The gate reports the count.
 */
export const MAX_MISSING_THAI_KEYS = 0;

export function isCanvasLocale(value: unknown): value is CanvasLocale {
  return typeof value === "string" && (CANVAS_LOCALES as readonly string[]).includes(value);
}

export interface CanvasLocaleInputs {
  /** `?lang=` from the page URL. */
  query?: string | null;
  /** The `aics_lang` cookie VALUE (read the raw cookie string with `readCookieValue` first). */
  cookie?: string | null;
  /** The signed-in account's locale, as the workspace-token exchange answered it. */
  accountLocale?: string | null;
  /** The locales the cell ships (`platform.locales`); absent → the canvas's own en/th. */
  locales?: readonly string[] | null;
  /** The platform profile's `default_locale`. */
  defaultLocale?: string | null;
}

/** Value of one cookie in a `document.cookie` / Cookie string, or null. */
export function readCookieValue(cookieHeader: string | null | undefined, name: string): string | null {
  if (typeof cookieHeader !== "string" || cookieHeader.length === 0 || name.length === 0) return null;
  for (const part of cookieHeader.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    const value = part.slice(index + 1).trim();
    return value.length > 0 ? value : null;
  }
  return null;
}

/** `?lang=en` from a search string (`location.search` or `window.location.search`). */
export function localeFromSearch(search: string | null | undefined): string | null {
  if (typeof search !== "string" || search.length === 0) return null;
  const query = search.startsWith("?") ? search.slice(1) : search;
  const value = new URLSearchParams(query).get("lang");
  return value !== null && value.length > 0 ? value : null;
}

/**
 * Resolve the canvas locale in the B1 order: `?lang=` → the `aics_lang` cookie → the account's
 * locale → the platform's `default_locale`. Only locales the cell ships AND the canvas has a
 * bundle for are candidates; the platform default falls back to the first shipped locale, then en.
 */
export function resolveCanvasLocale(input: CanvasLocaleInputs = {}): CanvasLocale {
  const shipped = Array.isArray(input.locales) ? input.locales.filter(isCanvasLocale) : [];
  const allowed: readonly CanvasLocale[] = shipped.length > 0 ? shipped : CANVAS_LOCALES;
  for (const candidate of [input.query, input.cookie, input.accountLocale]) {
    if (typeof candidate === "string" && (allowed as readonly string[]).includes(candidate)) return candidate as CanvasLocale;
  }
  if (typeof input.defaultLocale === "string" && (allowed as readonly string[]).includes(input.defaultLocale)) {
    return input.defaultLocale as CanvasLocale;
  }
  return allowed[0] ?? "en";
}

export interface CanvasCatalogs {
  th?: Record<string, string> | null;
  en?: Record<string, string> | null;
}

/**
 * One canvas surface string: the Thai value when the th bundle has the key, else the English
 * value, else the key itself. A missing th key is a fallback, not an error — the gate counts them.
 */
export function canvasString(key: string, locale: CanvasLocale, catalogs: CanvasCatalogs): string {
  const th = catalogs.th;
  const en = catalogs.en;
  const thValue = th && typeof th[key] === "string" && th[key]!.trim().length > 0 ? th[key]! : null;
  const enValue = en && typeof en[key] === "string" && en[key]!.trim().length > 0 ? en[key]! : null;
  if (locale === "th" && thValue !== null) return thValue;
  return enValue ?? thValue ?? key;
}

/** The declared keys that have no (or a blank) Thai value in the given bundle. */
export function missingThaiKeys(
  thBundle: Record<string, string> | null | undefined,
  keys: readonly string[] = CANVAS_SURFACE_KEYS,
): string[] {
  const th = thBundle && typeof thBundle === "object" ? thBundle : {};
  return keys.filter((key) => typeof th[key] !== "string" || (th[key] as string).trim().length === 0);
}

/**
 * The platform fields the canvas needs: the profile read at boot plus the account locale the
 * handoff stored. Returns the locale to set on the fork's i18n package.
 */
export function canvasLocaleForBoot(input: {
  search: string | null | undefined;
  cookie: string | null | undefined;
  accountLocale: string | null | undefined;
  profile: PlatformProfile | null | undefined;
}): CanvasLocale {
  return resolveCanvasLocale({
    query: localeFromSearch(input.search),
    cookie: readCookieValue(input.cookie, CANVAS_LOCALE_COOKIE),
    accountLocale: input.accountLocale,
    locales: input.profile?.locales ?? null,
    defaultLocale: input.profile?.default_locale ?? null,
  });
}
