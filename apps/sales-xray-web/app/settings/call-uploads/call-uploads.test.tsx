import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  AutoCaptureItem,
  AutoCaptureStatus,
  SetupStatus,
} from "../../leads/native-phone";

// SX-AUTOUPLOAD (owner, 25 Nov 2026: "auto upload is not working for any of the people who are using it").
const phone = vi.hoisted(() => ({
  inApp: true,
  status: null as AutoCaptureStatus | null,
  /** Set: the phone answers only when this is done. */
  slow: null as Promise<void> | null,
  setup: null as SetupStatus | null,
  items: [] as AutoCaptureItem[],
  retryOne: vi.fn(async () => null),
  setupCalls: [] as Array<[boolean, boolean]>,
  setupFails: "" as string,
  openStep: vi.fn(),
  openSetup: vi.fn(),
  opened: vi.fn(async () => true),
}));
vi.mock("../../capture-setup/permissions-gate", () => ({
  openSetupStep: phone.openStep,
}));
vi.mock("../../capture-setup/capture-setup-gate", () => ({
  openCaptureSetup: phone.openSetup,
}));
vi.mock("../../leads/native-phone", () => ({
  inPhoneApp: () => phone.inApp,
  autoCaptureStatus: async () => {
    if (phone.slow) await phone.slow;
    return phone.status;
  },
  setupStatus: async () => phone.setup,
  autoCaptureStates: async () => phone.items,
  autoCaptureRetry: async () => phone.status,
  autoCaptureRetryOne: phone.retryOne,
  autoCaptureSetup: async (on: boolean, wifi: boolean) => {
    phone.setupCalls.push([on, wifi]);
    if (phone.setupFails) throw new Error(phone.setupFails);
    return { ...(phone.status as AutoCaptureStatus), on, wifiOnly: wifi };
  },
  onPhoneSignal: () => () => undefined,
  pickRecordingsFolder: async () => null,
  recorderOpen: async () => true,
  setupOpen: phone.opened,
}));
vi.mock("../auto-analysis-sheet", () => ({
  AutoAnalysisSheet: ({ open }: { open: boolean }) =>
    open ? <div data-testid="agree-sheet">sheet</div> : null,
}));

import { CallUploads } from "./call-uploads";
import {
  agoText,
  callLine,
  canRetry,
  counts,
  folderLine,
  headline,
  holdWords,
  unrecordedLine,
  rowTap,
} from "./call-uploads-rules";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.parse("2026-11-25T09:30:00Z"); // 15:00 IST
const status = (extra: Partial<AutoCaptureStatus> = {}): AutoCaptureStatus => ({
  supported: true,
  on: true,
  wifiOnly: false,
  health: "ok",
  pending: 0,
  ...extra,
});
const setup = (kind: "folder" | "private", recording = "on"): SetupStatus =>
  ({
    recorder: {
      kind,
      maker: kind === "private" ? "google" : "xiaomi",
      dialerLabel: kind === "private" ? "Phone by Google" : "Phone",
      recording,
      folders: [
        {
          path: "MIUI/sound_recorder/call_rec",
          state: "found",
          recordings: 12,
        },
      ],
      switchTo: null,
    },
    blocked: {
      calls: false,
      notifications: false,
      recordings: false,
      microphone: false,
    },
    folderPicked: true,
  }) as unknown as SetupStatus;

describe("call uploads rules", () => {
  it("says the truth on iPhone, in a browser and with Google's Phone app", () => {
    expect(headline("iphone", null, null, NOW).title).toBe(
      "iPhone can't send calls by itself",
    );
    expect(headline("iphone", null, null, NOW).action).toBe("upload");
    expect(headline("web", null, null, NOW).action).toBe("open_app");
    const google = headline("android", status(), setup("private"), NOW);
    expect(google.tone).toBe("blocked");
    expect(google.line).toContain("Phone by Google");
    expect(google.action).toBe("share_help");
  });

  it("names recording off, uploads off, new terms and blocked notices, each with its one tap", () => {
    expect(
      headline("android", status(), setup("folder", "off"), NOW).action,
    ).toBe("recorder");
    expect(
      headline(
        "android",
        status({ on: false, health: "off" }),
        setup("folder"),
        NOW,
      ).action,
    ).toBe("turn_on");
    // Older builds stop uploads on new terms ("consent"); newer ones hold calls ("terms").
    expect(
      headline(
        "android",
        status({ on: false, health: "consent" }),
        setup("folder"),
        NOW,
      ).action,
    ).toBe("agree");
    const held = headline(
      "android",
      status({ health: "terms", healthCalls: 2 }),
      setup("folder"),
      NOW,
    );
    expect(held.action).toBe("agree");
    expect(held.line).toContain("2 lead calls wait");
    expect(
      headline(
        "android",
        status({ on: false, health: "notices" }),
        setup("folder"),
        NOW,
      ).action,
    ).toBe("notices");
  });

  it("all well: the last upload and its lead", () => {
    const ok = headline(
      "android",
      status({
        lastUploadAt: NOW - 4 * 60_000,
        lastUploadLead: "Rohan Deshmukh",
      }),
      setup("folder"),
      NOW,
    );
    expect(ok.tone).toBe("ok");
    expect(ok.title).toBe("Uploading by itself");
    expect(ok.line).toBe("Last call uploaded 4 min ago · Rohan Deshmukh");
    expect(agoText(NOW - 30_000, NOW)).toBe("just now");
    expect(agoText(NOW - 3 * 3_600_000, NOW)).toBe("3 h ago");
    expect(agoText(NOW - 26 * 3_600_000, NOW)).toBe("yesterday");
  });

  it("says it uploads by itself only with the switch, notices, call history and recordings all there", () => {
    const ready = { notices: true, callLogMatch: true, recordings: true };
    const say = (
      extra: Partial<AutoCaptureStatus>,
      checks?: Record<string, boolean>,
    ) =>
      headline(
        "android",
        status({ ...ready, ...extra }),
        { ...setup("folder"), checks: checks ?? {} },
        NOW,
      );
    expect(say({}).title).toBe("Uploading by itself");
    expect(say({ notices: false }).action).toBe("notices");
    expect(say({ callLogMatch: false }).action).toBe("calls");
    expect(say({ recordings: false }).action).toBe("folder");
    // The app's own word for what it lacks.
    expect(say({ health: "calls" }).action).toBe("calls");
    expect(say({ health: "notices" }).action).toBe("notices");
    // Older apps say nothing about these: the phone's checklist does.
    const older = { notices: undefined, recordings: undefined };
    expect(say(older, { notifications: false }).action).toBe("notices");
    expect(say(older, { recordings: false }).action).toBe("folder");
    expect(say(older, { notifications: true, recordings: true }).tone).toBe(
      "ok",
    );
    for (const gap of [
      { notices: false },
      { callLogMatch: false },
      { recordings: false },
    ])
      expect(say(gap).tone).toBe("attention");
    // The switch is off: that is said first, whatever else is missing.
    expect(say({ on: false, health: "off", recordings: false }).action).toBe(
      "turn_on",
    );
  });

  it("a phone that was signed out says so and turns uploads on", () => {
    for (const on of [false, true]) {
      const out = headline(
        "android",
        status({ on, health: "signed_out", healthCalls: 2 }),
        setup("folder"),
        NOW,
      );
      expect(out.title).toContain("signed out");
      expect(out.action).toBe("turn_on");
    }
    expect(holdWords("signed_out")).toBe("This phone was signed out");
  });

  it("never offers the Android app inside the Android app", () => {
    const silent = headline("android", null, null, NOW);
    expect(silent.action).toBe("again");
    expect(silent.title).not.toContain("Android app");
  });

  it("an app build without call history offers the upload by hand, never a permission it can't ask for", () => {
    const say = (
      extra: Partial<AutoCaptureStatus>,
      kind: "folder" | "private" = "folder",
      recording = "on",
    ) =>
      headline(
        "android",
        status({ callLogMatch: false, callLogSupported: false, ...extra }),
        setup(kind, recording),
        NOW,
      );
    for (const extra of [
      {},
      { on: false, health: "off" },
      { health: "calls" },
      // What such a build says of itself.
      { supported: false, on: false, callLogSupported: undefined },
      { supported: false, on: false, health: "off" },
    ]) {
      expect(say(extra).title).toBe(
        "This version of the app can't send calls by itself",
      );
      expect(say(extra).action).toBe("upload");
      expect(say(extra).tone).toBe("blocked");
    }
    // Turning recording on would not make calls upload by themselves here.
    expect(say({}, "folder", "off").action).toBe("upload");
    // Google's Phone app: sharing the recording works in every build.
    expect(say({}, "private").action).toBe("share_help");
    expect(say({ supported: false }, "private").action).toBe("share_help");
    // A build that has call history, and older apps that don't say, ask for it.
    expect(say({ callLogSupported: true }).action).toBe("calls");
    expect(say({ callLogSupported: undefined }).action).toBe("calls");
  });

  it("a recording the server did not take says why and has its own Upload", () => {
    for (const hold of ["hours", "before_lead", "no_lead", "pick", "refused"]) {
      const item = { eventId: "r", id: "9", state: "held", hold };
      expect(holdWords(hold)).not.toBe("Didn't upload");
      expect(rowTap(item)).toBe("Upload");
      expect(canRetry(item)).toBe(false);
    }
    const old = { eventId: "o", id: "8", state: "held", hold: "expired" };
    expect(rowTap(old)).toBeNull();
    expect(holdWords("expired")).not.toMatch(/\d/);
  });

  it("a call from another day says which day", () => {
    const at = (stamp: number) =>
      callLine({ eventId: "a", state: "held", seconds: 360, stamp }, NOW);
    expect(at(NOW - 3_600_000)).toBe("6 min call · 2:00 pm");
    expect(at(NOW - 25 * 3_600_000)).toBe("6 min call · 24 Nov, 2:00 pm");
  });

  it("figures add up to the rows: today's uploads (India day), waiting, failed", () => {
    const items: AutoCaptureItem[] = [
      { eventId: "a", id: "1", state: "analysing", uploadedAt: NOW - 60_000 },
      {
        eventId: "b",
        id: "2",
        state: "report_ready",
        uploadedAt: NOW - 2 * 3_600_000,
      },
      // 23:00 IST yesterday: not today.
      {
        eventId: "c",
        id: "3",
        state: "received",
        uploadedAt: Date.parse("2026-11-24T17:30:00Z"),
      },
      { eventId: "d", id: "4", state: "waiting", stamp: NOW - 120_000 },
      { eventId: "e", id: "5", state: "held", hold: "review" },
      { eventId: "f", id: "6", state: "held", hold: "expired" },
    ];
    const c = counts(items, NOW);
    expect(c.today).toBe(2);
    expect(c.waiting).toHaveLength(1);
    expect(c.failed).toHaveLength(2);
    expect(canRetry(items[4])).toBe(true);
    expect(canRetry(items[5])).toBe(false);
  });

  it("the folder: the picked one, else the one the phone found", () => {
    expect(
      folderLine(
        status({ folders: ["Music/Recordings/Call Recordings"] }),
        null,
      ),
    ).toBe("Music / Recordings / Call Recordings");
    expect(folderLine(status(), setup("folder"))).toBe(
      "MIUI / sound_recorder / call_rec (found by itself)",
    );
    expect(folderLine(status(), null)).toBe("Not chosen");
  });
});

describe("lead calls without a recording", () => {
  const line = (calls: number, incoming: number) =>
    unrecordedLine(status({ unrecorded: { calls, incoming, days: 7 } }));

  it("counts calls made and taken, and says how many came in", () => {
    expect(line(5, 3)).toBe(
      "5 lead calls in 7 days have no recording, 3 of them incoming",
    );
    expect(line(5, 0)).toBe("5 lead calls in 7 days have no recording");
    expect(line(2, 2)).toBe(
      "2 lead calls in 7 days have no recording, all incoming",
    );
    expect(line(1, 1)).toBe("1 lead call in 7 days has no recording, incoming");
  });

  it("says nothing when every call has one, or when the app doesn't count them", () => {
    expect(line(0, 0)).toBeNull();
    expect(unrecordedLine(status())).toBeNull();
    expect(unrecordedLine(null)).toBeNull();
  });
});

describe("<CallUploads>", () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    phone.inApp = true;
    phone.setupCalls = [];
    phone.setupFails = "";
    phone.slow = null;
    phone.openStep.mockClear();
    phone.retryOne.mockClear();
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
  });
  const render = async () => {
    await act(async () => root.render(<CallUploads />));
    // Where it runs is set on the next task (never synchronously in the effect).
    await act(async () => new Promise((done) => setTimeout(done, 0)));
    await act(async () => undefined);
  };

  it("shows the figures, the failed call with Retry and the waiting one", async () => {
    phone.status = status({
      lastUploadAt: NOW - 4 * 60_000,
      lastUploadLead: "Rohan Deshmukh",
    });
    phone.setup = setup("folder");
    phone.items = [
      {
        eventId: "a",
        id: "1",
        state: "analysing",
        uploadedAt: NOW - 60_000,
        leadName: "Rohan Deshmukh",
      },
      {
        eventId: "b",
        id: "2",
        state: "held",
        hold: "review",
        leadName: "Sanjay Patil",
        stamp: NOW - 3_600_000,
        seconds: 360,
      },
      {
        eventId: "c",
        id: "3",
        state: "waiting",
        leadName: "Neha Joshi",
        due: NOW + 42_000,
      },
    ];
    await render();
    expect(host.textContent).toContain("Uploading by itself");
    expect(host.textContent).toContain(
      "Last call uploaded 4 min ago · Rohan Deshmukh",
    );
    const failed = host.querySelector("[aria-label='Not uploaded']");
    expect(failed?.textContent).toContain("Sanjay Patil");
    const lines = [...(failed?.querySelectorAll("small") ?? [])];
    expect(lines.map((line) => line.textContent)).toEqual([
      "Didn't upload",
      expect.stringMatching(/^6 min call/),
    ]);
    expect(host.textContent).toContain("Uploads in 0:42");
    const retry = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "Retry",
    );
    expect(retry).toBeTruthy();
    await act(async () => retry?.click());
    expect(phone.retryOne).toHaveBeenCalledWith("2");
    // One failed call has its own Retry: a second button for "all" would do the same.
    expect(host.textContent).not.toContain("Try all again");
  });

  it("a slow phone: checking, then its answer; no answer can be tried again", async () => {
    let answer = () => {};
    phone.slow = new Promise((done) => {
      answer = done;
    });
    phone.status = null;
    phone.setup = null;
    phone.items = [];
    await render();
    expect(host.textContent).toContain("Checking this phone");
    expect(host.textContent).not.toContain("Android app");
    answer();
    await act(async () => new Promise((done) => setTimeout(done, 0)));
    expect(host.textContent).toContain("Your phone didn't answer in time");
    expect(host.textContent).not.toContain("Android app");
    phone.slow = null;
    phone.status = status();
    phone.setup = setup("folder");
    const again = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Try again"),
    );
    await act(async () => again?.click());
    await act(async () => new Promise((done) => setTimeout(done, 0)));
    expect(host.textContent).not.toContain("didn't answer");
  });

  it("says how many lead calls have no recording, incoming ones too", async () => {
    phone.status = status({
      unrecorded: { calls: 5, incoming: 3, days: 7 },
    });
    phone.setup = setup("folder");
    phone.items = [];
    await render();
    expect(host.textContent).toContain(
      "5 lead calls in 7 days have no recording, 3 of them incoming",
    );
  });

  it("a refused recording uploads on the seller's tap", async () => {
    phone.status = status();
    phone.setup = setup("folder");
    phone.items = [
      {
        eventId: "",
        id: "7",
        state: "held",
        hold: "no_lead",
        leadId: "lead-7",
        leadName: "Meera Kulkarni",
        stamp: NOW - 3_600_000,
        seconds: 45,
      },
    ];
    await render();
    expect(host.textContent).toContain(
      "No owner, or two leads share this number",
    );
    expect(host.textContent).toContain("45 sec call");
    const upload = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "Upload",
    );
    await act(async () => upload?.click());
    expect(phone.retryOne).toHaveBeenCalledWith("7");
  });

  it("a missing permission opens its own setup screen, also when turning on fails for it", async () => {
    phone.status = status({ callLogMatch: false });
    phone.setup = setup("folder");
    phone.items = [];
    await render();
    expect(host.textContent).not.toContain("Uploading by itself");
    const tap = (label: string) =>
      act(async () =>
        [...host.querySelectorAll("button")]
          .find((b) => b.textContent === label)
          ?.click(),
      );
    await tap("Allow call history");
    expect(phone.openStep).toHaveBeenLastCalledWith("call_log");
    act(() => root.unmount());
    root = createRoot(host);
    phone.status = status({ on: false, health: "off", notices: false });
    phone.setupFails = "capture_setup_failed";
    await render();
    await tap("Turn uploads on");
    expect(phone.openStep).toHaveBeenLastCalledWith("alerts");
  });

  it("a hold the seller can end has its tap here, and the set-up can be walked again", async () => {
    phone.setup = setup("folder");
    phone.status = status({ health: "network", healthCalls: 2 });
    await render();
    const tap = (words: string) =>
      [...host.querySelectorAll("button")].find((b) =>
        b.textContent?.startsWith(words),
      );
    await act(async () => tap("Fix battery")!.click());
    expect(phone.opened).toHaveBeenCalledWith("battery");
    await act(async () => tap("Go through the set-up again")!.click());
    expect(phone.openSetup).toHaveBeenCalledTimes(1);

    act(() => root.unmount());
    root = createRoot(host);
    phone.status = status({ health: "profile", healthCalls: 1 });
    await render();
    expect(
      host
        .querySelector('[data-sx-feature="settings_auto_capture_open_profile"]')
        ?.getAttribute("href"),
    ).toBe("/settings/profile");
  });

  it("stopped by new terms: Read and agree opens the consent sheet", async () => {
    phone.status = status({ on: false, health: "consent" });
    phone.setup = setup("folder");
    phone.items = [];
    await render();
    expect(host.textContent).toContain("Agree to the new upload terms");
    const agree = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "Read and agree",
    );
    await act(async () => agree?.click());
    expect(host.querySelector("[data-testid=agree-sheet]")).not.toBeNull();
  });

  it("Google's Phone app: no figures, the share steps on tap", async () => {
    phone.status = status();
    phone.setup = setup("private");
    phone.items = [];
    await render();
    expect(host.textContent).toContain(
      "Your Phone app keeps recordings to itself",
    );
    expect(host.textContent).not.toContain("Sent today");
    const how = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "Show me how",
    );
    await act(async () => how?.click());
    expect(host.textContent).toContain("Tap Share and choose Sales XRay.");
  });

  it("mobile data off asks the phone for Wi-Fi only", async () => {
    phone.status = status();
    phone.setup = setup("folder");
    phone.items = [];
    await render();
    const toggle = host.querySelector<HTMLButtonElement>("button[role=switch]");
    expect(toggle?.getAttribute("aria-checked")).toBe("true");
    await act(async () => toggle?.click());
    expect(phone.setupCalls).toContainEqual([true, true]);
  });
});
