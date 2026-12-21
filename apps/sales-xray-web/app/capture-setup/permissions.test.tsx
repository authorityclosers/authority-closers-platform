// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseSetup, type SetupStatus } from "../leads/native-phone";
import { WorkspaceAccessContext } from "../workspace-access";
import { askConsent, openSetupStep, PermissionsGate } from "./permissions-gate";
import {
  PERMISSIONS_ATTRIBUTE,
  batterySaidDone,
  checklistOpen,
  permissionItems,
  permissionsMissing,
  putOffKey,
  reminders,
  type ConsentFact,
} from "./permissions-rules";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// The standing consent as the server has it; fictional words and hashes.
const mocks = vi.hoisted(() => {
  const consent = { state: "on", version: "auto-analysis-v1" };
  const words =
    "When I record a sales call with Sales X-Ray in Fictional Homes, the customer knows the call is recorded.";
  const view = () => ({
    schema: "sales-xray-auto-analysis/1",
    state: consent.state,
    can_start: true,
    notice: {
      version: consent.version,
      language: "en",
      title: "Analyse my calls automatically",
      text: words,
      policy_sha256: "a".repeat(64),
    },
  });
  return {
    consent,
    words,
    readAutoAnalysis: vi.fn(async () => view()),
    chooseAutoAnalysis: vi.fn(async () => {
      consent.state = "on";
      return view();
    }),
    recordCaptureSetup: vi.fn(async () => ({})),
    notify: vi.fn(),
    dismissNotice: vi.fn(),
  };
});
vi.mock("../settings/auto-analysis-client", async (original) => ({
  ...(await original<object>()),
  readAutoAnalysis: mocks.readAutoAnalysis,
  chooseAutoAnalysis: mocks.chooseAutoAnalysis,
}));
vi.mock("../acquisition-client", async (original) => ({
  ...(await original<object>()),
  acquisition: vi.fn(async () => ({})),
  parsePolicy: () => ({ policy_sha256: "b".repeat(64) }),
}));
vi.mock("./capture-setup-client", async (original) => ({
  ...(await original<object>()),
  recordCaptureSetup: mocks.recordCaptureSetup,
}));
vi.mock("../notice-center", async (original) => ({
  ...(await original<object>()),
  notify: mocks.notify,
  dismissNotice: mocks.dismissNotice,
}));

// Owner, 30 Oct 2026 (fix 5): "call log, phone, contacts, notifications, and
// access to the recordings folder ... the app cannot be used until all are
// granted", without locking anyone out on a build that can't ask. Owner, 3 Nov
// 2026: in an organisation's workspace, stricter, at every open and return.

const ALL = {
  calls: true,
  notifications: true,
  callLog: true,
  contacts: true,
};

const status = (checks: Record<string, boolean>, extra = {}) =>
  parseSetup({
    checks,
    family: "xiaomi",
    model: "Redmi 13",
    version: "1.0.60",
    device: "install-fictional-1",
    folderPickSupported: true,
    folderPicked: true,
    callLogSupported: true,
    ...extra,
  }) as SetupStatus;

const ORG = { organisation: true };
const PERSONAL = { organisation: false };
const states = (
  value: SetupStatus,
  where: { organisation: boolean; consent?: ConsentFact } = ORG,
) =>
  Object.fromEntries(
    permissionItems(value, where).map((item) => [item.key, item.state]),
  );
const consentIs = (
  state: "on" | "off" | "ask" | "unavailable",
  version = "v1",
) => ({ state, words: mocks.words, version }) as const;

describe("permissionItems", () => {
  it("lists the rows in the owner's order; Personal keeps its five", () => {
    // A build that declares contacts (apps PR #18); without it there's no row.
    const none = status({ contacts: false }, { folderPicked: false });
    expect(
      permissionItems(status({}), ORG).some((item) => item.key === "contacts"),
    ).toBe(false);
    expect(
      permissionItems(none, { ...ORG, consent: consentIs("off") }).map(
        (item) => item.key,
      ),
    ).toEqual([
      "callLog",
      "phone",
      "contacts",
      "notifications",
      "recordings",
      "battery",
      "autoAnalysis",
    ]);
    expect(permissionItems(none, PERSONAL).map((item) => item.key)).toEqual([
      "callLog",
      "phone",
      "contacts",
      "notifications",
      "recordings",
    ]);
    expect(permissionsMissing(permissionItems(none, ORG))).toBe(true);
    expect(permissionsMissing(permissionItems(status(ALL), ORG))).toBe(false);
  });

  it("needs phone, contacts and notifications in an organisation; contacts never hold Personal", () => {
    const noContacts = status({ ...ALL, contacts: false });
    expect(permissionsMissing(permissionItems(noContacts, ORG))).toBe(true);
    expect(permissionsMissing(permissionItems(noContacts, PERSONAL))).toBe(
      false,
    );
    const required = permissionItems(status(ALL), ORG)
      .filter((item) => item.required)
      .map((item) => item.key);
    expect(required).toEqual(["phone", "contacts", "notifications"]);
  });

  it("lets the recordings folder wait in either workspace, with a reminder after", () => {
    // Redmi QA on production (10 Nov 2026): a new seller couldn't reach Home
    // without choosing a recordings folder.
    for (const where of [ORG, PERSONAL]) {
      const items = permissionItems(
        status(ALL, { folderPicked: false }),
        where,
      );
      const folder = items.find((item) => item.key === "recordings")!;
      expect(folder.required).toBe(false);
      expect(folder.canWait).toBe(true);
      expect(permissionsMissing(items)).toBe(false);
      expect(checklistOpen(items, new Set())).toBe(true);
      const later = new Set([putOffKey(folder)]);
      expect(checklistOpen(items, later)).toBe(false);
      expect(reminders(items, later).map((item) => item.key)).toEqual([
        "recordings",
      ]);
    }
  });

  it("offers call history, the battery and the consent with Not now, never holding the app", () => {
    const items = permissionItems(
      status({ ...ALL, callLog: false, battery: false }),
      { ...ORG, consent: consentIs("off") },
    );
    expect(permissionsMissing(items)).toBe(false);
    expect(
      items.filter((item) => item.canWait).map((item) => item.key),
    ).toEqual(["callLog", "recordings", "battery", "autoAnalysis"]);
    // Not answered yet: the checklist opens for them once.
    expect(checklistOpen(items, new Set())).toBe(true);
    const later = new Set(items.filter((i) => i.canWait).map(putOffKey));
    expect(checklistOpen(items, later)).toBe(false);
    // The battery's Done is final: it never comes back as a reminder.
    expect(reminders(items, later).map((item) => item.key)).toEqual([
      "callLog",
      "autoAnalysis",
    ]);
  });

  it("offers settings once Android won't ask again", () => {
    expect(
      states(
        status(
          { ...ALL, notifications: false },
          { blocked: { notifications: true } },
        ),
      ).notifications,
    ).toBe("blocked");
  });

  it("names Autostart beside the battery on Xiaomi only", () => {
    const battery = (family: string) =>
      permissionItems(status({ ...ALL, battery: false }, { family }), ORG).find(
        (item) => item.key === "battery",
      );
    expect(battery("xiaomi")?.why).toContain("Autostart");
    expect(battery("xiaomi")?.why).toContain("No restrictions");
    expect(battery("oneplus")?.why).not.toContain("Autostart");
    expect(battery("oneplus")?.state).toBe("needed");
    expect(states(status({ ...ALL, battery: true })).battery).toBe("granted");
  });

  it("asks for the consent once, shows its sealed words, and asks again only for new words", () => {
    const row = (consent: ConsentFact) =>
      permissionItems(status(ALL), { ...ORG, consent }).find(
        (item) => item.key === "autoAnalysis",
      );
    expect(row(consentIs("off"))?.why).toBe(mocks.words);
    expect(row(consentIs("off"))?.state).toBe("needed");
    expect(row(consentIs("on"))?.state).toBe("granted");
    expect(row(consentIs("ask", "v2"))?.state).toBe("needed");
    expect(row(consentIs("unavailable"))).toBeUndefined();
    expect(row(null)).toBeUndefined();
    // Not now on the first words doesn't put off the next ones.
    const first = row(consentIs("off", "v1"));
    const next = row(consentIs("ask", "v2"));
    expect(first && next && putOffKey(first) !== putOffKey(next)).toBe(true);
    expect(
      checklistOpen(
        permissionItems(status(ALL), {
          ...ORG,
          consent: consentIs("ask", "v2"),
        }),
        new Set(first ? [putOffKey(first)] : []),
      ),
    ).toBe(true);
    // Never in a personal workspace.
    expect(
      permissionItems(status(ALL), {
        ...PERSONAL,
        consent: consentIs("off"),
      }).map((item) => item.key),
    ).not.toContain("autoAnalysis");
  });

  it("never locks anyone out over what this build can't ask for", () => {
    // The Google Play build without call history (apps -PsxNoCallLog, 21 Dec 2026), on an older Android:
    // no call history, no contacts, no folder picker.
    const play = status(
      { calls: true, notifications: true },
      { callLogSupported: false, folderPickSupported: false, store: "play" },
    );
    // Contacts, which no released build declares yet, isn't shown (phone QA on v1.36); nor is a Call log row
    // on a build that has no call history.
    expect(states(play)).toEqual({
      phone: "granted",
      notifications: "granted",
      recordings: "update",
      battery: "update",
    });
    expect(permissionsMissing(permissionItems(play, ORG))).toBe(false);
  });

  it("never asks for call logging outside an organisation, where the phone refuses it", () => {
    const personal = status({ ...ALL, callLog: false });
    expect(states(personal, PERSONAL).callLog).toBe("elsewhere");
    expect(permissionsMissing(permissionItems(personal, PERSONAL))).toBe(false);
  });
});

type Sent = { method: string; args: Record<string, unknown> };
type Listener = (event: { data: unknown }) => void;

let root: Root;
let host: HTMLDivElement;

function fakePhone(
  checks: () => Record<string, boolean>,
  family = "xiaomi",
  folderPicked = true,
  /** The phone's call-log answers, by method, when a test needs its own. */
  log?: (method: string) => Record<string, unknown> | undefined,
  /** More of the phone's setup status (autostartNeeded, recorderProfile). */
  extra: Record<string, unknown> = {},
) {
  const listeners: Listener[] = [];
  const sent: Sent[] = [];
  vi.stubGlobal("SXPhone", {
    addEventListener: (_: string, listener: Listener) =>
      listeners.push(listener),
    postMessage: (data: string) => {
      const message = JSON.parse(data) as Sent & { id: string };
      sent.push({ method: message.method, args: message.args });
      const result =
        log?.(message.method) ??
        (message.method === "callLogStatus"
          ? { on: false, sims: [{ id: "sim-1", label: "SIM 1" }] }
          : {
              checks: checks(),
              family,
              model: "Phone",
              version: "1.0.60",
              device: "install-fictional-1",
              folderPickSupported: true,
              folderPicked,
              callLogSupported: true,
              ...extra,
            });
      queueMicrotask(() =>
        listeners.forEach((listener) =>
          listener({
            data: JSON.stringify({ id: message.id, ok: true, result }),
          }),
        ),
      );
    },
  });
  return sent;
}

async function settle() {
  for (let i = 0; i < 12; i++) await act(async () => await Promise.resolve());
}

async function mount(kind: "organisation" | "personal" = "organisation") {
  await act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider
        value={{
          status: "ready",
          authenticated: true,
          context: { personId: "p", sessionId: "s", tenantId: "t" },
          workspaces: [
            {
              tenant_id: "t",
              kind,
              name: "Fictional Homes",
              role: "member",
              sales_xray_enabled: true,
            },
          ],
          retry: () => {},
        }}
      >
        <PermissionsGate />
      </WorkspaceAccessContext.Provider>,
    ),
  );
  await settle();
}

async function resume() {
  await act(async () =>
    window.dispatchEvent(
      new CustomEvent("sx-phone", { detail: { event: "resume" } }),
    ),
  );
  await settle();
}

const button = (label: string) => {
  const found = host.querySelector<HTMLButtonElement>(
    `button[aria-label="${label}"]`,
  );
  if (!found) throw new Error(`no button ${label}: ${host.textContent}`);
  return found;
};
/** A button by the words on it. */
const tap = (words: string) => {
  const found = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent?.trim() === words,
  );
  if (!found) throw new Error(`no button ${words}: ${host.textContent}`);
  return found;
};
const heading = () => host.querySelector("h1")?.textContent;
const progress = () =>
  host.querySelector("ol[aria-label]")?.getAttribute("aria-label") ?? null;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute("open", "");
  };
  mocks.consent.state = "on";
  mocks.consent.version = "auto-analysis-v1";
  window.localStorage.clear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  document.documentElement.removeAttribute(PERMISSIONS_ATTRIBUTE);
});

// Owner, 20 Nov 2026 (style C, "See what to tap"): one ask per screen, with a
// picture of the phone screen that comes next; granted screens skipped; Not
// now on anything lets the person in; denied twice opens the right settings.
describe("PermissionsGate", () => {
  it("asks for the battery on its own screen, and coming back from its page counts, never holding the app", async () => {
    const sent = fakePhone(() => ({ ...ALL, battery: false }), "oneplus");
    await mount();
    expect(heading()).toBe("Keep uploads running");
    expect(host.textContent).toContain("Battery → Unrestricted");
    expect(host.querySelector('[data-walk-art="battery"]')).not.toBeNull();
    await act(async () => tap("Open settings").click());
    await settle();
    expect(sent).toContainEqual({
      method: "setupOpen",
      args: { what: "battery" },
    });
    expect(batterySaidDone()).toBe(false);
    await resume();
    // Back from its page is the seller's word: no reminder, and the walk closes.
    expect(batterySaidDone()).toBe(true);
    expect(host.querySelector("dialog")).toBeNull();
    expect(mocks.notify).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: "permissions-later" }),
    );
  });

  it("opens Autostart after the battery where the maker needs it, and marks it done on the way back", async () => {
    const sent = fakePhone(
      () => ({ ...ALL, battery: false }),
      "xiaomi",
      true,
      undefined,
      { autostartNeeded: true },
    );
    await mount();
    expect(host.textContent).toContain("Battery saver → No restrictions");
    expect(host.textContent).toContain("Autostart → On");
    await act(async () => tap("Open settings").click());
    await settle();
    await resume();
    expect(host.querySelector('[data-walk-art="autostart"]')).not.toBeNull();
    await act(async () => tap("Open Autostart").click());
    await settle();
    expect(sent).toContainEqual({
      method: "setupOpen",
      args: { what: "autostart" },
    });
    await resume();
    expect(sent).toContainEqual({
      method: "setupMark",
      args: { what: "autostart", done: true },
    });
    expect(host.querySelector("dialog")).toBeNull();
  });

  it("opens the consent screen again from the Calls line's Turn on", async () => {
    mocks.consent.state = "off";
    fakePhone(() => ALL);
    await mount();
    await act(async () =>
      button("Not now: Analyse my calls automatically").click(),
    );
    await settle();
    expect(host.querySelector("dialog")).toBeNull();
    await act(async () => askConsent());
    await settle();
    expect(host.querySelector("dialog[data-permissions]")).not.toBeNull();
    expect(host.textContent).toContain(mocks.words);
    expect(tap("Turn on")).toBeTruthy();
  });

  it("walks one screen at a time until contacts and notifications are allowed, then lets the app be used", async () => {
    let notifications = false;
    let contacts = false;
    const sent = fakePhone(() => ({ ...ALL, notifications, contacts }));
    await mount();
    expect(host.querySelector("dialog[data-permissions]")).not.toBeNull();
    expect(document.documentElement.hasAttribute(PERMISSIONS_ATTRIBUTE)).toBe(
      true,
    );
    expect(heading()).toBe("Let's set up your phone");
    expect(host.textContent).toContain("2 quick steps");
    await act(async () => tap("Start").click());
    await settle();
    expect(heading()).toBe("Get new-lead alerts");
    expect(progress()).toBe("Step 1 of 2");
    notifications = true;
    await act(async () => tap("Allow alerts").click());
    await settle();
    expect(sent.map((message) => message.method)).toContain(
      "requestNotifications",
    );
    // Back from Android's question: the next screen, by itself, one
    // permission on it (owner, 12 Dec 2026).
    expect(heading()).toBe("Show leads' names");
    expect(progress()).toBe("Step 2 of 2");
    contacts = true;
    await act(async () => tap("Allow contacts").click());
    await settle();
    expect(sent.map((message) => message.method)).toContain("requestContacts");
    expect(heading()).toBe("You're ready");
    await act(async () => tap("Go to Home").click());
    await settle();
    expect(host.querySelector("dialog")).toBeNull();
    expect(document.documentElement.hasAttribute(PERMISSIONS_ATTRIBUTE)).toBe(
      false,
    );
  });

  it("opened from Settings with everything on, shows every green tick and Done", async () => {
    // Owner, 12 Dec 2026: the same panel opens from Settings and the Phones
    // page; what is granted is skipped, so nothing left means the ticks alone.
    fakePhone(() => ALL, "xiaomi", true, undefined, {
      recorderProfile: { kind: "folder", recording: "on", folders: [] },
    });
    window.localStorage.setItem(
      "sales-xray:setup-walk-test-skipped:install-fictional-1",
      "1",
    );
    await mount();
    expect(host.querySelector("dialog")).toBeNull();
    await act(async () => openSetupStep());
    await settle();
    expect(heading()).toBe("You're ready");
    const ticks = [...host.querySelectorAll("li[data-on]")].map(
      (item) => item.textContent,
    );
    expect(ticks).toEqual(
      expect.arrayContaining([
        "Alerts on",
        "Phone allowed",
        "Work calls logged",
      ]),
    );
    await act(async () => tap("Done").click());
    await settle();
    expect(host.querySelector("dialog")).toBeNull();
  });

  it("comes back at the next return when a permission is taken away in Android's settings", async () => {
    let notifications = true;
    fakePhone(() => ({ ...ALL, notifications }));
    await mount();
    expect(host.querySelector("dialog")).toBeNull();
    notifications = false;
    await resume();
    expect(host.querySelector("dialog[data-permissions]")).not.toBeNull();
    expect(tap("Allow alerts")).toBeTruthy();
  });

  it("lets a seller put the recordings folder off with Not now or Back", async () => {
    // Redmi QA on production (10 Nov 2026): in Personal the folder had no Not
    // now, Back did nothing, and two cold starts stayed on it.
    fakePhone(() => ALL, "xiaomi", false);
    await mount("personal");
    expect(host.querySelector("dialog")).not.toBeNull();
    expect(host.textContent).toContain(
      "On your Xiaomi, choose: MIUI › sound_recorder › call_rec, then tap Use this folder.",
    );
    await act(async () => button("Not now: Recordings folder").click());
    // Not now pleads once (the button shakes its head); the second tap skips.
    await act(async () => tap("Skip anyway").click());
    await settle();
    expect(host.querySelector("dialog")).toBeNull();

    window.localStorage.clear();
    await act(async () => root.unmount());
    root = createRoot(host);
    fakePhone(() => ALL, "xiaomi", false);
    await mount();
    expect(host.querySelector("dialog")).not.toBeNull();
    await act(async () => window.history.back());
    await settle();
    expect(host.querySelector("dialog")).toBeNull();
  });

  it("keeps Personal as it was: contacts don't wait, no battery or consent screen", async () => {
    let calls = true;
    const sent = fakePhone(() => ({ ...ALL, contacts: false, calls }));
    await mount("personal");
    expect(host.querySelector("dialog")).toBeNull();
    expect(mocks.readAutoAnalysis).not.toHaveBeenCalled();
    // A return without a visit to Android's settings reads nothing here.
    calls = false;
    const before = sent.length;
    await resume();
    expect(sent.length).toBe(before);
    expect(host.querySelector("dialog")).toBeNull();
  });

  it("opens settings after two refusals; Not now lets the seller in for this open, and the next open asks again", async () => {
    const sent = fakePhone(() => ({ ...ALL, calls: false }));
    await mount();
    expect(host.textContent).toContain("Your phone asks once: tap Allow.");
    await act(async () => tap("Allow phone").click());
    await settle();
    expect(sent.map((message) => message.method)).toContain(
      "requestCallAccess",
    );
    // Once refused: Android may still ask.
    expect(tap("Allow phone")).toBeTruthy();
    await act(async () => tap("Allow phone").click());
    await settle();
    // Twice: a gentle Fix, straight to the settings page.
    expect(
      host.querySelector('[data-walk-art="calls-settings"]'),
    ).not.toBeNull();
    await act(async () => tap("Fix in Settings").click());
    await settle();
    expect(sent.at(-1)).toEqual({
      method: "setupOpen",
      args: { what: "appSettings" },
    });
    await act(async () => button("Not now: Phone").click());
    // Not now pleads once (the button shakes its head); the second tap skips.
    await act(async () => tap("Skip anyway").click());
    await settle();
    expect(host.querySelector("dialog")).toBeNull();
    expect(mocks.notify).toHaveBeenCalledWith(
      expect.objectContaining({ id: "permissions-later", message: "Phone" }),
    );
    // The next app open: what the app needs is asked again.
    await act(async () => root.unmount());
    root = createRoot(host);
    fakePhone(() => ({ ...ALL, calls: false }));
    await mount();
    expect(host.querySelector("dialog[data-permissions]")).not.toBeNull();
  });

  it("turns call logging on for the first SIM", async () => {
    let callLog = false;
    const sent = fakePhone(() => ({ ...ALL, callLog }));
    await mount();
    callLog = true;
    await act(async () => tap("Log work calls").click());
    await settle();
    expect(sent.find((message) => message.method === "callLogSetup")).toEqual({
      method: "callLogSetup",
      args: { on: true, sim: "sim-1" },
    });
    expect(host.querySelector("dialog")).toBeNull();
  });

  it("turns call logging on for a two-SIM phone, whose SIMs show only once it is allowed", async () => {
    // Wise Life, 19 Nov 2026: before access the phone lists no SIMs, so the
    // first turn-on had none and a two-SIM phone kept logging off.
    let allowed = false;
    const sims = [
      { id: "sim-1", label: "SIM 1" },
      { id: "sim-2", label: "SIM 2" },
    ];
    const sent = fakePhone(
      () => ({ ...ALL, callLog: false }),
      "oppo",
      true,
      (method) => {
        if (method === "callLogStatus")
          return { on: false, access: allowed, sims: allowed ? sims : [] };
        if (method !== "callLogSetup") return undefined;
        const asked = sent.filter((item) => item.method === method).at(-1);
        const sim = (asked?.args as { sim?: string } | undefined)?.sim ?? "";
        allowed = true;
        return { on: sim !== "", access: true, sims, sim };
      },
    );
    await mount();
    await act(async () => tap("Log work calls").click());
    await settle();
    expect(
      sent
        .filter((message) => message.method === "callLogSetup")
        .map((message) => message.args),
    ).toEqual([
      { on: true, sim: "" },
      { on: true, sim: "sim-1" },
    ]);
  });

  it("offers logging calls by hand instead of Not now, and keeps one slim reminder", async () => {
    // Google Play Plan A (owner, 10 Dec 2026): in a company workspace call
    // history is not an optional extra; declining it means Log a call.
    fakePhone(() => ({ ...ALL, callLog: false }));
    await mount();
    expect(host.querySelector("dialog")).not.toBeNull();
    expect(host.querySelector("dialog")?.textContent).not.toContain("Not now");
    expect(host.querySelector("dialog")?.textContent).toContain(
      "Log calls myself",
    );
    await act(async () =>
      button("Log calls myself: open a lead, then Log a call").click(),
    );
    await settle();
    expect(host.querySelector("dialog")).toBeNull();
    expect(mocks.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "log-calls-by-hand",
        action: expect.objectContaining({ href: "/leads" }),
      }),
    );
    expect(mocks.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "permissions-later",
        message: "Call log",
        slim: true,
      }),
    );
    // Not asked again at the next return.
    await resume();
    expect(host.querySelector("dialog")).toBeNull();
  });

  it("says how to log by hand when call history is declined, not where Android's settings are", async () => {
    fakePhone(
      () => ({ ...ALL, callLog: false }),
      "oppo",
      true,
      (method) =>
        method === "callLogStatus" || method === "callLogSetup"
          ? { on: false, access: false, sims: [] }
          : undefined,
    );
    await mount();
    await act(async () => tap("Log work calls").click());
    await settle();
    const text = host.querySelector("dialog")?.textContent ?? "";
    expect(text).toContain(
      "Log each call yourself: open a lead, then Log a call.",
    );
    expect(text).toContain("Log calls myself");
  });

  it("never shows the call history step in Personal", async () => {
    fakePhone(() => ({ ...ALL, callLog: false }));
    await mount("personal");
    expect(host.querySelector("dialog")?.textContent ?? "").not.toContain(
      "Log calls myself",
    );
  });

  it("asks for the consent once with its sealed words in full, then uploads follow, and never asks again", async () => {
    mocks.consent.state = "off";
    const sent = fakePhone(() => ALL);
    await mount();
    expect(heading()).toBe("Analyse my calls automatically?");
    expect(host.querySelector("[data-sx-consent-words] p")?.textContent).toBe(
      mocks.words,
    );
    // Never pre-ticked: two equal buttons, no box already ticked.
    expect(host.querySelector('input[type="checkbox"]')).toBeNull();
    expect(button("Not now: Analyse my calls automatically")).toBeTruthy();
    await act(async () => tap("Turn on").click());
    await settle();
    expect(mocks.chooseAutoAnalysis).toHaveBeenCalledTimes(1);
    expect(mocks.chooseAutoAnalysis).toHaveBeenCalledWith({
      decision: "granted",
      notice: expect.objectContaining({ version: "auto-analysis-v1" }),
      uploadPolicySha256: "b".repeat(64),
    });
    expect(sent).toContainEqual({
      method: "autoCaptureSetup",
      args: { on: true, wifiOnly: false },
    });
    expect(host.querySelector("dialog")).toBeNull();
    // A later open: it is on, so nothing asks.
    await act(async () => root.unmount());
    root = createRoot(host);
    await mount();
    expect(host.querySelector("dialog")).toBeNull();
    expect(mocks.chooseAutoAnalysis).toHaveBeenCalledTimes(1);
  });

  it("never records the consent on Not now, and asks again after new words", async () => {
    mocks.consent.state = "off";
    fakePhone(() => ALL);
    await mount();
    await act(async () =>
      button("Not now: Analyse my calls automatically").click(),
    );
    await settle();
    expect(host.querySelector("dialog")).toBeNull();
    expect(mocks.chooseAutoAnalysis).not.toHaveBeenCalled();
    expect(mocks.recordCaptureSetup).toHaveBeenCalledWith({
      outcome: "declined",
    });
    // The same words: still put off.
    await resume();
    expect(host.querySelector("dialog")).toBeNull();
    // New words (a notice version bump): asked again.
    mocks.consent.state = "ask";
    mocks.consent.version = "auto-analysis-v2";
    await resume();
    expect(host.querySelector("dialog[data-permissions]")).not.toBeNull();
    expect(tap("Turn on")).toBeTruthy();
  });

  it("shows nothing in a browser", async () => {
    await mount();
    expect(host.querySelector("dialog")).toBeNull();
    expect(document.documentElement.hasAttribute(PERMISSIONS_ATTRIBUTE)).toBe(
      false,
    );
  });

  it("puts the battery off with Not now without saying it is done", async () => {
    fakePhone(() => ({ ...ALL, battery: false }));
    await mount();
    await act(async () => button("Not now: Battery").click());
    // Not now pleads once (the button shakes its head); the second tap skips.
    await act(async () => tap("Skip anyway").click());
    await settle();
    expect(host.querySelector("dialog")).toBeNull();
    expect(batterySaidDone()).toBe(false);
  });

  it("walks in the owner's order, counting only what is left, and ends honestly when something was put off", async () => {
    mocks.consent.state = "off";
    fakePhone(() => ({
      ...ALL,
      notifications: false,
      callLog: false,
      battery: false,
    }));
    await mount();
    expect(heading()).toBe("Let's set up your phone");
    expect(host.textContent).toContain("4 quick steps");
    await act(async () => tap("Start").click());
    await settle();
    const seen: (string | null | undefined)[][] = [];
    for (let i = 0; i < 4; i++) {
      seen.push([progress(), heading()]);
      // The calls screen's decline is "Log calls myself" (Plan A); the rest say Not now.
      const later = [...host.querySelectorAll("button")].find(
        (item) =>
          item.getAttribute("aria-label")?.startsWith("Not now") ||
          item.getAttribute("aria-label")?.startsWith("Log calls myself"),
      );
      await act(async () => later!.click());
      // Not now pleads once (the button shakes its head); the second tap skips.
      const skip = [...host.querySelectorAll("button")].find(
        (item) => item.textContent?.trim() === "Skip anyway",
      );
      if (skip) await act(async () => skip.click());
      await settle();
    }
    expect(seen).toEqual([
      ["Step 1 of 4", "Get new-lead alerts"],
      ["Step 2 of 4", "Log your work calls"],
      ["Step 3 of 4", "Keep uploads running"],
      ["Step 4 of 4", "Analyse my calls automatically?"],
    ]);
    expect(heading()).toBe("Almost ready");
    await act(async () => tap("Go to Home").click());
    await settle();
    expect(host.querySelector("dialog")).toBeNull();
  });

  it("leaves out the calls screens on a phone that makes no calls, from then on", async () => {
    let notifications = false;
    fakePhone(() => ({
      ...ALL,
      notifications,
      callLog: false,
      battery: false,
    }));
    await mount();
    await act(async () => tap("I don't make calls on this phone").click());
    await settle();
    expect(heading()).toBe("Get new-lead alerts");
    expect(progress()).toBeNull();
    notifications = true;
    await act(async () => tap("Allow alerts").click());
    await settle();
    expect(heading()).toBe("You're ready");
    expect(host.textContent).toContain("Sales XRay is ready on this phone.");
    await act(async () => tap("Go to Home").click());
    await settle();
    await act(async () => root.unmount());
    root = createRoot(host);
    fakePhone(() => ({ ...ALL, callLog: false, battery: false }));
    await mount();
    expect(host.querySelector("dialog")).toBeNull();
  });

  it("resumes where it was after the app closes, without the welcome", async () => {
    fakePhone(() => ({ ...ALL, notifications: false, callLog: false }));
    await mount();
    await act(async () => tap("Start").click());
    await settle();
    expect(heading()).toBe("Get new-lead alerts");
    await act(async () => root.unmount());
    root = createRoot(host);
    fakePhone(() => ({ ...ALL, notifications: false, callLog: false }));
    await mount();
    expect(heading()).toBe("Get new-lead alerts");
  });

  it("offers an optional test call once calls and recordings work, and Skip always lets the seller go", async () => {
    let notifications = false;
    const sent = fakePhone(
      () => ({ ...ALL, notifications }),
      "xiaomi",
      true,
      undefined,
      {
        recorderProfile: {
          kind: "folder",
          dialerLabel: "Phone",
          recording: "on",
          folders: [],
        },
      },
    );
    await mount();
    expect(host.textContent).toContain("2 quick steps");
    await act(async () => tap("Start").click());
    await settle();
    notifications = true;
    await act(async () => tap("Allow alerts").click());
    await settle();
    expect(heading()).toBe("Try a test call");
    expect(host.textContent).toContain("Call anyone for 20 seconds");
    await act(async () => tap("Make a test call").click());
    await settle();
    expect(host.textContent).toContain(
      "Looking for your test call's recording",
    );
    expect(sent.map((message) => message.method)).not.toContain("call");
    await act(async () => button("Skip the test call").click());
    await settle();
    expect(heading()).toBe("You're ready");
  });
});
