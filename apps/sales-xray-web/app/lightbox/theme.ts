import { COMPANY_TOKEN, isCompanyApp } from "../in-app";
import { WINDOW_COLOUR } from "../window-colour";

export const THEME_STORAGE_KEY = "sales-xray:theme";
export const THEME_CHANGE_EVENT = "sales-xray:theme-change";
export const DARK_SCHEME_QUERY = "(prefers-color-scheme: dark)";

export const themePreferences = ["system", "light", "dark"] as const;
export type ThemePreference = (typeof themePreferences)[number];
export type ResolvedTheme = "light" | "dark";

/**
 * Light and Dark only, Light by default (owner, 26 Oct 2026): a missing,
 * unknown or unreadable value, or an old stored "system", means Light. The
 * company app follows the phone until Light or Dark is picked.
 */
export function parseThemePreference(value: unknown): ThemePreference {
  if (isCompanyApp())
    return value === "dark" || value === "light" ? value : "system";
  return value === "dark" ? "dark" : "light";
}

/** Dark is dark; the phone's own setting decides only for "system", which
 *  only the company app has. */
export function resolveTheme(
  preference: ThemePreference,
  systemPrefersDark: boolean,
): ResolvedTheme {
  if (preference === "system")
    return systemPrefersDark && isCompanyApp() ? "dark" : "light";
  return preference;
}

/**
 * The control and pre-paint script ship everywhere (owner, 24 Oct 2026: "dark
 * and light mode toggle is not visible, and the app does not follow the theme
 * of the mobile"): System by default, following the phone live. Setting
 * AC_SALES_XRAY_THEME_PREVIEW=0 holds a deployment light, as production was
 * until then (INTEGRATION_DECISIONS.md decision 12).
 */
export function themeControlEnabled(
  env: Readonly<{
    NODE_ENV?: string;
    AC_SALES_XRAY_THEME_PREVIEW?: string;
  }>,
): boolean {
  return env.AC_SALES_XRAY_THEME_PREVIEW !== "0";
}

// A write that storage refuses still applies for this document.
let unsavedPreference: ThemePreference | null = null;

export function readThemePreference(): ThemePreference {
  if (unsavedPreference) return unsavedPreference;
  try {
    return parseThemePreference(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return parseThemePreference(null);
  }
}

export function writeThemePreference(preference: ThemePreference) {
  try {
    if (preference === "system" || (preference === "light" && !isCompanyApp()))
      window.localStorage.removeItem(THEME_STORAGE_KEY);
    else window.localStorage.setItem(THEME_STORAGE_KEY, preference);
    unsavedPreference = null;
  } catch {
    unsavedPreference = preference;
  }
  window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
}

export function systemPrefersDark(): boolean {
  try {
    return typeof window.matchMedia === "function"
      ? window.matchMedia(DARK_SCHEME_QUERY).matches
      : false;
  } catch {
    return false;
  }
}

const WINDOW_COLOUR_ID = "sales-xray-window-colour";

/** The window's edge in the page's theme: the first tag in the head counts, so
 *  ours stands before the page's own. */
function colourWindow(page: Document, resolved: ResolvedTheme) {
  let tag = page.getElementById(WINDOW_COLOUR_ID) as HTMLMetaElement | null;
  if (!tag) {
    tag = page.createElement("meta");
    tag.id = WINDOW_COLOUR_ID;
    tag.name = "theme-color";
    page.head?.prepend(tag);
  }
  tag.content = WINDOW_COLOUR[resolved];
}

export function applyTheme(
  root: HTMLElement,
  preference: ThemePreference,
  resolved: ResolvedTheme,
) {
  root.setAttribute("data-theme", resolved);
  root.setAttribute("data-theme-preference", preference);
  root.style.colorScheme = resolved;
  colourWindow(root.ownerDocument, resolved);
}

/**
 * Runs before the first paint, from the top of <body>. It repeats the logic
 * above without imports and tolerates blocked storage and a missing matchMedia.
 */
export function themeInitScript(): string {
  const key = JSON.stringify(THEME_STORAGE_KEY);
  // The page's own tag says light; only Dark needs one before the first paint.
  const edge = `if(t==="dark"){var m=document.createElement("meta");m.id="${WINDOW_COLOUR_ID}";m.name="theme-color";m.content="${WINDOW_COLOUR.dark}";document.head.prepend(m)}`;
  const company = `${COMPANY_TOKEN}.test(navigator.userAgent)`;
  const phone = `window.matchMedia(${JSON.stringify(DARK_SCHEME_QUERY)}).matches`;
  return `(function(){var d=document.documentElement,t="light",p=t,s=null;try{s=window.localStorage.getItem(${key})}catch(e){}if(s==="dark")p=t=s;else if(s!=="light"&&${company}){p="system";try{if(${phone})t="dark"}catch(e){}}d.setAttribute("data-theme",t);d.setAttribute("data-theme-preference",p);d.style.colorScheme=t;${edge}})();`;
}
