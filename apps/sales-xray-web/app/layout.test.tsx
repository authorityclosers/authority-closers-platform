import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

// next/font runs in Next's compiler, not in vitest: a stand-in with its shape.
vi.mock("next/font/local", () => ({
  default: () => ({ className: "", variable: "sx-font-jakarta", style: {} }),
}));

import Layout from "./layout";
import { themeInitScript } from "./lightbox/theme";
import { oldWebViewScript } from "./old-webview";
import { glassInitScript, themePreviewScript } from "./ui/look";

afterEach(() => vi.unstubAllEnvs());

// The layout is async: where the server can read the API it reads the session
// first. Without an API origin (here) it reads nothing.
async function markup() {
  vi.stubEnv("AC_CONVERSATION_API_ORIGIN", "");
  return renderToStaticMarkup(await Layout({ children: <p>Workspace</p> }));
}

it("marks the standalone document, starts light and runs the theme preview, then the theme script, first", async () => {
  vi.stubEnv("NODE_ENV", "development");
  const html = await markup();
  // The preloaded font's class (next/font) rides on the html element.
  expect(html).toMatch(
    /^<html lang="en" class="sx-font-jakarta" data-lx-root="" data-theme="light">/,
  );
  expect(html).toContain(
    `<body class="sales-xray-document" data-clarity-mask="true"><script id="sales-xray-theme-preview">${themePreviewScript()}</script><script id="sales-xray-theme-init">${themeInitScript()}</script><script id="sales-xray-glass-init">${glassInitScript()}</script>`,
  );
  expect(html).toContain("<p>Workspace</p>");
});

it("follows the phone's theme in production from the first paint, unless held light", async () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("AC_SALES_XRAY_THEME_PREVIEW", "");
  const production = await markup();
  // Owner, 24 Oct 2026: System by default, set before the first paint.
  expect(production).toContain(
    `<script id="sales-xray-theme-init">${themeInitScript()}</script>`,
  );
  // ?theme= is the dev server's only; low-memory phones' lighter glass is
  // everyone's.
  expect(production).not.toContain("sales-xray-theme-preview");
  expect(production).toContain(
    `<script id="sales-xray-glass-init">${glassInitScript()}</script>`,
  );

  vi.stubEnv("AC_SALES_XRAY_THEME_PREVIEW", "0");
  const held = await markup();
  expect(held).toContain('data-theme="light"');
  expect(held).not.toContain("sales-xray-theme-init");
});

it("gives an old Android WebView AbortSignal.any before the app starts", async () => {
  // Without it a report's own reads stopped the whole screen (Chrome 100-115).
  expect(await markup()).toContain(
    `<script id="sales-xray-old-webview">${oldWebViewScript()}</script>`,
  );
});

it("draws under phone notches and keeps zoom allowed (native-wrapper ready)", async () => {
  const { viewport } = await import("./layout");
  expect(viewport).toMatchObject({
    width: "device-width",
    initialScale: 1,
    viewportFit: "cover",
    interactiveWidget: "resizes-content",
  });
  // Pinch zoom stays available: no maximumScale or userScalable lock.
  expect(viewport).not.toHaveProperty("maximumScale");
  expect(viewport).not.toHaveProperty("userScalable");
  // Light whatever the device says, until the page's own theme takes over.
  expect(viewport.themeColor).toBe("#f2f3f7");
});
