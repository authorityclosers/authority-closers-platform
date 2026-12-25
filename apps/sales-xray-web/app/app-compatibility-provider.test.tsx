import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  AppCompatibilityProvider,
  FeatureGate,
  PLAY_LISTING,
  useFeatureEnabled,
  useStoreVersion,
} from "./app-compatibility-provider";
import { type AppConfig } from "./app-compatibility";
import { APP_STORE_URL } from "./apps/iphone";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const config: AppConfig = {
  min_app_version: { android: "1.2.0", ios: "0.0.0", desktop: "0.0.0" },
  recommended_app_version: {
    android: "1.10.0",
    ios: "0.0.0",
    desktop: "0.0.0",
  },
  features_off: [],
};
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function Probe() {
  return (
    <>
      <span>
        {useFeatureEnabled("press_feedback") ? "enabled" : "disabled"}
      </span>
      <i data-store="">{useStoreVersion()}</i>
    </>
  );
}
async function mount(
  value: AppConfig = config,
  ua = "Android SalesXrayApp/1.0.0",
) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: true, json: async () => value }),
  );
  await act(async () =>
    root.render(
      <AppCompatibilityProvider>
        <p>Workspace</p>
        <Probe />
        <FeatureGate feature="press_feedback">
          <p>Tap feedback feature</p>
        </FeatureGate>
      </AppCompatibilityProvider>,
    ),
  );
}
it("blocks below minimum without dismiss", async () => {
  await mount();
  expect(host.querySelector("h1")?.textContent).toBe("Update Sales XRay");
  // The name stays whole on narrow phones: one unbreakable piece, in the
  // title and in the message (orchestrator, 29 Oct 2026).
  expect(host.querySelector("h1 span")?.textContent).toBe("Sales XRay");
  expect(host.querySelector("p span")?.textContent).toBe("Sales XRay");
  expect(host.textContent).not.toContain("Workspace");
  expect(host.textContent).not.toContain("Not now");
  expect(host.querySelector("a")?.getAttribute("href")).toBe(PLAY_LISTING);
  expect(fetch).toHaveBeenCalledWith(
    "/v1/app/config",
    expect.objectContaining({ credentials: "omit" }),
  );
});
it("never covers the app for a recommended version: it names it instead", async () => {
  await mount(config, "SalesXrayApp/1.2.0");
  expect(host.textContent).toContain("Workspace");
  expect(host.querySelector("h1")).toBeNull();
  expect(host.querySelector("[data-store]")?.textContent).toBe("1.10.0");
  await act(async () => root.unmount());
  root = createRoot(host);
  await mount(config, "SalesXrayApp/1.10.0");
  expect(host.querySelector("[data-store]")?.textContent).toBe("");
});
it("says nothing while the server names no version", async () => {
  await mount(
    {
      ...config,
      min_app_version: { android: "0.0.0", ios: "0.0.0", desktop: "0.0.0" },
      recommended_app_version: {
        android: "0.0.0",
        ios: "0.0.0",
        desktop: "0.0.0",
      },
    },
    "SalesXrayApp/1.0.0",
  );
  expect(host.querySelector("[data-store]")?.textContent).toBe("");
});
it("leaves browsers usable and switches a real feature off through the hook", async () => {
  await mount(
    { ...config, features_off: ["press_feedback"] },
    "Mozilla/5.0 Chrome/140",
  );
  expect(host.textContent).toContain("disabled");
  expect(host.textContent).toContain("Workspace");
  expect(host.textContent).not.toContain("Tap feedback feature");
});
it("fails open when config cannot be fetched", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("SalesXrayApp/1.0.0");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  await act(async () =>
    root.render(
      <AppCompatibilityProvider>
        <p>Workspace</p>
      </AppCompatibilityProvider>,
    ),
  );
  expect(host.textContent).toContain("Workspace");
  expect(host.querySelector("h1")).toBeNull();
});
it("fails open on invalid server config", async () => {
  await mount({ ...config, features_off: ["unknown"] } as unknown as AppConfig);
  expect(host.textContent).toContain("Workspace");
});
it("refreshes remote feature switches on focus", async () => {
  await mount(config, "Mozilla/5.0");
  expect(host.textContent).toContain("Tap feedback feature");
  vi.mocked(fetch).mockResolvedValue({
    ok: true,
    json: async () => ({ ...config, features_off: ["press_feedback"] }),
  } as Response);
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(host.textContent).not.toContain("Tap feedback feature");
});

it("asks for its settings on open and every five minutes after", async () => {
  vi.useFakeTimers();
  try {
    await mount(config, "Mozilla/5.0");
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTime(4 * 60_000));
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTime(56 * 60_000));
    expect(fetch).toHaveBeenCalledTimes(1 + 12);
  } finally {
    vi.useRealTimers();
  }
});

it("removes the real tap feedback listeners when remotely switched off", async () => {
  vi.useFakeTimers();
  try {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0");
    const { PressFeedback, PRESSED, PRESS_DELAY_MS } = await import(
      "./press-feedback"
    );
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => config }),
    );
    await act(async () =>
      root.render(
        <AppCompatibilityProvider>
          <button>Example action</button>
          <FeatureGate feature="press_feedback">
            <PressFeedback />
          </FeatureGate>
        </AppCompatibilityProvider>,
      ),
    );
    const button = host.querySelector("button")!;
    const press = () =>
      button.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          isPrimary: true,
          button: 0,
        }),
      );
    press();
    vi.advanceTimersByTime(PRESS_DELAY_MS);
    expect(button.hasAttribute(PRESSED)).toBe(true);
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      json: async () => ({ ...config, features_off: ["press_feedback"] }),
    } as Response);
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(button.hasAttribute(PRESSED)).toBe(false);
    press();
    vi.advanceTimersByTime(PRESS_DELAY_MS);
    expect(button.hasAttribute(PRESSED)).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) SalesXrayApp/1.0.0";
it("never asks the iPhone app for an Android version", async () => {
  await mount(config, IPHONE);
  expect(host.textContent).toContain("Workspace");
  expect(host.querySelector("h1")).toBeNull();
});
it("sends the iPhone app to the App Store, with no Google Play link or words", async () => {
  await mount(
    {
      ...config,
      min_app_version: { ...config.min_app_version, ios: "1.2.0" },
      message: "Update from Google Play today.",
    },
    IPHONE,
  );
  expect(host.querySelector("p")?.textContent).toBe(
    "Update the app in the App Store to keep using Sales XRay.",
  );
  expect(host.querySelector("a")?.getAttribute("href")).toBe(APP_STORE_URL);
  expect(host.querySelector("a")?.textContent).toBe("Open App Store");
  expect(host.textContent).not.toMatch(/google|android/i);
});

it("asks for the config no more while the app is out of sight", async () => {
  vi.useFakeTimers();
  try {
    await mount();
    const seen = vi.spyOn(document, "visibilityState", "get");
    seen.mockReturnValue("hidden");
    vi.mocked(fetch).mockClear();
    await act(async () => vi.advanceTimersByTime(3_600_000));
    expect(fetch).not.toHaveBeenCalled();
    seen.mockReturnValue("visible");
    await act(async () =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
