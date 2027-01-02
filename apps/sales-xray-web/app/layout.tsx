import { headers } from "next/headers";
import { serverReadsBuilt } from "./server-reads";
import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "@fontsource-variable/plus-jakarta-sans/wght.css";
import "@fontsource-variable/bricolage-grotesque/wght.css";
import "@fontsource-variable/newsreader/wght.css";
import "@fontsource-variable/noto-sans-devanagari/wght.css";
import "@fontsource-variable/noto-serif-devanagari/wght.css";
import "./lightbox/tokens.css";
import "./styles.css";
import { UploadSessionProvider } from "./hooks/upload-session";
import { UploadIndicator } from "./shell/upload-indicator";
import { themeControlEnabled, themeInitScript } from "./lightbox/theme";
import { earlyReadsScript } from "./early-reads";
import { oldWebViewScript } from "./old-webview";
import { uuidInitScript } from "./random-uuid";
import { desktopUiInitScript, sidebarInitScript } from "./shell/shell-store";
import { homeShapeInitScript } from "./dashboard/home-shape";
import { roomsInitScript } from "./shell/kept-rooms";
import { inAppInitScript, isCompanyAppUserAgent } from "./in-app";
import {
  glassInitScript,
  themePreviewEnabled,
  themePreviewScript,
} from "./ui/look";
import { ThemeProvider } from "./lightbox/theme-provider";

/** The app's type from the first paint (owner, 15 Nov 2026: "the system is
 *  battling"): Plus Jakarta's latin file preloaded with the page, with a fallback
 *  sized to its metrics, so a cold start never paints in the phone's own font and
 *  then swaps. The fontsource faces above cover the other scripts. */
const jakarta = localFont({
  src: "../node_modules/@fontsource-variable/plus-jakarta-sans/files/plus-jakarta-sans-latin-wght-normal.woff2",
  weight: "200 800",
  style: "normal",
  display: "swap",
  variable: "--sx-font-jakarta",
  adjustFontFallback: "Arial",
});
import { LiveDataBanner } from "./live-data-banner";
import {
  AppCompatibilityProvider,
  FeatureGate,
} from "./app-compatibility-provider";
import { AppSession } from "./app-session";
import { InitialSessionProvider } from "./initial-session";
import { DisplayDatesProvider } from "./display-clock";
import { serverDisplayDates, serverSession } from "./server-reads";
import { NoticeCenter } from "./notice-center";
import { ReleaseHoldBanner } from "./release-hold-banner";
import { TelemetryAuto } from "./telemetry-auto";
import { ClarityGate } from "./clarity";
import { TapReach } from "./ui/tap-reach";
import { PressFeedback } from "./press-feedback";
import { WebReady } from "./web-ready";
import { GetAppSheet } from "./testers/get-app-sheet";
import { PrePaintScript } from "./pre-paint-script";
import { LaunchKeeper } from "./shell/launch-keeper";
import { OfflineWatch } from "./shell/offline-watch";
import { ShellWorker } from "./shell/shell-worker";
import { doorInitScript } from "./door/door-mark";
import { SlowNetwork } from "./shell/slow-network";
import { slowNetworkScript } from "./shell/slow-network-script";
import { WINDOW_COLOUR } from "./window-colour";

export const metadata: Metadata = {
  title: "Sales XRay · Authority Closers",
  description:
    "Review the conversation. Understand the evidence. Practice with purpose.",
  robots: { index: false, follow: false },
};

/* Phones and a native wrapper (Capacitor): draw under the notch and home bar
   so the shell's safe-area padding applies, keep the browser chrome the
   app's colour, and let the keyboard shrink the layout rather than cover it.
   Zoom stays allowed for accessibility. */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  // Light until the page says otherwise (lightbox/theme.ts): the device's own
  // setting does not decide.
  themeColor: WINDOW_COLOUR.light,
};
export default async function Layout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // Where this server can read the API (dev), the session arrives with the
  // page, so pages that render their data on the server show it at once.
  // Dates in those pages are written as the browser will start writing them.
  const [initialSession, displayDates] = await Promise.all([
    serverSession(),
    serverDisplayDates(),
  ]);
  const companyOnServer =
    serverReadsBuilt() &&
    isCompanyAppUserAgent((await headers()).get("user-agent"));
  const liveDataMode = process.env.AC_SALES_XRAY_DEV_LIVE_DATA === "true";
  const themeControl = themeControlEnabled({
    NODE_ENV: process.env.NODE_ENV,
    AC_SALES_XRAY_THEME_PREVIEW: process.env.AC_SALES_XRAY_THEME_PREVIEW,
  });
  return (
    // data-lx-root keeps the learner-web embed tokens out of this document.
    // The pre-paint script may change the theme attributes before hydration.
    <html
      lang="en"
      className={jakarta.variable}
      data-lx-root=""
      data-theme="light"
      suppressHydrationWarning
    >
      {/* data-clarity-mask: Microsoft Clarity, where it runs at all (clarity.tsx),
          masks everything on the page, leads, calls, reports, transcripts and
          chats included, on top of the project's own Strict masking. */}
      <body className="sales-xray-document" data-clarity-mask="true">
        {/* Dev only: ?theme= sets the saved theme (ui/look.ts), before the
            theme script, which reads it. */}
        {themePreviewEnabled({ NODE_ENV: process.env.NODE_ENV }) ? (
          <PrePaintScript
            id="sales-xray-theme-preview"
            code={themePreviewScript()}
          />
        ) : null}
        {themeControl ? (
          <PrePaintScript id="sales-xray-theme-init" code={themeInitScript()} />
        ) : null}
        {/* Low-memory phones get a lighter glass from the first paint. */}
        <PrePaintScript id="sales-xray-glass-init" code={glassInitScript()} />
        <PrePaintScript
          id="sales-xray-sidebar-init"
          code={sidebarInitScript()}
        />
        {/* The desktop layout switch (desktop_calm): html[data-ui], calm only
            at 900 px and wider (shell/calm/desktop-ui.ts). */}
        <PrePaintScript id="sales-xray-ui-init" code={desktopUiInitScript()} />
        {/* Home's outline has the page's own shape from the first paint
            (dashboard/home-shape.ts). */}
        <PrePaintScript
          id="sales-xray-home-shape"
          code={homeShapeInitScript()}
        />
        {/* Recents waits as tall as it last stood (shell/kept-rooms.ts). */}
        <PrePaintScript id="sales-xray-rooms" code={roomsInitScript()} />
        {/* Inside the phone app, website-only chrome is hidden from the
            first paint (html[data-sx-app], styles.css). */}
        <PrePaintScript id="sales-xray-app-init" code={inAppInitScript()} />
        {/* Signed out here last time: the sign-in page from the first paint
            (door/door-mark.ts). */}
        <PrePaintScript id="sales-xray-door-init" code={doorInitScript()} />
        {/* "Slow network. Still loading…" after 5 s, even before the app's
            scripts arrive on a slow line (shell/slow-network.tsx). */}
        <PrePaintScript
          id="sales-xray-slow-network"
          code={slowNetworkScript()}
        />
        {/* Starts this page's reads while the HTML is still arriving, so the
            app finds its data ready instead of asking after it starts. */}
        {/* crypto.randomUUID over plain http (a test setup on a LAN), before
            anything calls it (v1.94, the real-iPhone check). */}
        <PrePaintScript id="sales-xray-uuid-init" code={uuidInitScript()} />
        {/* AbortSignal.any where an old Android WebView has none. */}
        <PrePaintScript id="sales-xray-old-webview" code={oldWebViewScript()} />
        <PrePaintScript id="sales-xray-early-reads" code={earlyReadsScript()} />
        <ThemeProvider controlEnabled={themeControl}>
          {/* The root layout persists across client navigation, so a live
              upload is owned here rather than by the page that started it. */}
          <AppCompatibilityProvider>
            <UploadSessionProvider>
              <InitialSessionProvider value={initialSession}>
                <DisplayDatesProvider value={displayDates}>
                  <AppSession companyOnServer={companyOnServer}>
                    {liveDataMode ? (
                      <LiveDataBanner>{children}</LiveDataBanner>
                    ) : (
                      children
                    )}
                  </AppSession>
                </DisplayDatesProvider>
              </InitialSessionProvider>
              <UploadIndicator />
              <NoticeCenter />
              {/* Releases: one fetch layer waits them out behind a calm banner. */}
              <ReleaseHoldBanner />
              {/* No internet: one calm line, and the screen keeps what it shows. */}
              <OfflineWatch />
              <SlowNetwork />
              {/* The offline screen's service worker; never in the phone apps.
                  AC_SALES_XRAY_SERVICE_WORKER=off removes it everywhere. */}
              <ShellWorker
                off={process.env.AC_SALES_XRAY_SERVICE_WORKER === "off"}
              />
              {/* Usage and performance telemetry, sent only for people it is on for. */}
              <TelemetryAuto />
              {/* Microsoft Clarity: only for a signed-in person it is on for, in production. */}
              <ClarityGate />
              <TapReach />
              {/* The installed computer app: a shortcut or "Open with" also opens
                  while a page without the app frame shows (computer-window.ts). */}
              <LaunchKeeper />
              <FeatureGate feature="press_feedback">
                <PressFeedback />
              </FeatureGate>
              {/* Inside the phone app: this page is up, so a new live web
                update is kept rather than rolled back (web-ready.tsx). */}
              <WebReady />
              {/* A Play tester on an Android browser: Play's two steps (13 Nov 2026). */}
              <GetAppSheet />
            </UploadSessionProvider>
          </AppCompatibilityProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
