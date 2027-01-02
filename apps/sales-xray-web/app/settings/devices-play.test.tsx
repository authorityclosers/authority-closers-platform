// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Settings → Devices: the Google Play app updates only through Play (Play's
// Device and Network Abuse policy), so it links to no APK.
vi.mock("next/navigation", () => ({
  usePathname: () => "/settings/devices",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props} href={href} />
  ),
}));
vi.mock("../account-settings", () => ({ AccountSettings: () => null }));
vi.mock("../organisation/organisation-view", () => ({
  OrganisationView: () => null,
}));
vi.mock("../leads/alerts-card", () => ({ AlertsCard: () => null }));
vi.mock("./developers", () => ({ DevelopersSection: () => null }));
vi.mock("./connected-apps", () => ({ ConnectedApps: () => null }));
const store = vi.hoisted(() => ({ source: "browser" }));
vi.mock("../purchase-policy", async (original) => {
  const actual = await original<typeof import("../purchase-policy")>();
  return { ...actual, usePhoneStore: () => store.source };
});

import { PLAY_OPT_IN_URL } from "../apps/play";
import { SettingsSectionView } from "./sections";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const openRow = (name: string) =>
  act(async () =>
    [...host.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")]
      .find((row) => row.textContent?.startsWith(name))!
      .click(),
  );
const apkLinks = () =>
  Array.from(host.querySelectorAll("a")).filter(
    (link) =>
      /\.apk|github\.com/i.test(link.href) ||
      link.getAttribute("href") === "/apps",
  );

it("offers only the existing Play link for Android and keeps the computer app", async () => {
  store.source = "browser";
  await act(async () => root.render(<SettingsSectionView id="devices" />));
  await openRow("Android app");
  const links = Array.from(host.querySelectorAll("a"));
  const play = links.findIndex(
    (link) => link.getAttribute("href") === PLAY_OPT_IN_URL,
  );
  expect(links[play]?.textContent).toBe("Testers: install from Google Play");
  expect(host.innerHTML).not.toMatch(/\.apk|github\.com|app file/i);
  expect(
    apkLinks().map((link) => [link.textContent, link.getAttribute("href")]),
  ).toEqual([["On your computerInstall", "/apps"]]);
  expect(links.indexOf(apkLinks()[0])).toBeGreaterThan(play);
});

it("links to no APK inside the Google Play app", async () => {
  store.source = "play";
  await act(async () => root.render(<SettingsSectionView id="devices" />));
  expect(apkLinks()).toEqual([]);
  expect(host.textContent).toContain("Android appFrom Google Play");
  // Phone setup is on the same screen inside the app (phone-panel.test.tsx).
});

it("says iPhone and the App Store inside the iPhone app, nothing of Android", async () => {
  store.source = "play";
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) SalesXrayApp/0.3",
  );
  await act(async () => root.render(<SettingsSectionView id="devices" />));
  expect(host.textContent).toContain(
    "You're using Sales XRay for iPhone. Updates come from the App Store.",
  );
  await openRow("Microphone");
  expect(host.textContent).toContain(
    "Used when you speak a question to Ask Dipak or record a voice note.",
  );
  expect(host.textContent).not.toMatch(/android|google play|\bapk\b|browser/i);
  expect(host.querySelector('a[href*="play.google"]')).toBeNull();
});

it("keeps Play and the computer link on a direct installation without a file download", async () => {
  store.source = "direct";
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Android SalesXrayApp/0.3",
  );
  await act(async () => root.render(<SettingsSectionView id="devices" />));
  expect(host.textContent).toContain("Android appInstalled");
  expect(host.textContent).not.toContain("From Google Play");
  await openRow("Android app");
  expect(host.innerHTML).not.toMatch(/\.apk|github\.com|app file/i);
  expect(
    apkLinks().map((link) => [link.textContent, link.getAttribute("href")]),
  ).toEqual([["On your computerInstall", "/apps"]]);
  expect(
    host.querySelector('a[href="' + PLAY_OPT_IN_URL + '"]')?.textContent,
  ).toBe("Testers: install from Google Play");
});

it("keeps the company app without a file or computer download even with direct status", async () => {
  store.source = "direct";
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Android SalesXrayApp/2 SalesXrayCompany/1",
  );
  await act(async () => root.render(<SettingsSectionView id="devices" />));
  expect(host.textContent).toContain("Android appInstalled");
  expect(host.textContent).not.toContain("From Google Play");
  expect(apkLinks()).toEqual([]);
  expect(
    host.querySelector('[data-sx-feature="settings_sections_download"]'),
  ).toBeNull();
});
