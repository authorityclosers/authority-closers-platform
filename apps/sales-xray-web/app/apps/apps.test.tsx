import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { markStep, resetStepsForTests } from "../shell/step-back";
import { AppsView } from "./apps-view";
import { APP_STORE_URL } from "./iphone";
import {
  ANDROID_APK_URL,
  formatSize,
  latestAndroidRelease,
  readRelease,
  UNKNOWN_RELEASE,
} from "./release";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const SHA = "0d83526a89747b2571cc0c5d009c53c95c31d5ed9b384dcda9741f33c0f4d836";
// GitHub's /releases/latest answer for 0.3.35, trimmed.
const GITHUB = {
  tag_name: "sales-xray-android-latest",
  name: "Sales XRay for Android 0.3.35",
  prerelease: false,
  published_at: "2026-10-16T21:45:51Z",
  assets: [
    {
      name: "sales-xray-android.apk",
      size: 4099815,
      digest: `sha256:${SHA}`,
      updated_at: "2026-10-18T10:58:02Z",
    },
    { name: "SHA256SUMS.txt", size: 89, digest: "sha256:af32" },
  ],
};

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("reads version, size, SHA-256 and the APK's own date from the release", () => {
  expect(readRelease(GITHUB)).toEqual({
    url: ANDROID_APK_URL,
    version: "0.3.35",
    sizeBytes: 4099815,
    sha256: SHA,
    updatedAt: "2026-10-18T10:58:02Z",
  });
  expect(ANDROID_APK_URL).toBe(
    "https://github.com/authorityclosers/sales-xray-apps/releases/latest/download/sales-xray-android.apk",
  );
  expect(formatSize(4099815)).toBe("4.1 MB");
});

it("leaves out anything odd but keeps the download", () => {
  expect(readRelease(null)).toEqual(UNKNOWN_RELEASE);
  expect(readRelease({ assets: [{ name: "other.apk" }] })).toEqual(
    UNKNOWN_RELEASE,
  );
  const odd = readRelease({
    name: "no version",
    assets: [
      {
        name: "sales-xray-android.apk",
        size: -1,
        digest: "md5:x",
        updated_at: "soon",
      },
    ],
  });
  expect(odd).toEqual({ ...UNKNOWN_RELEASE });
  expect(odd.url).toBe(ANDROID_APK_URL);
});

it("falls back quietly when GitHub can't be reached", async () => {
  const down = vi.fn(async () => {
    throw new Error("offline");
  }) as unknown as typeof fetch;
  expect(await latestAndroidRelease(down)).toEqual(UNKNOWN_RELEASE);
  const limited = vi.fn(
    async () => new Response("{}", { status: 403 }),
  ) as unknown as typeof fetch;
  expect(await latestAndroidRelease(limited)).toEqual(UNKNOWN_RELEASE);
  const ok = vi.fn(async () =>
    Response.json(GITHUB),
  ) as unknown as typeof fetch;
  expect((await latestAndroidRelease(ok)).version).toBe("0.3.35");
});

it("offers one big Android download with a QR code, the file's facts and three steps", async () => {
  await act(async () =>
    root.render(<AppsView android={readRelease(GITHUB)} />),
  );
  const download = host.querySelector("a[download]") as HTMLAnchorElement;
  expect(download.textContent).toContain("Download for Android");
  expect(download.getAttribute("href")).toBe(ANDROID_APK_URL);
  expect(host.querySelector("svg title")?.textContent).toBe(
    "Scan with your Android phone's camera",
  );
  expect(host.textContent).toContain(
    "Version 0.3.35 · 4.1 MB · updated 18 Oct 2026",
  );
  expect(host.querySelector("code")?.textContent).toBe(SHA);
  const steps = [
    ...host.querySelectorAll('ol[aria-label="Install on Android"] li strong'),
  ];
  expect(steps.map((step) => step.textContent)).toEqual([
    "1. Download and open",
    "2. Allow the install",
    "3. Sign in",
  ]);
  expect(
    host.querySelector('[aria-label^="Android asks to allow installs"]'),
  ).not.toBeNull();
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

  await act(async () => root.render(<AppsView android={UNKNOWN_RELEASE} />));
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
  await act(async () => root.render(<AppsView android={UNKNOWN_RELEASE} />));
  expect(regions().filter((name) => name === "iPhone")).toHaveLength(1);
  expect(regions().indexOf("iPhone")).toBeLessThan(
    regions().indexOf("Android"),
  );
  expect(code()).toBe(false);
});

it("shows the meeting recorder and Chrome as coming soon", async () => {
  await act(async () => root.render(<AppsView android={UNKNOWN_RELEASE} />));
  for (const key of ["meetings", "chrome"]) {
    expect(
      host.querySelector(`[data-platform="${key}"]`)?.textContent,
    ).toContain("Coming soon");
  }
  // Without release details the button still downloads the newest APK.
  expect(host.textContent).toContain("Newest build");
  expect((host.querySelector("a[download]") as HTMLAnchorElement).href).toBe(
    ANDROID_APK_URL,
  );
  expect(host.querySelector("code")).toBeNull();
});

it("has a Back for someone who came from inside the app, and none for a visitor", async () => {
  await act(async () =>
    root.render(<AppsView android={readRelease(GITHUB)} />),
  );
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
  await act(async () =>
    root.render(<AppsView android={readRelease(GITHUB)} />),
  );
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Back"]')!.click(),
  );
  expect(back).toHaveBeenCalledTimes(1);
  back.mockRestore();
});

it("has that Back where the browser cannot list its history, too", async () => {
  const show = () =>
    act(async () => root.render(<AppsView android={readRelease(GITHUB)} />));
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
  await act(async () =>
    root.render(<AppsView android={readRelease(GITHUB)} />),
  );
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
