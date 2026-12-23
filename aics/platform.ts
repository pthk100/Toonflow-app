/**
 * Platform brand at runtime: the canvas boots from `GET /v1/platform` (B1, contract
 * `docs/contracts/platform-profile.v1.schema.json`).
 *
 * The platform name, brand logo and brand palette are DATA, not strings in the bundle: the same
 * canvas runs in every cell, and each cell's `platform_settings` row names the brand. The fork
 * reads the profile once at boot (the base URL comes from the existing `/aics/config.json` the
 * SaaS-mode fork already talks to the control plane through), sets `document.title` and the theme
 * CSS variables, and keeps the text mark for the app shell.
 *
 * Dependency-free (no vue, no DOM types, no node:) so the web bundle, the gate check and the node
 * unit test import this same file. The browser side is a thin boot call in
 * apps/web/src/lib/aicsPlatform.ts.
 */

/** The one public platform profile route (B1). */
export const PLATFORM_PROFILE_PATH = "/v1/platform";

/** The title the shell falls back to when the platform profile carries no name (standalone mode). */
export const PLATFORM_NAME_FALLBACK = "MyMyPanda";

/** The palette keys a brand kit may override — the same eight the API pages define (B1). */
export const PALETTE_KEYS = ["bg", "card", "line", "ink", "dim", "accent", "warn", "err"] as const;
export type PaletteKey = (typeof PALETTE_KEYS)[number];

/**
 * Palette key → the CSS custom properties the app shell reads. The canonical `--bg`…`--err` names
 * are the contract (B1 pages use them); the `--el-*` names are the Element Plus theme variables the
 * canvas actually paints with, so one palette entry recolours the shell.
 */
export const PALETTE_THEME_VARS: Record<PaletteKey, readonly string[]> = {
  bg: ["--bg", "--el-bg-color", "--el-bg-color-page"],
  card: ["--card", "--el-bg-color-overlay", "--el-fill-color-light"],
  line: ["--line", "--el-border-color", "--el-border-color-light"],
  ink: ["--ink", "--el-text-color-primary", "--el-text-color-regular"],
  dim: ["--dim", "--el-text-color-secondary", "--el-text-color-placeholder"],
  accent: ["--accent", "--el-color-primary"],
  warn: ["--warn", "--el-color-warning"],
  err: ["--err", "--el-color-danger"],
};

/** Same value guard as the API pages (B1 `pages.ts`): a colour, never a declaration break. */
const SAFE_CSS_VALUE = /^[#(),.%\w\s-]{1,64}$/;

export interface PlatformBrand {
  logo?: unknown;
  palette?: unknown;
  fonts?: unknown;
  meta?: unknown;
}

export interface PlatformProfile {
  name: string;
  brand: PlatformBrand;
  locales: string[];
  default_locale: string;
  currency: string;
  timezone: string;
}

export type BrandLogo = { kind: "text"; text: string } | { kind: "image"; src: string };

/**
 * Read a `GET /v1/platform` answer. Returns null when the body is not a platform profile — a
 * missing or blank name, or a locales list that is not an array of strings — so a broken or
 * half-rolled-out profile can never replace the shell's brand with `undefined`.
 */
export function parsePlatformProfile(value: unknown): PlatformProfile | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>;
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name.length === 0 || name.length > 120) return null;
  const rawLocales = body.locales;
  if (!Array.isArray(rawLocales) || rawLocales.length === 0) return null;
  const locales = rawLocales.filter((item): item is string => typeof item === "string" && item.length > 0);
  if (locales.length !== rawLocales.length) return null;
  const rawDefault = body.default_locale;
  if (typeof rawDefault !== "string" || !locales.includes(rawDefault)) return null;
  const defaultLocale = rawDefault;
  const brand = body.brand && typeof body.brand === "object" && !Array.isArray(body.brand) ? (body.brand as PlatformBrand) : {};
  return {
    name,
    brand,
    locales,
    default_locale: defaultLocale,
    currency: typeof body.currency === "string" ? body.currency : "THB",
    timezone: typeof body.timezone === "string" ? body.timezone : "Asia/Bangkok",
  };
}

/**
 * Read the cell's platform profile once. Every failure — no base URL, network down, a non-2xx
 * answer, a body that is not a profile — is `null`: the canvas must still boot in standalone mode
 * or when the control plane is unreachable, with its default title.
 */
export async function fetchPlatformProfile(
  apiUrl: string | null | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<PlatformProfile | null> {
  const base = typeof apiUrl === "string" ? apiUrl.trim().replace(/\/+$/, "") : "";
  if (base.length === 0) return null;
  try {
    const response = await fetchImpl(`${base}${PLATFORM_PROFILE_PATH}`, {
      method: "GET",
      headers: { accept: "application/json" },
      cache: "no-store",
    });
    if (!response.ok) return null;
    return parsePlatformProfile(await response.json());
  } catch {
    return null;
  }
}

/** The app shell's title: the platform name when the cell names one, the default otherwise. */
export function platformTitle(profile: PlatformProfile | null | undefined): string {
  const name = typeof profile?.name === "string" ? profile.name.trim() : "";
  return name.length > 0 && name.length <= 120 ? name : PLATFORM_NAME_FALLBACK;
}

/**
 * The shell's logo: an image URL when `brand.logo` is an http(s) or site-relative URL, a short
 * text mark when it is ≤ 40 chars, `{kind:"text", text: name}` when no usable logo is configured
 * (the platform name IS the mark), null when the configured logo is unusable.
 */
export function platformLogo(profile: PlatformProfile | null | undefined): BrandLogo | null {
  if (!profile) return null;
  const raw = typeof profile.brand?.logo === "string" ? profile.brand.logo.trim() : "";
  if (raw.length > 0) {
    if (/^(https?:\/\/|\/)[^\s"'<>]+$/i.test(raw) && raw.length <= 512) return { kind: "image", src: raw };
    if (raw.length <= 40) return { kind: "text", text: raw };
    return null;
  }
  const name = platformTitle(profile);
  return name.length > 0 ? { kind: "text", text: name } : null;
}

/**
 * Map a brand kit's palette to theme CSS variables. Only the eight known palette keys and only
 * values that look like a CSS colour are applied; an unknown key or a value like
 * `red; }body{display:none` is dropped rather than written into the style attribute.
 */
export function brandThemeVars(brand: PlatformBrand | null | undefined): Record<string, string> {
  const palette = brand?.palette;
  if (!palette || typeof palette !== "object" || Array.isArray(palette)) return {};
  const vars: Record<string, string> = {};
  for (const key of PALETTE_KEYS) {
    const value = (palette as Record<string, unknown>)[key];
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (!SAFE_CSS_VALUE.test(trimmed)) continue;
    for (const name of PALETTE_THEME_VARS[key]) vars[name] = trimmed;
  }
  return vars;
}

export interface BrandDocumentLike {
  title?: string;
  documentElement?: { style?: { setProperty(name: string, value: string): void } } | null;
}

export interface AppliedBrand {
  title: string;
  logo: BrandLogo | null;
  vars: Record<string, string>;
}

/**
 * Apply a platform profile to the app shell: the document title, the theme CSS variables and the
 * logo mark. Returns what it applied so the shell can render the mark without re-reading the
 * profile. A null profile applies only the default title and no variables.
 */
export function applyPlatformBrand(profile: PlatformProfile | null | undefined, doc: BrandDocumentLike | null | undefined): AppliedBrand {
  const title = platformTitle(profile);
  const vars = brandThemeVars(profile?.brand);
  const logo = platformLogo(profile);
  if (doc) {
    doc.title = title;
    const style = doc.documentElement?.style;
    if (style) for (const [name, value] of Object.entries(vars)) style.setProperty(name, value);
  }
  return { title, logo, vars };
}
