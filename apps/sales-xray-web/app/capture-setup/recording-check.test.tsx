// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, Activity, type ReactNode } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const opened = vi.hoisted(() => ({ steps: [] as Array<string | undefined> }));
vi.mock("./capture-setup-gate", () => ({
  openCaptureSetup: (step?: string) => opened.steps.push(step),
}));
// The phone app's own answers; none in a browser.
const phone = vi.hoisted(() => ({
  setup: null as Record<string, unknown> | null,
  capture: null as Record<string, unknown> | null,
}));
vi.mock("../leads/native-phone", async (original) => {
  const real = await original<typeof import("../leads/native-phone")>();
  return {
    ...real,
    inPhoneApp: () => phone.setup !== null,
    setupStatus: async () => phone.setup && real.parseSetup(phone.setup),
    captureForSetup: async () => phone.capture,
  };
});

import { WorkspaceAccessContext } from "../workspace-access";
import { NOT_NOW_KEY } from "../leads/auto-start";
import { missingWords, nudgeWords, RecordingLine } from "./recording-check";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Competitor teardown #13, 1 Nov 2026: "4 calls today have no recording · Fix"
// is one line at the top of Calls and Reports, never a floating card, counted
// from Home's own calls so it never contradicts "Tried 0". Phone personas
// ph1-27: the bell's See why opens that day's calls and their fix.

const LEAD = "00000000-0000-4000-8000-000000000401";
const ITEMS = [
  {
    event_id: "00000000-0000-4000-8000-000000000501",
    lead_id: LEAD,
    lead_name: "Rohan Fictional",
    at: "2026-10-30T09:05:00+00:00",
    seconds: 95,
  },
  {
    event_id: "00000000-0000-4000-8000-000000000502",
    lead_id: "00000000-0000-4000-8000-000000000402",
    lead_name: null,
    at: "2026-10-30T06:40:00+00:00",
    seconds: 42,
  },
];

let root: Root;
let host: HTMLDivElement;
let asked: string[];

beforeEach(() => {
  opened.steps.length = 0;
  phone.setup = null;
  phone.capture = null;
  asked = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  localStorage.clear();
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

/** The signed-in seller around the line. */
const signedIn = (children: ReactNode, personId = "p") => (
  <WorkspaceAccessContext.Provider
    value={{
      status: "ready",
      authenticated: true,
      context: { personId, sessionId: "s", tenantId: "t" },
      workspaces: [],
      retry: () => {},
    }}
  >
    {children}
  </WorkspaceAccessContext.Provider>
);

type Item = (typeof ITEMS)[number] & { refused?: boolean };

/** A lead called and the seller answered: listed apart by the server. */
const CAME_IN = {
  event_id: "00000000-0000-4000-8000-000000000503",
  lead_id: "00000000-0000-4000-8000-000000000403",
  lead_name: "Meera Fictional",
  at: "2026-10-30T08:10:00+00:00",
  seconds: 61,
};

/** What the server counts; `held` keeps its answer on the way until let go. */
function serve(
  calls: number,
  tried: number,
  items: Item[] = ITEMS,
  consent: string | null = null,
  held?: Promise<void>,
  /** More of the answer: a server that also counts the calls answered. */
  more: Record<string, unknown> = {},
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      asked.push(String(input));
      await held;
      if (consent && String(input).includes("/call-ai/auto-analysis"))
        return new Response(
          JSON.stringify({
            schema: "sales-xray-auto-analysis/1",
            state: consent,
            can_start: consent === "on",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      return new Response(
        JSON.stringify({
          schema: "sales-xray-missing-recordings/1",
          calls,
          tried,
          latest_at: calls ? ITEMS[0].at : null,
          items: calls ? items : [],
          ...more,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }),
  );
}

async function settle() {
  for (let i = 0; i < 8; i++) await act(async () => await Promise.resolve());
}

async function mount(
  calls: number,
  tried: number,
  items: Item[] = ITEMS,
  consent: string | null = null,
  more: Record<string, unknown> = {},
) {
  serve(calls, tried, items, consent, undefined, more);
  await act(async () => root.render(signedIn(<RecordingLine />)));
  await settle();
}

/** The page is left and opened again. */
async function reopen() {
  await act(async () => root.unmount());
  root = createRoot(host);
}

const button = (label: string) =>
  [...host.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === label,
  );

it("says how many in plain words, today or on the bell's day", () => {
  expect(missingWords(4, null)).toBe("4 calls today have no recording");
  expect(missingWords(1, null)).toBe("1 call today has no recording");
  expect(missingWords(2, "2026-10-30")).toBe(
    "30 Oct: 2 calls had no recording",
  );
});

it("counts the calls answered with the ones made, and lists them by time", async () => {
  expect(missingWords(3, null, 2)).toBe(
    "5 calls today have no recording, 2 of them incoming",
  );
  expect(missingWords(0, null, 1)).toBe(
    "1 incoming call today has no recording",
  );
  expect(missingWords(0, "2026-10-30", 2)).toBe(
    "30 Oct: 2 incoming calls had no recording",
  );
  await mount(2, 9, ITEMS, null, { incoming: 1, incoming_items: [CAME_IN] });
  const count = button("3 calls today have no recording, 1 of them incoming")!;
  await act(async () => count.click());
  const rows = [...host.querySelectorAll("li")].map((item) => item.textContent);
  expect(rows).toHaveLength(3);
  // Newest first, whoever called: 2:35 pm, 1:40 pm, 12:10 pm.
  expect(rows[0]).toContain("Rohan Fictional");
  expect(rows[1]).toContain("Meera Fictional");
  expect(rows[1]).toContain("Incoming · 1:40 pm · 1:01");
  expect(rows[2]).toContain("A lead");
  expect(rows[0]).not.toContain("Incoming");
});

it("says which recordings were found and not attached, and keeps Fix for a phone that finds none", async () => {
  const [first, second] = ITEMS;
  await mount(2, 9, [{ ...first, refused: true }, second], null, {
    refused: 1,
  });
  await act(async () => button("2 calls today have no recording")!.click());
  const rows = [...host.querySelectorAll("li")].map((item) => item.textContent);
  expect(rows[0]).toContain("Found, not attached: add it on the lead");
  expect(rows[1]).not.toContain("Found");
  expect(button("Fix")).toBeTruthy();
  // Every recording was found: this phone records, so there is nothing to fix on it.
  await reopen();
  serve(
    2,
    9,
    ITEMS.map((item) => ({ ...item, refused: true })),
    null,
    undefined,
    { refused: 2 },
  );
  await act(async () => root.render(signedIn(<RecordingLine />)));
  for (let i = 0; i < 6; i++) await act(async () => await Promise.resolve());
  expect(words()).toBe("2 calls today have no recording");
  expect(button("Fix")).toBeUndefined();
});

it("speaks for someone who only answers calls, beside Home's Tried 0", async () => {
  const more = { incoming: 1, incoming_items: [CAME_IN] };
  await mount(0, 0, [], null, more);
  expect(host.querySelector("section")?.textContent).toBe(
    "1 incoming call today has no recording·Fix",
  );
  // The next opening draws it with the page, before the server answers.
  await reopen();
  serve(0, 0, [], null, never, more);
  await act(async () => root.render(signedIn(<RecordingLine />)));
  expect(words()).toBe("1 incoming call today has no recording·Fix");
});

it("is one line whose count opens the calls and whose Fix opens the failing step", async () => {
  await mount(2, 9);
  expect(asked[0]).toMatch(/\/capture-setup\/missing$/);
  const line = host.querySelector("section");
  expect(line?.textContent).toBe("2 calls today have no recording·Fix");
  // The calls stay folded until the count is tapped.
  expect(host.querySelector("ul")).toBeNull();
  const count = button("2 calls today have no recording")!;
  expect(count.getAttribute("aria-expanded")).toBe("false");
  await act(async () => count.click());
  const rows = [...host.querySelectorAll("li")];
  expect(rows).toHaveLength(2);
  expect(rows[0].querySelector("a")?.getAttribute("href")).toBe(
    `/leads?lead=${LEAD}`,
  );
  expect(rows[0].textContent).toContain("Rohan Fictional");
  expect(rows[0].textContent).toContain("1:35");
  // A lead with no name yet, never a number.
  expect(rows[1].textContent).toContain("A lead");
  expect(rows[1].textContent).not.toMatch(/\d{10}/);
  // On the web, Fix opens the setup at "open the app on your phone".
  await act(async () => button("Fix")!.click());
  for (let i = 0; i < 4; i++) await act(async () => await Promise.resolve());
  expect(opened.steps).toEqual(["phone"]);
});

it("Fix asks for call history where only that is missing, else opens the step that fails", async () => {
  const setup = {
    checks: {
      calls: true,
      notifications: true,
      recordings: true,
      recorder: true,
      battery: true,
      callLog: false,
    },
    device: "install-fictional-1",
    folderPickSupported: true,
    folderPicked: true,
    recorderProfile: {
      kind: "folder",
      maker: "xiaomi",
      dialerLabel: "Phone",
      recording: "on",
      folders: [],
      newestMs: Date.UTC(2026, 9, 30, 4, 25),
    },
  };
  const asks: unknown[] = [];
  const listen = (event: Event) =>
    asks.push((event as CustomEvent<unknown>).detail);
  window.addEventListener("sx-permissions-open", listen);
  const fix = async () => {
    opened.steps.length = 0;
    asks.length = 0;
    await act(async () => button("Fix")!.click());
    await settle();
  };
  phone.setup = setup;
  phone.capture = { supported: true, on: true, callLogMatch: false };
  await mount(2, 9);
  await fix();
  expect(asks).toEqual([{ step: "call_log" }]);
  expect(opened.steps).toEqual([]);
  // The folder is missing too: the recordings first.
  phone.setup = { ...setup, folderPicked: false };
  await fix();
  expect([asks, opened.steps]).toEqual([[], ["recordings"]]);
  // Allowed, or a build that has none: the setup's own steps.
  phone.setup = setup;
  for (const history of [{ callLogMatch: true }, { callLogSupported: false }]) {
    phone.capture = { supported: true, on: false, ...history };
    await fix();
    expect([asks, opened.steps]).toEqual([[], ["uploads"]]);
  }
  // "I don't make calls on this phone": it is never asked for.
  localStorage.setItem(
    "sales-xray:setup-walk-no-calls:install-fictional-1",
    "1",
  );
  phone.capture = { supported: true, on: true, callLogMatch: false };
  await fix();
  expect([asks, opened.steps]).toEqual([[], ["recordings"]]);
  window.removeEventListener("sx-permissions-open", listen);
});

// QA robot reports 845, 846 and 857 (1 Nov 2026): rows and Call buttons sat
// under the old corner card. The line is part of the page, at its top, as
// NoticeDock's notices are: nothing in it is pinned or lifted over the rows.
it("sits in the page's flow, never pinned over the rows", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const css = readFileSync(join(here, "capture-setup.module.css"), "utf8");
  const rules = css.match(/[^{}]*\.missingLine[^{}]*\{[^}]*\}/g) ?? [];
  expect(rules.length).toBeGreaterThan(5);
  for (const rule of rules)
    expect(rule).not.toMatch(
      /position:\s*(fixed|sticky|absolute)|z-index|inset|translate/,
    );
});

it("shows nothing when Home tried nothing today, or every call has its recording", async () => {
  await mount(3, 0);
  expect(host.innerHTML).toBe("");
  await act(async () => root.unmount());
  root = createRoot(host);
  await mount(0, 12);
  expect(host.innerHTML).toBe("");
});

it("opens at the bell's day, named as the bell names it, with its calls listed", async () => {
  window.history.replaceState(
    null,
    "",
    "/analysis/calls?no-recording=2026-10-30",
  );
  await mount(2, 6);
  expect(asked[0]).toMatch(/\/capture-setup\/missing\/2026-10-30$/);
  expect(button("30 Oct: 2 calls had no recording")).toBeDefined();
  expect(host.querySelectorAll("li")).toHaveLength(2);
});

it("says the bell's day is fine once its recordings arrived", async () => {
  window.history.replaceState(
    null,
    "",
    "/analysis/calls?no-recording=2026-10-30",
  );
  await mount(0, 6);
  expect(host.textContent).toBe("30 Oct: every call has its recording now");
  expect(button("Fix")).toBeUndefined();
});

// Owner, 3 Nov 2026: "Analyse my calls automatically" stays optional, easy to
// say yes to, with what is missed in numbers, once a day, a week after Not now.
it("once a day says what still choosing costs, in the line's place", async () => {
  expect(nudgeWords(3)).toBe("3 calls today could have had a coaching report");
  expect(nudgeWords(1)).toBe("1 call today could have had a coaching report");
  await mount(3, 9, ITEMS, "ask");
  const line = host.querySelector("section");
  expect(line?.textContent).toBe(
    "3 calls today could have had a coaching report·Turn on·Not now",
  );
  // On the web, Turn on is Settings' one-tap switch.
  expect(host.querySelector("a")?.getAttribute("href")).toBe(
    "/settings/privacy",
  );
  // The same day, the next visit has the usual line.
  await act(async () => root.unmount());
  root = createRoot(host);
  await mount(3, 9, ITEMS, "ask");
  expect(host.querySelector("section")?.textContent).toBe(
    "3 calls today have no recording·Fix",
  );
});

it("keeps away a week after Not now, and never asks someone who turned it off", async () => {
  await mount(2, 5, ITEMS, "ask");
  await act(async () => button("Not now")!.click());
  expect(Number(localStorage.getItem(NOT_NOW_KEY))).toBeGreaterThan(Date.now());
  expect(host.querySelector("section")?.textContent).toBe(
    "2 calls today have no recording·Fix",
  );
  localStorage.clear();
  await act(async () => root.unmount());
  root = createRoot(host);
  await mount(2, 5, ITEMS, "off");
  expect(host.querySelector("section")?.textContent).toBe(
    "2 calls today have no recording·Fix",
  );
});

// 22 Dec 2026: the line never pushes a list that is already being read.
const never = new Promise<void>(() => {});
const words = () => host.querySelector("section")?.textContent ?? null;

it("is on the page from its first frame, from the day's count alone", async () => {
  await mount(2, 9);
  // Kept on the phone: how many, never who or which call.
  const kept = JSON.stringify({ ...localStorage });
  expect(kept).toContain('\\"calls\\":2');
  for (const secret of ["Rohan", LEAD, ITEMS[0].event_id, ITEMS[0].at])
    expect(kept).not.toContain(secret);
  await reopen();
  // The server has not answered yet.
  serve(2, 9, ITEMS, null, never);
  await act(async () => root.render(signedIn(<RecordingLine />)));
  expect(words()).toBe("2 calls today have no recording·Fix");
});

it("joins the page the server drew without a difference between the two", async () => {
  serve(2, 4);
  await act(async () => root.render(signedIn(<RecordingLine />)));
  await act(async () => {});
  expect(host.textContent).toContain("2 calls today have no recording");
  // The server draws its page without knowing what this phone kept.
  const kept = localStorage.getItem("sx.recordingLine.today")!;
  localStorage.clear();
  const page = document.createElement("div");
  page.innerHTML = renderToString(signedIn(<RecordingLine />));
  expect(page.textContent).toBe("");
  localStorage.setItem("sx.recordingLine.today", kept);
  document.body.append(page);
  const different = vi.fn();
  let taken: Root | undefined;
  await act(async () => {
    taken = hydrateRoot(page, signedIn(<RecordingLine />), {
      onRecoverableError: different,
    });
  });
  expect(different).not.toHaveBeenCalled();
  expect(page.textContent).toContain("2 calls today have no recording");
  await act(async () => taken?.unmount());
  page.remove();
});

it("keeps a count for its own person and its own day", async () => {
  await mount(2, 9);
  await reopen();
  serve(2, 9, ITEMS, null, never);
  await act(async () => root.render(signedIn(<RecordingLine />, "another")));
  expect(host.innerHTML).toBe("");
  await reopen();
  vi.useFakeTimers({ now: Date.now() + 24 * 60 * 60 * 1000 });
  try {
    await act(async () => root.render(signedIn(<RecordingLine />)));
    expect(host.innerHTML).toBe("");
  } finally {
    vi.useRealTimers();
  }
});

it("lets an answer that comes late wait for the next opening", async () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  let letGo = () => {};
  serve(3, 9, ITEMS, null, new Promise((done) => (letGo = done)));
  await act(async () => root.render(signedIn(<RecordingLine />)));
  clock.mockReturnValue(4_000);
  letGo();
  await settle();
  expect(host.innerHTML).toBe("");
  clock.mockRestore();
  await reopen();
  serve(3, 9, ITEMS, null, never);
  await act(async () => root.render(signedIn(<RecordingLine />)));
  expect(words()).toBe("3 calls today have no recording·Fix");
});

it("comes with a kept tab the moment it is shown again", async () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  let letGo = () => {};
  serve(3, 9, ITEMS, null, new Promise((done) => (letGo = done)));
  const tab = (mode: "visible" | "hidden") =>
    signedIn(
      <Activity mode={mode}>
        <RecordingLine />
      </Activity>,
    );
  await act(async () => root.render(tab("visible")));
  clock.mockReturnValue(4_000);
  letGo();
  await settle();
  expect(host.innerHTML).toBe("");
  // Left for another tab, then back, before the server says anything new.
  serve(3, 9, ITEMS, null, never);
  await act(async () => root.render(tab("hidden")));
  await act(async () => root.render(tab("visible")));
  expect(words()).toBe("3 calls today have no recording·Fix");
  clock.mockRestore();
});

it("changes its words in its own place when the last recording arrives", async () => {
  // Midday in India: the minutes that pass here stay in one day.
  vi.useFakeTimers({ now: new Date("2026-12-16T06:30:00Z") });
  try {
    await mount(1, 9);
    expect(words()).toBe("1 call today has no recording·Fix");
    const later = async (calls: number, tried: number) => {
      serve(calls, tried);
      await act(async () => void (await vi.advanceTimersByTimeAsync(120_000)));
      await settle();
    };
    await later(0, 9);
    expect(words()).toBe("Every call today has its recording now");
    // It says so for as long as the page is read, and counts the next one.
    await later(0, 10);
    expect(words()).toBe("Every call today has its recording now");
    await later(1, 11);
    expect(words()).toBe("1 call today has no recording·Fix");
  } finally {
    vi.useRealTimers();
  }
  // As tall as with its button, so nothing under it moves.
  const css = readFileSync(
    join(process.cwd(), "app/capture-setup/capture-setup.module.css"),
    "utf8",
  );
  expect(css).toMatch(/\.missingLine p \{\s*min-height: 44px;/);
});

it("keeps the day's ask on the page until it is answered", async () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  let letGo = () => {};
  serve(3, 9, ITEMS, "ask", new Promise((done) => (letGo = done)));
  await act(async () => root.render(signedIn(<RecordingLine />)));
  clock.mockReturnValue(4_000);
  letGo();
  await settle();
  expect(host.innerHTML).toBe("");
  clock.mockRestore();
  await reopen();
  // Opened with the ask, and still asking once the server has answered.
  await mount(3, 9, ITEMS, "ask");
  expect(words()).toBe(
    "3 calls today could have had a coaching report·Turn on·Not now",
  );
});
