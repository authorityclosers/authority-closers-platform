import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { markStep, resetStepsForTests } from "../shell/step-back";
import { AppsView } from "./apps-view";
import { APP_STORE_URL } from "./iphone";
import { PLAY_OPT_IN_URL } from "./play";
import AppsPage, { metadata } from "./page";
import { QRCodeSVG } from "qrcode.react";
import { renderToStaticMarkup } from "react-dom/server";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  resetStepsForTests();
  history.replaceState(null, "", "/apps");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("keeps release assets and file metadata off the Android page and its metadata", async () => {
  const request = vi.fn(async () =>
    Response.json({
      assets: [
        {
          browser_download_url: "https://example.test/direct.apk",
          size: 4099815,
          digest: "sha256:untrusted",
        },
      ],
    }),
  );
  vi.stubGlobal("fetch", request);
  await act(async () => root.render(<AppsPage />));
  expect(request).not.toHaveBeenCalled();
  expect(JSON.stringify(metadata)).not.toMatch(
    /github|\.apk|sideload|allow installs|app file/i,
  );
  expect(host.innerHTML).not.toMatch(
    /direct\.apk|sha256:untrusted|4\.1 MB|Newest build|install from this source/i,
  );
  expect(host.querySelector("code")).toBeNull();
  expect(host.querySelector("a[download]")).toBeNull();
  expect(new URL(PLAY_OPT_IN_URL).hostname).toBe("play.google.com");
});

it("never takes another install destination from a query, fragment or release response", async () => {
  const where = location.href;
  try {
    for (const query of [
      "?android=https://example.test/direct.apk",
      "?download=1",
      "#file",
      "?url=other.apk",
    ]) {
      history.replaceState(null, "", "/apps" + query);
      await act(async () => root.render(<AppsPage key={query} />));
      const section = host.querySelector('section[aria-label="Android"]')!;
      expect([...section.querySelectorAll("a")].map((a) => a.href)).toEqual([
        PLAY_OPT_IN_URL,
      ]);
      expect(section.innerHTML).not.toMatch(/\.apk|github|sha-?256|app file/i);
    }
  } finally {
    history.replaceState(null, "", where);
  }
});

it("keeps Google Play available without a release API, even offline or rate limited", async () => {
  for (const mode of ["offline", "limited", "online"]) {
    const request = vi.fn(async () => {
      if (mode === "offline") throw new Error("offline");
      return Response.json(
        { url: "other.apk" },
        { status: mode === "limited" ? 403 : 200 },
      );
    });
    vi.stubGlobal("fetch", request);
    await act(async () => root.render(<AppsPage key={mode} />));
    expect(request).not.toHaveBeenCalled();
    expect(
      host
        .querySelector('section[aria-label="Android"] a')
        ?.getAttribute("href"),
    ).toBe(PLAY_OPT_IN_URL);
    expect(host.querySelector("a[download]")).toBeNull();
  }
});

it("encodes the existing Play destination in the Android QR and offers no file instructions", async () => {
  await act(async () => root.render(<AppsView />));
  const section = host.querySelector('section[aria-label="Android"]')!;
  expect(section.querySelector("a")?.textContent).toBe(
    "Testers: install from Google Play",
  );
  expect(section.querySelector("a")?.getAttribute("href")).toBe(
    PLAY_OPT_IN_URL,
  );
  const expected = document.createElement("div");
  expected.innerHTML = renderToStaticMarkup(
    <QRCodeSVG value={PLAY_OPT_IN_URL} size={112} marginSize={2} />,
  );
  expect(section.querySelector("svg title")?.textContent).toBe(
    "Scan with your Android phone's camera",
  );
  const paths = (node: Element) =>
    [...node.querySelectorAll("path")].map((path) => path.getAttribute("d"));
  expect(paths(expected).length).toBeGreaterThan(0);
  expect(paths(section.querySelector("figure")!)).toEqual(paths(expected));
  expect(section.querySelector("details, a[download], ol, code")).toBeNull();
  expect(section.innerHTML).not.toMatch(
    /\.apk|github|SHA-256|Download for Android|allow installs|allow from this source/i,
  );
});

it("offers the iPhone app on the App Store, first to someone on an iPhone", async () => {
  const regions = () =>
    [...host.querySelectorAll("section[aria-label]")].map((section) =>
      section.getAttribute("aria-label"),
    );
  const code = () =>
    [...host.querySelectorAll("svg title")].some(
      (title) => title.textContent === "Scan with your iPhone's camera",
    );

  await act(async () => root.render(<AppsView />));
  const link = host.querySelector(`a[href="${APP_STORE_URL}"]`);
  expect(link?.textContent).toBe("Get it on the App Store");
  expect(code()).toBe(true);
  expect(regions().indexOf("iPhone")).toBeGreaterThan(
    regions().indexOf("Android"),
  );

  await act(async () => root.unmount());
  vi.stubGlobal("navigator", {
    ...navigator,
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1",
    maxTouchPoints: 5,
  });
  root = createRoot(host);
  await act(async () => root.render(<AppsView />));
  expect(regions().filter((name) => name === "iPhone")).toHaveLength(1);
  expect(regions().indexOf("iPhone")).toBeLessThan(
    regions().indexOf("Android"),
  );
  expect(code()).toBe(false);
});

it("shows the meeting recorder and Chrome as coming soon", async () => {
  await act(async () => root.render(<AppsView />));
  for (const key of ["meetings", "chrome"]) {
    expect(
      host.querySelector(`[data-platform="${key}"]`)?.textContent,
    ).toContain("Coming soon");
  }
  expect(host.textContent).not.toContain("Newest build");
  expect(host.querySelector("a[download]")).toBeNull();
  expect(
    host.querySelector('section[aria-label="Android"] a')?.getAttribute("href"),
  ).toBe(PLAY_OPT_IN_URL);
  expect(host.querySelector("code")).toBeNull();
});

it("has a Back for someone who came from inside the app, and none for a visitor", async () => {
  await act(async () => root.render(<AppsView />));
  expect(host.querySelector('[aria-label="Back"]')).toBeNull();
  await act(async () => root.unmount());

  const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
  vi.stubGlobal("navigation", {
    currentEntry: { index: 1 },
    entries: () => [
      { url: `${window.location.origin}/settings/devices` },
      { url: `${window.location.origin}/apps` },
    ],
  });
  root = createRoot(host);
  await act(async () => root.render(<AppsView />));
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Back"]')!.click(),
  );
  expect(back).toHaveBeenCalledTimes(1);
  back.mockRestore();
});

it("has that Back where the browser cannot list its history, too", async () => {
  const show = () => act(async () => root.render(<AppsView />));
  const arrow = () => host.querySelector('[aria-label="Back"]');
  resetStepsForTests();
  window.history.replaceState(null, "", "/apps");
  await show();
  // The visit's first page has nothing behind it.
  expect(arrow()).toBeNull();
  await act(async () => root.unmount());
  root = createRoot(host);
  resetStepsForTests();
  window.history.replaceState(null, "", "/settings/devices");
  markStep();
  window.history.pushState({ __NA: true }, "", "/apps");
  await show();
  expect(arrow()).not.toBeNull();
  window.history.replaceState(null, "", "/");
});

it("shows the iPhone app only what is true on an iPhone", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) SalesXrayApp/0.3",
  );
  await act(async () => root.render(<AppsView />));
  vi.restoreAllMocks();
  expect(host.textContent).toContain(
    "You're using Sales XRay for iPhone. Updates come from the App Store.",
  );
  expect(host.textContent).toContain("Apple lets no app read call recordings.");
  expect(host.textContent).not.toMatch(
    /android|google|\bapk\b|windows|chrome|logs every/i,
  );
  expect(host.querySelector("a[download]")).toBeNull();
  expect(
    [...host.querySelectorAll("a")].map((link) => link.getAttribute("href")),
  ).toEqual(["/", "/privacy", "/terms", "/contact"]);
});

it.each(["direct", "play"] as const)(
  "keeps the Android links for %s installations",
  async (store) => {
    const phone = await import("../leads/native-phone");
    const policy = await import("../purchase-policy");
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Android SalesXrayApp/0.3",
    );
    vi.spyOn(phone, "phoneStatus").mockResolvedValue({
      platform: "android",
      store,
    } as Awaited<ReturnType<typeof phone.phoneStatus>>);
    policy.resetPurchaseStoreForTests();
    try {
      await act(async () => root.render(<AppsView />));
      const android = host.querySelector('section[aria-label="Android"]')!;
      expect(
        Array.from(android.querySelectorAll("a"), (a) =>
          a.getAttribute("href"),
        ),
      ).toEqual(store === "direct" ? [PLAY_OPT_IN_URL] : []);
      expect(android.innerHTML).not.toMatch(/\.apk|github|app file/i);
    } finally {
      vi.restoreAllMocks();
      document.documentElement.removeAttribute("data-sx-app");
      policy.resetPurchaseStoreForTests();
    }
  },
);
