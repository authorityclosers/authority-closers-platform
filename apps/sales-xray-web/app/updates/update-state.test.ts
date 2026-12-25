import { describe, expect, it } from "vitest";

import { parseWebShell } from "../leads/native-phone";
import {
  checkedWords,
  kindOf,
  say,
  storeNews,
  waitingId,
  wayOf,
  type Facts,
} from "./update-state";

const OLD = "aaaaaaaaaaaa";
const NEW = "bbbbbbbbbbbb";
/** What the present Android app answers to "webShell". */
const answer = (live: object = {}, more: object = {}) =>
  parseWebShell({
    available: true,
    on: true,
    fresh: true,
    source: "update",
    sha: OLD + "c".repeat(28),
    builtAtMs: 1_000,
    version: "1.70.0",
    liveWeb: {
      enabled: true,
      nativeContract: 2,
      serving: "1.70.0",
      refused: 0,
      checkedAtMs: 500,
      lastResult: "current",
      ...live,
    },
    ...more,
  });
const web: Facts = {
  place: "website",
  own: OLD,
  served: OLD,
  shell: null,
  closes: false,
  storeVersion: null,
  checking: false,
  failed: false,
  checkedAt: 1,
};
const phone: Facts = {
  ...web,
  place: "android",
  shell: answer(),
  closes: true,
  from: "play",
};
const pending = {
  version: "1.71.0",
  id: "1.71.0-bb",
  sha: NEW + "c".repeat(28),
};

describe("what waits", () => {
  it("is the server's release on the website and the iPhone app", () => {
    expect(kindOf(web)).toBe("newest");
    expect(waitingId({ ...web, served: NEW })).toBe(NEW);
    expect(kindOf({ ...web, served: NEW })).toBe("waiting");
    expect(wayOf({ ...web, place: "iphone" })).toBe("reload");
  });
  it("is the downloaded copy in the Android app, not the server's release", () => {
    // The server is ahead, the phone is still fetching it.
    expect(kindOf({ ...phone, served: NEW })).toBe("downloading");
    const ready = { ...phone, served: NEW, shell: answer({ pending }) };
    expect(waitingId(ready)).toBe("1.71.0");
    expect(kindOf(ready)).toBe("waiting");
  });
  it("is nothing while the app tries that very copy", () => {
    const trying = { ...phone, own: NEW, shell: answer({ pending }) };
    expect(waitingId(trying)).toBeNull();
  });
  it("is nothing on a build without a release", () => {
    expect(waitingId({ ...web, own: null, served: NEW })).toBeNull();
  });
});

it("takes it by the best way this app has, and by hand when it has none", () => {
  const ready = { ...phone, shell: answer({ pending }) };
  expect(wayOf(ready)).toBe("close");
  expect(wayOf({ ...ready, closes: false })).toBe("hand");
  expect(
    wayOf({
      ...ready,
      shell: answer({ pending }, { updates: ["restartIntoUpdate"] }),
    }),
  ).toBe("swap");
  // An app on the live website reads the newest pages like a browser.
  expect(wayOf({ ...ready, shell: answer({}, { on: false }) })).toBe("reload");
});

it("never offers a button that does nothing", () => {
  const ready = { ...phone, shell: answer({ pending }) };
  expect(say("waiting", { ...ready, closes: false }).action).toBeNull();
  expect(say("waiting", { ...ready, closes: false }).line).toBe(
    "Close the app fully, then open it again.",
  );
  expect(say("waiting", ready).action?.does).toBe("take");
  expect(say("waiting", ready).line).toContain("The app closes.");
});

it("says each state in its own words", () => {
  expect(kindOf({ ...web, failed: true })).toBe("failed");
  // A quiet look keeps what the last one proved.
  expect(kindOf({ ...web, checking: true })).toBe("newest");
  expect(kindOf({ ...web, served: null, checkedAt: null })).toBe("checking");
  expect(kindOf({ ...phone, storeVersion: "1.3.0" })).toBe("store");
  expect(say("newest", web).title).toBe("You have the newest version");
  expect(say("store", phone).title).toBe("A new app is on Google Play");
});

it("keeps Google Play and Android out of the iPhone app", () => {
  const iphone: Facts = { ...web, place: "iphone", storeVersion: "1.3.0" };
  for (const kind of [
    "store",
    "old",
    "waiting",
    "newest",
    "failed",
    "held",
    "downloading",
    "checking",
  ] as const)
    expect(JSON.stringify(say(kind, iphone))).not.toMatch(/google|android/i);
  expect(say("store", iphone).title).toBe("A new app is on the App Store");
});

it("says when it was checked, never a bare zero", () => {
  const at = 10 * 86_400_000;
  expect(checkedWords(null, at)).toBeNull();
  expect(checkedWords(at, at + 20_000)).toBe("Checked just now");
  expect(checkedWords(at + 5_000, at)).toBe("Checked just now");
  expect(checkedWords(at, at + 12 * 60_000)).toBe("Checked 12 min ago");
  expect(checkedWords(at, at + 5 * 3_600_000)).toBe("Checked 5 hr ago");
  expect(checkedWords(at, at + 30 * 3_600_000)).toBe("Checked yesterday");
});

it("reads an app that has the new methods, and one that has none", () => {
  expect(answer()?.can).toEqual({ check: false, restart: false, store: false });
  expect(
    answer({}, { updates: ["checkUpdate", "openStoreUpdate"] })?.can,
  ).toEqual({ check: true, restart: false, store: true });
  expect(parseWebShell("no")).toBeNull();
  expect(parseWebShell({ on: true })?.live).toBeNull();
});

describe("the newest version is claimed only when it is proven", () => {
  const behind = (lastResult: string, more: Partial<Facts> = {}) => ({
    ...phone,
    served: NEW,
    shell: answer({ lastResult }),
    ...more,
  });
  it("needs both releases, and the same one", () => {
    expect(kindOf(phone)).toBe("newest");
    // Pages or a server that don't say which release they are.
    for (const place of [web, phone]) {
      expect(kindOf({ ...place, own: null })).toBe("failed");
      expect(kindOf({ ...place, served: null })).toBe("failed");
    }
    // An old check doesn't stand for today's.
    expect(kindOf({ ...web, served: null, checking: true })).toBe("checking");
  });
  it.each([
    ["current", "downloading"],
    ["", "downloading"],
    ["unreachable", "downloading"],
    ["download_failed", "downloading"],
    ["rolled_back", "held"],
    ["refused_before", "held"],
    ["needs_native", "old"],
    ["older", "failed"],
    ["refused_signature", "failed"],
    ["refused_hash", "failed"],
    ["carried", "downloading"],
  ])("an app whose last look ended as %j says %s", (lastResult, kind) => {
    expect(kindOf(behind(lastResult, { servedAt: 2_000 }))).toBe(kind);
  });
  it("believes an app that brought newer pages than the server's", () => {
    expect(kindOf(behind("carried", { servedAt: 500 }))).toBe("newest");
  });
  it("promises no download to an app that has none", () => {
    for (const live of [undefined, { enabled: false }])
      expect(
        kindOf({
          ...phone,
          served: NEW,
          shell: live
            ? answer(live)
            : parseWebShell({ on: true, sha: OLD, builtAtMs: 1 }),
        }),
      ).toBe("old");
  });
  it("sends only the app from Google Play there, and claims no new one", () => {
    const play = say("old", phone);
    expect(play.action?.does).toBe("store");
    expect(play.line).toContain("Look for an update");
    for (const from of ["direct", null] as const) {
      const said = say("old", { ...phone, from });
      expect(said.action?.does).toBe("check");
      expect(JSON.stringify(said)).not.toContain("Google Play");
    }
  });
  it("blames the internet only when nothing answered", () => {
    expect(say("failed", { ...web, offline: true }).line).toContain("internet");
    expect(say("failed", web).line).not.toContain("internet");
  });
});

describe("the store's newer version", () => {
  it("is said only to an app that store can update", () => {
    expect(storeNews("1.4.0", "android", { store: "play" })).toBe("1.4.0");
    expect(storeNews("1.4.0", "android", { store: "direct" })).toBeNull();
    expect(storeNews("1.4.0", "iphone", null)).toBe("1.4.0");
    expect(storeNews("1.4.0", "website", null)).toBeNull();
    expect(storeNews(null, "android", { store: "play" })).toBeNull();
  });
  it("waits until the phone has said which app it is", () => {
    expect(storeNews("1.4.0", "android", null)).toBeNull();
    expect(storeNews("1.4.0", "android", { store: null })).toBeNull();
  });
});
