// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  readCaptureTeam,
  type CaptureTeamRow,
} from "../capture-setup/capture-setup-client";
import { WorkspaceAccessContext } from "../workspace-access";
import {
  CaptureSetupPanel,
  captureLine,
  recordingLine,
} from "./capture-setup-panel";
import type { RecordingHealthState } from "../leads/native-phone";
import { faultMessage, phoneFault } from "./phone-fault";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Owner, 30 Oct 2026: "the organisation owner sees who hasn't set it up in Team".

const row = (
  name: string,
  state: CaptureTeamRow["state"],
  extra: Partial<CaptureTeamRow> = {},
): CaptureTeamRow => ({
  person_id: `id-${name}`,
  name,
  role: "member",
  state,
  at: "2026-10-29T06:00:00+00:00",
  phone: null,
  ...extra,
});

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

async function mount(
  people: CaptureTeamRow[] | null,
  status = 200,
  missingToday = 0,
  me: string | null = null,
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            schema: "sales-xray-capture-setup-team/1",
            people,
            missing_today: missingToday,
          }),
          { status, headers: { "content-type": "application/json" } },
        ),
    ),
  );
  await act(async () =>
    root.render(
      me ? (
        <WorkspaceAccessContext.Provider
          value={{
            status: "ready",
            authenticated: true,
            context: { personId: me, sessionId: "s", tenantId: "t" },
            retry: () => {},
          }}
        >
          <CaptureSetupPanel />
        </WorkspaceAccessContext.Provider>
      ) : (
        <CaptureSetupPanel />
      ),
    ),
  );
  for (let i = 0; i < 6; i++) await act(async () => await Promise.resolve());
}

it("counts who still needs it and names why, never a phone number", async () => {
  await mount([
    row("Asha Fictional", "not_started", { at: null }),
    row("Ravi Fictional", "declined"),
    row("Karan Fictional", "set_up", { phone: "Redmi 13" }),
  ]);
  expect(host.textContent).toContain("1 of 3 phones ready");
  expect(host.textContent).toContain("2 phones need your action");
  expect(host.textContent).toContain("Needs action (2)");
  expect(host.textContent).toContain("Working (1)");
  const items = [...host.querySelectorAll("li")].map(
    (item) => item.textContent,
  );
  expect(items[0]).toContain("Not set up");
  expect(items[1]).toContain("on 29 Oct");
  expect(items[2]).toContain("Redmi 13 · since 29 Oct");
  expect(host.textContent).not.toMatch(/\+\d{6,}/);
  // Done reads Ready: "Set up" is only ever an action (ph1-38).
  const badges = [...host.querySelectorAll("li span[data-state]")].map(
    (badge) => badge.textContent,
  );
  expect(badges).toEqual(["Not set up", "Said not now", "Ready"]);
});

it("says when everyone is set up, and shows nothing it can't read", async () => {
  await mount([row("Karan Fictional", "set_up", { phone: "Redmi 13" })]);
  expect(host.textContent).toContain("Everyone is set up");
  await act(async () => root.unmount());
  root = createRoot(host);
  await mount(null, 403);
  expect(host.textContent).toBe("");
});

const answers = (people: CaptureTeamRow[] | null, status = 200) =>
  vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          schema: "sales-xray-capture-setup-team/1",
          people,
          missing_today: 0,
        }),
        { status, headers: { "content-type": "application/json" } },
      ),
  );
const settled = async () => {
  for (let i = 0; i < 6; i++) await act(async () => await Promise.resolve());
};

it("says when the phones didn't load, and Try again reads them", async () => {
  await mount(null, 502);
  expect(host.textContent).toContain("The phones didn't load");
  vi.stubGlobal("fetch", answers([row("Asha Fictional", "not_started")]));
  const again = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Try again",
  );
  await act(async () => again?.click());
  await settled();
  expect(host.textContent).not.toContain("didn't load");
  expect(host.textContent).toContain("Asha Fictional");
});

it("keeps the phones on screen when a later read doesn't come back", async () => {
  vi.useFakeTimers();
  try {
    await mount([row("Asha Fictional", "not_started")]);
    expect(host.textContent).toContain("Asha Fictional");
    const later = answers(null, 502);
    vi.stubGlobal("fetch", later);
    await act(async () => vi.advanceTimersByTime(60_000));
    await settled();
    expect(later).toHaveBeenCalled();
    expect(host.textContent).toContain("Asha Fictional");
  } finally {
    vi.useRealTimers();
  }
});

it("shows no phones to someone who may no longer see them", async () => {
  vi.useFakeTimers();
  try {
    await mount([row("Asha Fictional", "not_started")]);
    expect(host.textContent).toContain("Asha Fictional");
    vi.stubGlobal("fetch", answers(null, 403));
    await act(async () => vi.advanceTimersByTime(60_000));
    await settled();
    expect(host.textContent).toBe("");
  } finally {
    vi.useRealTimers();
  }
});

it("opens with the phones the Settings list just read, for the same person only", async () => {
  vi.stubGlobal("fetch", answers([row("Asha Fictional", "not_started")]));
  await readCaptureTeam(undefined, "t:just-read");
  // The new read is still on its way.
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>(() => undefined)),
  );
  const open = async (personId: string) => {
    await act(async () =>
      root.render(
        <WorkspaceAccessContext.Provider
          value={{
            status: "ready",
            authenticated: true,
            context: { personId, sessionId: "s", tenantId: "t" },
            retry: () => {},
          }}
        >
          <CaptureSetupPanel />
        </WorkspaceAccessContext.Provider>,
      ),
    );
  };
  await open("just-read");
  expect(host.textContent).toContain("Asha Fictional");
  await open("someone-else");
  expect(host.textContent).not.toContain("Asha Fictional");
  expect(host.textContent).toContain("Checking phones…");
});

// The badge says the state; the line adds only the day (owner, bug 183).
it("words every state plainly, without repeating its badge", () => {
  expect(captureLine(row("A", "phone_pending"))).toBe("");
  expect(captureLine(row("A", "not_started"))).toBe("");
  expect(captureLine(row("A", "turned_off"))).toBe("on 29 Oct");
  expect(captureLine(row("A", "consent_changed"))).toBe(
    "New terms to agree to",
  );
});

it("counts today's calls without a recording, in all and per seller", async () => {
  await mount(
    [
      row("Ravi Fictional", "set_up", { phone: "Redmi 13", missing_today: 2 }),
      row("Karan Fictional", "set_up", { phone: "Galaxy A15" }),
    ],
    200,
    2,
  );
  expect(host.textContent).toContain(
    "Everyone is set up · 2 calls without a recording today",
  );
  const items = [...host.querySelectorAll("li")].map(
    (item) => item.textContent,
  );
  expect(items[0]).toContain("2 calls without a recording today · Redmi 13");
  expect(items[1]).not.toContain("without a recording");
});

it("counts the answered calls with them and says how many came in, each and in all", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            schema: "sales-xray-capture-setup-team/1",
            people: [
              row("Ravi Fictional", "set_up", {
                missing_today: 1,
                incoming_today: 2,
              }),
              row("Neha Fictional", "set_up", {
                missing_today: 0,
                incoming_today: 1,
              }),
            ],
            missing_today: 1,
            incoming_today: 3,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    ),
  );
  await act(async () => root.render(<CaptureSetupPanel />));
  for (let i = 0; i < 6; i++) await act(async () => await Promise.resolve());
  expect(host.textContent).toContain(
    "Everyone is set up · 4 calls without a recording today, 3 of them incoming",
  );
  const items = [...host.querySelectorAll("li")].map(
    (item) => item.textContent,
  );
  expect(items[0]).toContain(
    "3 calls without a recording today, 2 of them incoming",
  );
  expect(items[1]).toContain("1 incoming call without a recording today");
});

it("says how many recordings a seller's phone found that weren't attached", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            schema: "sales-xray-capture-setup-team/1",
            people: [
              row("Ravi Fictional", "set_up", {
                missing_today: 3,
                refused_today: 2,
              }),
              row("Neha Fictional", "set_up", {
                missing_today: 1,
                refused_today: 1,
              }),
              row("Asha Fictional", "set_up", { missing_today: 1 }),
            ],
            missing_today: 5,
            refused_today: 3,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    ),
  );
  await act(async () => root.render(<CaptureSetupPanel />));
  for (let i = 0; i < 6; i++) await act(async () => await Promise.resolve());
  const items = [...host.querySelectorAll("li")].map(
    (item) => item.textContent,
  );
  expect(items[0]).toContain(
    "3 calls without a recording today · 2 recordings found, not attached",
  );
  expect(items[1]).toContain(
    "1 call without a recording today · 1 recording found, not attached",
  );
  expect(items[2]).not.toContain("not attached");
});

it("never says everyone is set up while a phone has call logging off", async () => {
  // Phone personas ph1-23, 1 Nov 2026: Connections said a phone had call logging
  // off while Team said everyone was set up. One rule now, from the server.
  await mount([
    row("Karan Fictional", "set_up", {
      phone: "Redmi 13 5G",
      call_log_off: "Redmi 13 5G",
    }),
  ]);
  expect(host.textContent).toContain("Call logging off on 1 phone");
  expect(host.textContent).not.toContain("Everyone is set up");
  // One clear next step on the row; the steps open in a sheet (owner, 12 Dec 2026).
  const step = [...host.querySelectorAll<HTMLButtonElement>("li button")].find(
    (button) => button.textContent === "Turn on call logging",
  );
  expect(step).toBeDefined();
  await act(async () => step?.click());
  expect(document.body.textContent).toContain(
    "On Redmi 13 5G, open Sales XRay.",
  );
  expect(document.body.textContent).toContain(
    "Settings, Selling, then turn on Log work calls.",
  );
});
it("shows each phone's recording as a dot and a line with its fix", async () => {
  // Competitor teardown, item 7, 1 Nov 2026: the owner sees whether each phone records.
  const now = Date.parse("2026-11-01T09:00:00+05:30");
  const at = (minutes: number) =>
    new Date(now - minutes * 60_000).toISOString();
  expect(recordingLine({ state: "ok", last_at: at(12), fix: null }, now)).toBe(
    "Recording OK · last file 12 min ago",
  );
  expect(
    recordingLine(
      { state: "late", last_at: "2026-10-27T11:00:00+05:30", fix: "recorder" },
      now,
    ),
  ).toBe("No recordings since Tue · Turn on call recording");
  expect(
    recordingLine({ state: "off", last_at: null, fix: "folder" }, now),
  ).toBe("No recordings folder · Allow folder");
  expect(
    recordingLine({ state: "late", last_at: null, fix: "test" }, now),
  ).toBe("No call recording found yet · Place a test call");
  await mount([
    row("Karan Fictional", "set_up", {
      phone: "Redmi 13 5G",
      recording: { state: "off", last_at: null, fix: "folder" },
    }),
  ]);
  const line = host.querySelector('small[data-state="off"]');
  expect(line?.textContent).toBe("No recordings folder · Allow folder");
});

// Phone personas ph1-46 (v1.25): "Everyone is set up" and Ready beside a red
// "Call recording off", "Turn on call recording" as dead text, and one of the
// seller's two phones missing.
const off = row("Karan Fictional", "recording_off", {
  phone: "Redmi 13",
  phones: ["Redmi 13", "Nord CE 2 5G"],
  recording: {
    state: "off",
    last_at: null,
    fix: "recorder",
    phone: "Nord CE 2 5G",
  },
});

it("never says Ready or everyone is set up beside recording off, and lists every phone", async () => {
  await mount([off]);
  expect(host.textContent).toContain("1 phone needs your action");
  expect(host.textContent).not.toContain("Everyone is set up");
  expect(host.querySelector("li span[data-state]")?.textContent).toBe(
    "Recording off",
  );
  expect(host.querySelector("li")?.textContent).toContain(
    "Redmi 13 · Nord CE 2 5G · since 29 Oct",
  );
  expect(host.querySelector('small[data-state="off"]')?.textContent).toBe(
    "Nord CE 2 5G: Call recording off · Turn on call recording",
  );
});

it("makes the fix a button: on another seller's row, what they do on their phone", async () => {
  await mount([off], 200, 0, "id-someone-else");
  const fix = host.querySelector<HTMLButtonElement>(
    'small[data-state="off"] button',
  );
  expect(fix?.textContent).toBe("Turn on call recording");
  await act(async () => fix?.click());
  expect(document.body.textContent).toContain(
    "On Nord CE 2 5G, open Sales XRay.",
  );
  expect(document.body.textContent).toContain(
    "Settings, Selling, Phone setup, then Set up.",
  );
});

it("gives each of a seller's phones its own recording line and fix (ph1-55)", async () => {
  // Phone personas ph1-55 (v1.25): one report per seller hid their second phone.
  await mount(
    [
      row("Karan Fictional", "recording_off", {
        phone: "Redmi 13 5G",
        phones: ["Redmi 13 5G"],
        recording: {
          state: "off",
          last_at: null,
          fix: "recorder",
          phone: "Samsung SM-A155F",
        },
        devices: [
          {
            device: "install-b",
            name: "Samsung SM-A155F",
            recording: { state: "off", last_at: null, fix: "recorder" },
            call_log_off: false,
          },
          {
            device: "install-a",
            name: "Redmi 13 5G",
            recording: { state: "ok", last_at: null, fix: null },
            call_log_off: false,
          },
        ],
      }),
    ],
    200,
    0,
    "id-Karan Fictional",
  );
  const lines = [...host.querySelectorAll("small[data-state]")].map(
    (line) => line.textContent,
  );
  expect(lines).toEqual([
    "Samsung SM-A155F: Call recording off · Turn on call recording",
    "Redmi 13 5G: Recording OK",
  ]);
  // Not this phone (the browser): its fix is said for that phone, in a sheet.
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('small[data-state="off"] button')
      ?.click(),
  );
  expect(document.body.textContent).toContain(
    "On Samsung SM-A155F, open Sales XRay.",
  );
});

it("makes the fix a button: on your own row, the recording check on this phone", async () => {
  await mount([off], 200, 0, "id-Karan Fictional");
  const asked: unknown[] = [];
  const listen = (event: Event) =>
    asked.push((event as CustomEvent<unknown>).detail);
  window.addEventListener("sx-capture-setup-open", listen);
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('small[data-state="off"] button')
      ?.click(),
  );
  window.removeEventListener("sx-capture-setup-open", listen);
  expect(asked).toEqual(["recordings"]);
});

it("opens the one setup panel from my own Set up my phone, in the phone app", async () => {
  // Owner, 12 Dec 2026: the same panel from Settings and the Phones page.
  vi.stubGlobal("SXPhone", {
    addEventListener: () => undefined,
    postMessage: () => undefined,
  });
  await mount(
    [row("Karan Fictional", "not_started", { at: null })],
    200,
    0,
    "id-Karan Fictional",
  );
  const walk: unknown[] = [];
  const old: unknown[] = [];
  const toWalk = (event: Event) => walk.push((event as CustomEvent).detail);
  const toOld = (event: Event) => old.push((event as CustomEvent).detail);
  window.addEventListener("sx-permissions-open", toWalk);
  window.addEventListener("sx-capture-setup-open", toOld);
  const mine = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent === "Set up my phone",
  );
  await act(async () => mine?.click());
  window.removeEventListener("sx-permissions-open", toWalk);
  window.removeEventListener("sx-capture-setup-open", toOld);
  vi.unstubAllGlobals();
  expect(walk).toEqual([{ step: undefined }]);
  expect(old).toEqual([]);
});

it("helps whoever isn't set up from the hero, with the steps for their phone", async () => {
  await mount(
    [
      row("Asha Fictional", "not_started", { at: null }),
      row("Karan Fictional", "set_up", { phone: "Redmi 13" }),
    ],
    200,
    0,
    "id-someone-else",
  );
  const help = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Help Asha set up",
  );
  expect(help).toBeDefined();
  await act(async () => help?.click());
  expect(document.body.textContent).toContain(
    "On Asha's phone, open Sales XRay.",
  );
});

const broken = (
  cause: string,
  state = "permission_lost",
  stale = false,
): Partial<CaptureTeamRow> => ({
  devices: [
    {
      device: "install",
      name: "Redmi 13",
      call_log_off: false,
      recording: null,
      capture_health: {
        state: state as RecordingHealthState,
        cause,
        consecutive_misses: 3,
        reported_at: "2026-12-04T03:00:00Z",
        stale,
      },
    },
  ],
});

it("names that phone's fault in the help sheet, not the whole setup", async () => {
  await mount([row("Karan Fictional", "set_up", broken("folder_access_lost"))]);
  const help = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Fix phone",
  );
  await act(async () => help?.click());
  const said = document.body.textContent ?? "";
  expect(said).toContain("Fix Karan's phone");
  expect(said).toContain("Its recordings folder is no longer allowed.");
  expect(said).toContain("On Karan's Redmi 13, open Sales XRay.");
  expect(said).toContain("Choose the recordings folder again and allow it.");
  expect(said).not.toContain("Allow call recording and place");
});

it("has steps and a message for every fault a phone reports, and none for a new phone", () => {
  for (const [state, causes] of Object.entries({
    off: ["uploads_off"],
    no_recorder: ["no_recorder"],
    permission_lost: ["folder_access_lost", "call_permission_lost"],
    switch_dialer: ["private_dialer", "dialer_changed"],
    third_party_dialer: ["third_party_dialer"],
    needs_folder: ["needs_folder"],
    not_recording: ["recorder_off", "wrong_folder", "no_recordings"],
  }))
    for (const cause of causes) {
      const fault = phoneFault(row("Karan F", "set_up", broken(cause, state)));
      expect(fault?.steps.length, cause).toBeGreaterThan(0);
      const message = faultMessage(fault!);
      expect(message).toContain("from your Redmi 13");
      expect(message).toContain("1. Open Sales XRay.");
      // The iPhone app shows these words too.
      expect(message).not.toMatch(/android|google/i);
    }
  const old = broken("recording_found", "ready", true);
  expect(phoneFault(row("Karan F", "set_up", old))?.what).toContain(
    "hasn't reported",
  );
  const silent = row("Karan F", "set_up", { call_log_off: "Redmi 13" });
  expect(phoneFault(silent)?.steps[0]).toContain("Log work calls");
  const fresh = row("Karan F", "not_started", broken("needs_folder"));
  expect(phoneFault(fresh)).toBeNull();
  expect(phoneFault(row("Karan F", "set_up"))).toBeNull();
});

it("shows the phone confirmation rate separately from manual picks and unresolved calls", async () => {
  await mount([
    row("Fictional rep", "set_up", {
      call_confirmation: {
        calls: 10,
        automatic: 7,
        manual: 2,
        not_confirmed: 1,
        rate: 70,
      },
    }),
  ]);
  expect(host.textContent).toContain("70% confirmed by phone");
  expect(host.textContent).toContain("2 picked manually");
  expect(host.textContent).toContain("1 not confirmed");
});

it("shows the phone's revoked folder grant and found coverage instead of an old Recording OK", async () => {
  await mount([
    row("Karan Fictional", "set_up", {
      devices: [
        {
          device: "install",
          name: "Redmi 13",
          call_log_off: false,
          recording: {
            state: "ok",
            last_at: "2026-12-04T03:00:00Z",
            fix: null,
          },
          capture_health: {
            state: "permission_lost",
            cause: "folder_access_lost",
            consecutive_misses: 3,
            reported_at: "2026-12-04T03:00:00Z",
            stale: false,
          },
        },
      ],
      capture_coverage: {
        periods: [7, 30, 90].map((days) => ({
          days,
          answered: 2,
          found: 1,
          rate: 50,
        })),
        truncated: false,
        notes: {
          unmatched_calls: 1,
          dials_without_outcome: 1,
          no_sync_24h: true,
        },
      },
    }),
  ]);
  expect(host.textContent).toContain("Folder access lost");
  expect(host.textContent).toContain("7 days: 50% (1/2)");
  expect(host.textContent).not.toContain("Recording OK");
  expect(host.textContent).not.toContain("Everyone is set up");
});
it("refreshes admin phone state without reloading the page", async () => {
  vi.useFakeTimers();
  try {
    await mount([row("Karan Fictional", "set_up")]);
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("says how many phones run an older app, and whose", async () => {
  const phone = (name: string, update_app?: boolean) => ({
    device: `install-${name}`,
    name,
    recording: { state: "ok" as const, last_at: null, fix: null },
    call_log_off: false,
    update_app,
  });
  await mount([
    row("Asha Fictional", "set_up", {
      devices: [phone("Redmi 13", true), phone("Samsung SM-A155F")],
    }),
    row("Karan Fictional", "set_up", { devices: [phone("Nord 4", true)] }),
    row("Ravi Fictional", "set_up", { devices: [phone("Pixel 9", false)] }),
  ]);
  expect(host.textContent).toContain("2 phones need an update");
  expect(host.textContent).toContain("App update needed on Redmi 13");
  expect(host.textContent?.match(/App update needed/g)).toHaveLength(2);
});

it("says nothing about updates when an older server doesn't", async () => {
  await mount([row("Karan Fictional", "set_up", { phone: "Redmi 13" })]);
  expect(host.textContent).not.toContain("update");
});
