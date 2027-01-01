/**
 * Inside the Sales Xray phone app the website's own chrome (policy links,
 * marketing, the Sign in tab) is noise: the app is the product. The app says
 * it is the app with a user-agent token, "SalesXrayApp/<version>", on every
 * request from the first page load (agreed with the Android shell, 17 Oct
 * 2026). Builds from before that token still carry the phone bridge object.
 */
export const IN_APP_ATTRIBUTE = "data-sx-app";
const APP_TOKEN = /\bSalesXrayApp\/\d/;

export const COMPANY_ATTRIBUTE = "data-sx-company";
export const COMPANY_TOKEN =
  /(?:^|\s)SalesXrayApp\/\d\S*\s+SalesXrayCompany\/1(?=\s|$)/;

/** Presentation only. Membership and session scope come from the API. */
export function isCompanyAppUserAgent(ua: string | null | undefined): boolean {
  return COMPANY_TOKEN.test(ua ?? "");
}

export function isCompanyApp(): boolean {
  return (
    typeof window !== "undefined" &&
    isCompanyAppUserAgent(window.navigator.userAgent)
  );
}

export function isAppUserAgent(userAgent: string | null | undefined): boolean {
  return APP_TOKEN.test(userAgent ?? "");
}

/** In the phone app: its user-agent token, or the phone bridge older builds carry. */
export function looksLikeApp(
  userAgent: string | null | undefined,
  win?: unknown,
): boolean {
  if (isAppUserAgent(userAgent)) return true;
  try {
    return (
      typeof (win as { SXPhone?: unknown } | undefined)?.SXPhone !== "undefined"
    );
  } catch {
    return false;
  }
}

/**
 * Keeps html[data-sx-app] on inside the app (11 Dec 2026, Dipak's Redmi on
 * build 1.0.172): a page the phone's Back button brought back (back_forward)
 * had lost the mark the first-paint script set, so the app counted as the
 * website and shake to report, app-only layout and "android" in telemetry all
 * stopped until the app was closed. Sets it again now, on every pageshow and
 * whenever it is removed; `changed` hears each time it is set again.
 */
export function keepInAppMark(win: Window, changed?: () => void): () => void {
  const root = win.document.documentElement;
  const mark = () => {
    if (
      !root.hasAttribute(COMPANY_ATTRIBUTE) &&
      isCompanyAppUserAgent(win.navigator.userAgent)
    ) {
      root.setAttribute(COMPANY_ATTRIBUTE, "");
    }
    if (root.hasAttribute(IN_APP_ATTRIBUTE)) return;
    if (!looksLikeApp(win.navigator.userAgent, win)) return;
    root.setAttribute(IN_APP_ATTRIBUTE, "");
    changed?.();
  };
  mark();
  win.addEventListener("pageshow", mark);
  const observer =
    typeof MutationObserver === "undefined" ? null : new MutationObserver(mark);
  observer?.observe(root, {
    attributes: true,
    attributeFilter: [IN_APP_ATTRIBUTE, COMPANY_ATTRIBUTE],
  });
  return () => {
    win.removeEventListener("pageshow", mark);
    observer?.disconnect();
  };
}

const APPLE_DEVICE = /\b(?:iPhone|iPad|iPod)\b/;
type CapacitorWindow = { Capacitor?: { getPlatform?: () => unknown } };

/**
 * True inside the iPhone app (App Store rules apply, iOS QA 18 Nov 2026). The
 * iPhone shell (sales-xray-apps apps/phone, PR 35) is Capacitor: its bridge
 * says platform "ios", and its user agent is the iPhone's own plus the same
 * "SalesXrayApp/<version>" token the Android app sends. Android and the
 * website are never the iPhone app.
 */
export function isIPhoneApp(
  userAgent: string | null | undefined,
  win?: unknown,
): boolean {
  try {
    const platform = (
      win as CapacitorWindow | undefined
    )?.Capacitor?.getPlatform?.();
    if (platform === "ios") return true;
    if (platform === "android") return false;
  } catch {}
  return isAppUserAgent(userAgent) && APPLE_DEVICE.test(userAgent ?? "");
}

/**
 * Words the iPhone app never shows: App Store 2.3.10 allows no other phone
 * platform or store in the app. For text the server sends (release notes, the
 * update message), which may speak of the Android app.
 */
export function namesAndroid(text: string): boolean {
  return /\bandroid\b|\bplay store\b|\bgoogle play\b|\bAPKs?\b/i.test(text);
}

/**
 * The phone's own font size never resizes the app (owner, 18 Dec 2026: "the
 * phone's font must never resize what we decided here"; "Report a bug" fell to
 * a second line on some phones). Type is in rem, so the root stays at the
 * designed size: the page reads no font scale, from window.SXFontScale or from
 * the app's status, and drops the one an earlier version kept on the phone.
 * The app already pins its own text zoom at 100%.
 */
const OLD_FONT_SCALE_KEY = "sx.font-scale";

/** Runs before the first paint, so app-only layout never shifts in. */
export function inAppInitScript(): string {
  return `(function(){try{if(${APP_TOKEN.toString()}.test(navigator.userAgent)||typeof window.SXPhone!=="undefined")document.documentElement.setAttribute(${JSON.stringify(IN_APP_ATTRIBUTE)},"");if(${COMPANY_TOKEN.toString()}.test(navigator.userAgent))document.documentElement.setAttribute(${JSON.stringify(COMPANY_ATTRIBUTE)},"");try{localStorage.removeItem(${JSON.stringify(OLD_FONT_SCALE_KEY)})}catch(e){}}catch(e){}})();`;
}
