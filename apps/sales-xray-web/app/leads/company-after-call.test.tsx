// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NativeCall } from "./native-phone";

vi.mock("next/link", () => ({
  default: ({ children }: { children: unknown }) => children,
}));
const notices = vi.hoisted(() => ({ shown: [] as { title: string }[] }));
vi.mock("../notice-center", async (load) => ({
  ...(await load<typeof import("../notice-center")>()),
  notify: (notice: { title: string }) => notices.shown.push(notice),
  dismissNotice: () => undefined,
}));
vi.mock("../workspace-access", async (original) => ({
  ...(await original<typeof import("../workspace-access")>()),
  useWorkspaceAccess: () => ({
    context: { personId: "person-1", tenantId: "tenant-1" },
  }),
}));
const phone = vi.hoisted(() => ({
  listeners: new Set<(call: unknown) => void>(),
  dialled: [] as unknown[],
  last: null as unknown,
}));
vi.mock("./native-phone", async (original) => ({
  ...(await original<typeof import("./native-phone")>()),
  inPhoneApp: () => true,
  readLastCall: async () => phone.last,
  forgetCall: async () => undefined,
  startPhoneCall: async (lead: unknown) => {
    phone.dialled.push(lead);
  },
  onPhoneCall: (listener: (call: unknown) => void) => {
    phone.listeners.add(listener);
    return () => phone.listeners.delete(listener);
  },
}));

import { resetWrites, setWriteIdentity } from "../sync/write-queue";
import { resetBackCloseForTests } from "../ui/back-close";
import { LeadSheet, answersOf, storyLines, triesOf } from "./lead-sheet";
import type { LeadDetail } from "./leads-client";
import {
  callToAnswer,
  laterAnswers,
  rememberCallToAnswer,
} from "./pending-answer";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ME = "tenant-1:person-1";
const LEAD = "11111111-1111-4111-8111-111111111111";
const APP_CALL = "33333333-3333-4333-8333-333333333333";
const COMPANY =
  "Mozilla/5.0 (Linux; Android 14) SalesXrayApp/1.0.219 SalesXrayCompany/1";

type Event = LeadDetail["events"][number];
const lead = (more: object = {}, events: Partial<Event>[] = []): LeadDetail =>
  ({
    lead: {
      lead_id: LEAD,
      revision: 3,
      name: "Amber Kite",
      stage: "interested",
      stage_label: "Interested",
      source: "manual",
      source_label: "Added by hand",
      created_at: "2026-12-20T04:30:00.000Z",
      next_action_at: null,
      attempts: 0,
      calls: 1,
      ...more,
    },
    phone: "+910000000001",
    fields: [],
    source_fields: [],
    events,
    can_edit: true,
    reps: [],
    call_mode: "phone",
  }) as unknown as LeadDetail;

const dialled = (): NativeCall => ({
  leadId: LEAD,
  number: "+910000000001",
  identity: ME,
  appCallId: APP_CALL,
  startedMs: Date.now() - 120_000,
  endedMs: Date.now() - 30_000,
  durationSeconds: null,
  connected: null,
  result: "answered",
  recording: null,
  final: true,
});

let onServer: LeadDetail;
/** What the server answers a save with. */
let afterSave: LeadDetail;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  phone.listeners.clear();
  phone.dialled = [];
  phone.last = null;
  notices.shown = [];
  resetWrites();
  setWriteIdentity("person-1:tenant-1");
  vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(COMPANY);
  onServer = lead();
  afterSave = lead();
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (url) => {
      const path = String(url);
      if (path.endsWith("/dispose")) return Response.json(afterSave);
      return /\/leads\/[0-9a-f-]{36}(\/|$)/.test(path)
        ? Response.json(onServer)
        : Response.json({ values: [], items: [] });
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root.unmount());
  host.remove();
  resetBackCloseForTests();
  resetWrites();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function flush() {
  for (let round = 0; round < 5; round++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2));
    });
}
const find = (words: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent?.trim() === words,
  );
const tap = async (words: string) => {
  const button = find(words);
  expect(button, words).toBeDefined();
  await act(async () => button!.click());
  await flush();
};
const wrap = () => document.querySelector("[data-wrap-up]");
const sent = (end: string) =>
  vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => String(url).endsWith(end))
    .map(([, init]) => JSON.parse(String(init?.body)));

async function open(props: Partial<ComponentProps<typeof LeadSheet>> = {}) {
  await act(async () =>
    root.render(
      <LeadSheet
        leadId={LEAD}
        me={null}
        onClose={() => undefined}
        onChanged={() => undefined}
        {...props}
      />,
    ),
  );
  await flush();
}
/** Back from the dialler: the phone says the call ended. */
async function backFromCall() {
  await open();
  const call = dialled();
  phone.last = call;
  await act(async () => {
    rememberCallToAnswer(ME, call);
    phone.listeners.forEach((listener) => listener(call));
  });
  await flush();
}

describe("after “We talked” nothing is chosen", () => {
  it("saves only once a next step is picked", async () => {
    await backFromCall();
    await tap("We talked");
    expect(
      wrap()!.querySelectorAll('[aria-label="Next step"] [aria-pressed=true]'),
    ).toHaveLength(0);
    await tap("Save");
    expect(sent("/dispose")).toHaveLength(0);
    expect(wrap()!.textContent).toContain("Pick what happens next to save");
    await tap("Interested");
    await tap("Save");
    expect(sent("/dispose")).toEqual([
      expect.objectContaining({ connected: true, stage: "interested" }),
    ]);
  });

  it("keeps one tap for no answer, by that one name", async () => {
    afterSave = lead({ stage: "not_connected", stage_label: "Not connected" }, [
      { kind: "result", connected: false, reason: "did_not_pick", at: "" },
    ]);
    await backFromCall();
    expect(find("Not connected")).toBeUndefined();
    await tap("No answer");
    expect(sent("/dispose")).toHaveLength(1);
    expect(wrap()!.textContent).toContain("No answer");
    expect(wrap()!.textContent).not.toContain("Not connected");
  });
});

describe("“Later”", () => {
  it("lets the seller go, and the question waits on the lead", async () => {
    await backFromCall();
    expect(callToAnswer(ME)).not.toBeNull();
    await tap("Later");
    expect(wrap()).toBeNull();
    // Nobody is held, and nothing was answered.
    expect(callToAnswer(ME)).toBeNull();
    expect(laterAnswers(ME)).toEqual([
      expect.objectContaining({ leadId: LEAD, name: "Amber Kite" }),
    ]);
    expect(sent("/dispose")).toHaveLength(0);
    // The phone says it again: still no hold, still one waiting.
    expect(rememberCallToAnswer(ME, phone.last as NativeCall)).toBe(false);
    await tap("How did it go?");
    expect(wrap()).not.toBeNull();
    await tap("No answer");
    expect(laterAnswers(ME)).toEqual([]);
    expect(callToAnswer(ME)).toBeNull();
  });

  it("is what the phone’s Back does too", async () => {
    await backFromCall();
    expect(wrap()).not.toBeNull();
    await act(async () => window.history.back());
    await flush();
    await vi.waitFor(() => expect(wrap()).toBeNull());
    expect(laterAnswers(ME)).toHaveLength(1);
  });
});

describe("Undo", () => {
  const answer: Partial<Event> = {
    kind: "result",
    connected: false,
    reason: "did_not_pick",
    event_id: "result-1",
    at: "2026-12-20T05:00:00Z",
  };
  it("brings the question back, says so, and counts the call once", async () => {
    const call: Partial<Event> = {
      kind: "call",
      via: "phone",
      event_id: "call-1",
      app_call_id: APP_CALL,
      confirmation: "manual",
      at: "2026-12-20T04:58:00Z",
    };
    afterSave = {
      ...lead({ attempts: 1, revision: 5 }, [answer, call]),
      undo_result: { event_id: "result-1", until: "2099-01-01T00:00:00Z" },
    } as LeadDetail;
    await backFromCall();
    await tap("No answer");
    const logged = sent("/calls/phone").length;
    onServer = lead({ attempts: 1, revision: 6 }, [
      { ...answer, answer_undone: true },
      call,
    ]);
    await tap("Undo");
    expect(wrap()?.textContent).toContain("Your answer was taken back.");
    await tap("We talked");
    await tap("Interested");
    await tap("Save");
    // The same call: no second one is logged, and its own result follows.
    const ids = new Set(sent("/calls/phone").map((body) => body.command_id));
    expect([...ids]).toEqual([APP_CALL]);
    expect(sent("/calls/phone").length).toBe(logged);
    expect(sent("/confirmation").at(-1)).toMatchObject({ connected: true });
    expect(sent("/dispose").at(-1)).toMatchObject({ connected: true });
  });
  it("is not a second try", () => {
    const twice = lead({ attempts: 2, calls: 1 }, [
      answer,
      { ...answer, event_id: "result-0", answer_undone: true },
    ]);
    expect(answersOf(twice)).toBe(1);
    expect(triesOf(twice)).toBe(1);
  });
  it("leaves no talk behind on the lead", () => {
    const talked: Partial<Event> = {
      ...answer,
      connected: true,
      answer_undone: true,
    };
    const call: Partial<Event> = {
      kind: "call",
      via: "phone",
      confirmation: "manual",
      connected: true,
      at: "2026-12-20T04:58:00Z",
    };
    expect(storyLines(lead({ attempts: 1 }, [talked, call]))[1]).toBe(
      "Tried once, no answer yet.",
    );
    expect(
      storyLines(
        lead({ attempts: 1 }, [{ ...talked, answer_undone: false }, call]),
      )[1],
    ).toBe("Called once, talked once.");
  });
});

describe("a call logged by hand", () => {
  it("asks when, never ahead of now, and is one call at that time", async () => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date(2027, 0, 1, 20, 30),
    });
    await open({ intent: "log", shown: { byHand: true } });
    expect(wrap()?.textContent).toContain("When? Just now");
    expect(find("I didn't call")).toBeUndefined();
    await tap("Change");
    const time = wrap()!.querySelector<HTMLInputElement>('input[type="time"]')!;
    const date = wrap()!.querySelector<HTMLInputElement>('input[type="date"]')!;
    expect(date.max).toBe("2027-01-01");
    const type = async (value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!.call(time, value);
        time.dispatchEvent(new window.Event("input", { bubbles: true }));
        time.dispatchEvent(new window.Event("change", { bubbles: true }));
      });
    };
    await type("23:10");
    expect(wrap()?.textContent).toContain("That time is still to come.");
    await type("16:05");
    expect(wrap()?.textContent).toMatch(/When\? Today 4:05\spm/);
    await tap("No answer");
    expect(sent("/calls/phone")).toEqual([
      expect.objectContaining({
        tracked_started_at: new Date(2027, 0, 1, 16, 5).toISOString(),
      }),
    ]);
    expect(sent("/dispose")).toHaveLength(1);
  });
});

it("calls the next person from the Saved screen, by name, at one tap", async () => {
  const onCall = vi.fn();
  const next = lead({ lead_id: "next", name: "Coral Orbit" }, [
    { kind: "note", note: "Wants the group demo.", at: "" },
  ]);
  await backFromCall();
  await open({ nextUp: { lead: next, onCall } });
  await tap("No answer");
  expect(wrap()!.textContent).toContain("Wants the group demo.");
  await tap("Call Coral");
  expect(onCall).toHaveBeenCalledOnce();
  expect(wrap()).toBeNull();
});
