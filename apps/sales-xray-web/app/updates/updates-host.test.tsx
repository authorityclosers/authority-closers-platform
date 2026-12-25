import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { push, replace, store } = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  store: { version: null as string | null },
}));
vi.mock("../shell/app-router", () => {
  const router = { push, replace };
  return { useAppRouter: () => router };
});
vi.mock("../app-compatibility-provider", () => ({
  PLAY_LISTING: "https://play.example/app",
  useStoreVersion: () => store.version,
}));

import type { UpdateNote } from "../shell/updates-client";
import type { useShellUpdates } from "../shell/updates-store";
import { arrivedSince, keepPlace } from "./arrival";
import {
  nextPopup,
  READY_AFTER_MS,
  resetPopupsForTests,
  takeNow,
  UpdatesHost,
} from "./updates-host";
import {
  refreshUpdates,
  resetUpdatesForTests,
  takeStoreUpdate,
  takeUpdate,
  updatesNow,
} from "./use-app-updates";
import { kindOf, type Facts } from "./update-state";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const OLD = "aaaaaaaaaaaa";
const NEW = "bbbbbbbbbbbb";
const full = (release: string) => release + "0".repeat(28);
const START = Date.parse("2026-12-24T10:00:00Z");
const note = (title: string, minutes: number): UpdateNote => ({
  key: title,
  version: 1,
  release_id: NEW,
  date: "2026-12-24",
  title,
  items: ["Item"],
  major: false,
  draft: false,
  seen: false,
  published_at: new Date(START + minutes * 60_000).toISOString(),
});
const news = (...notes: UpdateNote[]) =>
  ({ notes, status: "ready" }) as unknown as ReturnType<typeof useShellUpdates>;
const pending = { version: "1.71.0", id: "x", sha: full(NEW) };
let host: HTMLDivElement;
let root: Root;

/** The Android app's bridge, answering as the installed app does. */
function phone(live: object, updates?: string[], more: object = {}) {
  const listeners: ((event: { data: string }) => void)[] = [];
  const asked: string[] = [];
  vi.stubGlobal("SXPhone", {
    addEventListener: (_: string, run: (typeof listeners)[number]) =>
      listeners.push(run),
    postMessage: (raw: string) => {
      const { id, method } = JSON.parse(raw) as { id: string; method: string };
      asked.push(method);
      const shell = {
        on: true,
        sha: full(OLD),
        builtAtMs: 1_000,
        liveWeb: { enabled: true, ...live },
        updates,
        ...more,
      };
      const results: Record<string, unknown> = {
        webShell: shell,
        checkUpdate: shell,
        restartIntoUpdate: { started: true },
        openStoreUpdate: { opened: true },
        status: { platform: "android", version: "1.2.0", store: "play" },
      };
      const known = method in results;
      if (method === "checkUpdate" && !updates) return;
      queueMicrotask(() =>
        listeners.forEach((run) =>
          run({
            data: JSON.stringify({
              id,
              ok: known,
              result: results[method],
              error: known ? undefined : "unknown_method",
            }),
          }),
        ),
      );
    },
  });
  return asked;
}
/** The website's own line and the signed manifest of the app's copy. An app's
 *  first copy answered /health itself, with no release. */
const served = (release: string, health: string = release) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) =>
      Response.json(
        path === "/health"
          ? { status: "ok", release_id: health }
          : {
              payload: JSON.stringify({
                sha: full(release),
                commitAtMs: 2_000,
              }),
            },
      ),
    ),
  );
/** The build's own release; none in the Android app's copies until now. */
const runs = (release: string) => {
  vi.stubEnv("NEXT_PUBLIC_AC_RELEASE_ID", release);
  resetUpdatesForTests({ own: release || null });
};
const mount = (updates: ReturnType<typeof useShellUpdates>) =>
  act(async () => root.render(<UpdatesHost updates={updates} />));
const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
const popup = () => document.querySelector("[data-update-popup]");
const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (entry) => entry.textContent === name,
  )!;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
  localStorage.clear();
  sessionStorage.clear();
  store.version = null;
  push.mockReset();
  replace.mockReset();
  resetPopupsForTests();
  runs(OLD);
  served(OLD);
  window.history.replaceState(null, "", "/dashboard");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("says a new version once, with the news since the last one, and leads to it", async () => {
  arrivedSince(OLD, START - 60_000);
  runs(NEW);
  served(NEW);
  const updates = news(note("Calls open faster", 1), note("Old", -60));
  await mount(updates);
  expect(popup()).toBeNull();
  await wait(3_000);
  expect(popup()?.getAttribute("data-update-popup")).toBe("arrived");
  expect(popup()?.querySelector("h2")?.textContent).toBe(
    "Sales XRay is updated",
  );
  expect(popup()?.querySelectorAll("li")).toHaveLength(1);
  expect(popup()?.textContent).toContain("Calls open faster");
  // The sheet's own step in the history is left for the page to cover: taking
  // it back would undo the move.
  const travels = vi.spyOn(window.history, "go");
  await act(async () => button("See it").click());
  expect(push).toHaveBeenCalledWith("/settings/app-updates");
  await wait(1_000);
  expect(travels).not.toHaveBeenCalled();
  // Opened again: not a second time.
  await act(async () => root.unmount());
  resetPopupsForTests();
  root = createRoot(host);
  await mount(updates);
  await wait(60_000);
  expect(document.querySelector("dialog[open]")).toBeNull();
});

it("takes a version nobody sees a change of without a word", async () => {
  arrivedSince(OLD, START);
  runs(NEW);
  await mount(news(note("Old", -60)));
  await wait(60_000);
  expect(popup()).toBeNull();
});

it.each(["a sheet is open", "words are typed", "a report is read"])(
  "waits for a calm moment: %s",
  async (why) => {
    arrivedSince(OLD, START - 60_000);
    runs(NEW);
    const other = document.createElement(
      why === "a sheet is open" ? "dialog" : "textarea",
    );
    if (other instanceof HTMLTextAreaElement) other.value = "Hello";
    else other.setAttribute("open", "");
    if (why === "a report is read")
      window.history.replaceState(null, "", "/analysis/made-up-call");
    else document.body.append(other);
    await mount(news(note("Calls open faster", 1)));
    await wait(60_000);
    expect(popup()).toBeNull();
    other.remove();
    window.history.replaceState(null, "", "/leads");
    await wait(3_000);
    expect(popup()).not.toBeNull();
  },
);

it("offers a version that waits, after a while, once", () => {
  arrivedSince(OLD, START);
  const facts: Facts = {
    ...updatesNow(),
    place: "website",
    served: NEW,
    storeVersion: null,
  };
  const none = news();
  expect(nextPopup(facts, none, [], false, START)).toBeNull();
  const next = nextPopup(facts, none, [], false, START + READY_AFTER_MS);
  expect(next?.popup).toMatchObject({ kind: "ready", takes: true });
  next?.shown();
  expect(
    nextPopup(facts, none, [], false, START + 2 * READY_AFTER_MS),
  ).toBeNull();
});

it("offers the store's new app once, and never both at one time", () => {
  arrivedSince(OLD, START);
  const facts: Facts = {
    ...updatesNow(),
    place: "android",
    storeVersion: "1.3.0",
  };
  const next = nextPopup(facts, news(), [], false, START);
  expect(next?.popup.kind).toBe("store");
  next?.shown();
  expect(nextPopup(facts, news(), [], false, START)).toBeNull();
  // The version that arrived comes first.
  expect(
    nextPopup(
      { ...facts, own: NEW, storeVersion: "1.4.0" },
      news(note("Calls open faster", 1)),
      [],
      false,
      START + 120_000,
    )?.popup.kind,
  ).toBe("arrived");
});

it("opens the screen an update closed, and leaves another address alone", async () => {
  keepPlace("/leads/made-up?tab=notes", START);
  await mount(news());
  expect(replace).toHaveBeenCalledWith("/leads/made-up?tab=notes");
  await act(async () => root.unmount());
  replace.mockReset();
  root = createRoot(host);
  keepPlace("/leads/made-up", START);
  window.history.replaceState(null, "", "/chats");
  await mount(news());
  expect(replace).not.toHaveBeenCalled();
});

it("reads the installed Android app and closes it for the waiting pages", async () => {
  const exitApp = vi.fn(async () => undefined);
  vi.stubGlobal("Capacitor", {
    getPlatform: () => "android",
    isPluginAvailable: () => true,
    Plugins: { App: { exitApp } },
  });
  const asked = phone({ serving: "1.70.0", lastResult: "downloaded", pending });
  served(NEW);
  const facts = await refreshUpdates(true);
  expect(facts).toMatchObject({
    place: "android",
    closes: true,
    failed: false,
    app: { version: "1.2.0", store: "play" },
  });
  // The installed app has no check of its own: it isn't asked for one.
  expect(asked).not.toContain("checkUpdate");
  window.history.replaceState(null, "", "/leads/made-up");
  expect(await takeUpdate()).toBe(true);
  expect(exitApp).toHaveBeenCalledTimes(1);
  expect(localStorage.getItem("sx.updates.place")).toContain("/leads/made-up");
});

it("uses the next app's own ways when it says it has them", async () => {
  const asked = phone(
    { serving: "1.70.0", lastResult: "downloaded", pending },
    ["checkUpdate", "restartIntoUpdate", "openStoreUpdate"],
  );
  await refreshUpdates(true);
  expect(asked).toContain("checkUpdate");
  expect(await takeUpdate()).toBe(true);
  expect(asked).toContain("restartIntoUpdate");
  const open = vi.fn();
  await takeStoreUpdate({ ...updatesNow(), storeVersion: "1.3.0" }, open);
  expect(asked).toContain("openStoreUpdate");
  expect(open).not.toHaveBeenCalled();
});

it("loads the website again, and never while a file goes up", async () => {
  served(NEW);
  await refreshUpdates();
  const reload = vi.fn();
  expect(await takeUpdate(undefined, { reload })).toBe(true);
  expect(reload).toHaveBeenCalledTimes(1);
  const facts = { ...updatesNow(), storeVersion: null };
  await takeNow(facts, true);
  expect(reload).toHaveBeenCalledTimes(1);
});

it("says so when the server can't be reached, and keeps the last check's time", async () => {
  await refreshUpdates();
  const { checkedAt } = updatesNow();
  expect(checkedAt).toBe(START);
  vi.setSystemTime(START + 60_000);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  await refreshUpdates();
  expect(updatesNow()).toMatchObject({
    failed: true,
    offline: true,
    checkedAt: START,
  });
});

it("sends the iPhone app to the App Store only", async () => {
  const open = vi.fn();
  await takeStoreUpdate(
    { ...updatesNow(), place: "iphone", storeVersion: "1.3.0" },
    open,
  );
  expect(open).toHaveBeenCalledWith(
    expect.stringMatching(/^https:\/\/apps\.apple\.com\//),
  );
});

describe("the Android app, whose copy of the pages names no release", () => {
  const current = { serving: "1.70.0", lastResult: "current" };
  beforeEach(() => runs(""));

  it("knows from the app which release is on screen, and says when it is new", async () => {
    arrivedSince(OLD, START - 60_000);
    phone(current, undefined, { sha: full(NEW) });
    served(NEW);
    await mount(news(note("Calls open faster", 1)));
    await wait(10_000);
    expect(updatesNow().own).toBe(NEW);
    expect(popup()?.getAttribute("data-update-popup")).toBe("arrived");
  });

  it("is the newest only when the signed manifest names this very release", async () => {
    phone(current);
    served(OLD);
    await refreshUpdates();
    expect(kindOf({ ...updatesNow(), storeVersion: null })).toBe("newest");
    // The first copy in the app answers /health itself: that proves nothing.
    served(NEW, "local-unreleased");
    await refreshUpdates();
    expect(kindOf({ ...updatesNow(), storeVersion: null })).toBe("downloading");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ payload: "{" })),
    );
    await refreshUpdates();
    expect(updatesNow()).toMatchObject({ failed: true, offline: false });
  });

  it("offers a version that waits, once, and the store's once", async () => {
    vi.stubGlobal("Capacitor", {
      getPlatform: () => "android",
      Plugins: { App: { exitApp: vi.fn() } },
    });
    phone({ ...current, pending });
    served(NEW);
    await mount(news());
    await wait(READY_AFTER_MS + 10_000);
    expect(popup()?.getAttribute("data-update-popup")).toBe("ready");
    await act(async () => button("Later").click());
    await wait(3 * READY_AFTER_MS);
    expect(document.querySelector("dialog[open]")).toBeNull();
    store.version = "1.3.0";
    await act(async () => root.unmount());
    root = createRoot(host);
    resetPopupsForTests();
    await mount(news());
    await wait(10_000);
    expect(popup()?.getAttribute("data-update-popup")).toBe("store");
    await act(async () => button("Later").click());
    await wait(3 * READY_AFTER_MS);
    expect(document.querySelector("dialog[open]")).toBeNull();
  });

  it("says nothing for an app that doesn't answer", async () => {
    vi.stubGlobal("SXPhone", {
      addEventListener: () => undefined,
      postMessage: () => undefined,
    });
    const asked = refreshUpdates();
    await wait(6_000);
    await asked;
    expect(kindOf({ ...updatesNow(), storeVersion: null })).toBe("failed");
  });
});

it("looks again when somebody asks during a quiet look", async () => {
  const asked = phone({ lastResult: "current" }, ["checkUpdate"]);
  void refreshUpdates();
  await refreshUpdates(true);
  expect(asked).toContain("checkUpdate");
});

it("never loads the website again without internet", async () => {
  served(NEW);
  await refreshUpdates();
  const facts = { ...updatesNow(), storeVersion: null };
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  const reload = vi.fn();
  await takeNow(facts, false, { reload });
  expect(reload).not.toHaveBeenCalled();
  served(NEW);
  await takeNow(facts, false, { reload });
  expect(reload).toHaveBeenCalledTimes(1);
});

it("sends the app from the download link to no store", async () => {
  const open = vi.fn();
  await takeStoreUpdate(
    { ...updatesNow(), place: "android", from: "direct", storeVersion: null },
    open,
  );
  expect(open).not.toHaveBeenCalled();
});

it("waits while somebody answers the company's questions, and says it after", async () => {
  arrivedSince(OLD, START - 60_000);
  runs(NEW);
  served(NEW);
  window.history.replaceState(null, "", "/welcome?sell=1");
  await mount(news(note("Calls open faster", 1)));
  await wait(30_000);
  expect(popup()).toBeNull();
  window.history.replaceState(null, "", "/dashboard");
  await wait(3_000);
  expect(popup()?.getAttribute("data-update-popup")).toBe("arrived");
});
