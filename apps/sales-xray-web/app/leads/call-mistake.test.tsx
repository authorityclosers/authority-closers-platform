import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Shown = {
  title: string;
  message?: string;
  action?: { label: string; run: () => void };
};
const notices = vi.hoisted(() => ({ shown: [] as Shown[] }));
vi.mock("../notice-center", async (load) => ({
  ...(await load<typeof import("../notice-center")>()),
  notify: (notice: Shown) => notices.shown.push(notice),
}));
vi.mock("next/link", () => ({
  default: ({ children }: { children: unknown }) => children,
}));

import {
  replayWrites,
  resetWrites,
  setWriteIdentity,
} from "../sync/write-queue";
import { afterCall } from "./after-call";
import { lastCallWords, lastTalkOf } from "./lead-brief";
import {
  CallOutcome,
  eventText,
  unansweredCall,
  withMistake,
} from "./lead-sheet";
import {
  logPhoneCall,
  markCallMistake,
  type LeadDetail,
  type LeadEvent,
} from "./leads-client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Owner and Dipak, 19 Dec 2026: a seller dialled a lead, cut it at once to look at
// the lead first, and the after-call screen had only wrong answers and no way out.
const LEAD = "11111111-1111-4111-8111-111111111111";
const EVENT = "22222222-2222-4222-8222-222222222222";
const CALL = {
  startedMs: Date.parse("2026-12-19T12:40:00Z"),
  appCallId: "33333333-3333-4333-8333-333333333333",
};

const call = (more: Partial<LeadEvent> = {}): LeadEvent =>
  ({
    kind: "call",
    at: "2026-12-19T12:40:00Z",
    actor_name: "Fictional Meera",
    via: "phone",
    direction: "outgoing",
    duration_seconds: 2,
    event_id: EVENT,
    app_call_id: CALL.appCallId,
    can_hide: true,
    ...more,
  }) as LeadEvent;

const lead = (events: LeadEvent[] = [], calls = 1): LeadDetail =>
  ({
    lead: {
      lead_id: LEAD,
      revision: 3,
      name: "Fictional Vishnu",
      stage: "new",
      stage_label: "New",
      next_action_at: null,
      attempts: 0,
      calls,
    },
    phone: "+919876543210",
    fields: [],
    source_fields: [],
    events,
    can_edit: true,
    reps: [],
    call_mode: "phone",
  }) as unknown as LeadDetail;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  localStorage.clear();
  notices.shown.length = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  Element.prototype.scrollIntoView = () => undefined;
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetWrites();
  vi.unstubAllGlobals();
});

const button = (label: string) =>
  [...host.querySelectorAll("button")].find(
    (item) => item.textContent === label,
  );

async function show(props: Partial<Parameters<typeof CallOutcome>[0]> = {}) {
  const onSaved = vi.fn();
  const onMistake = vi.fn();
  const onUndone = vi.fn();
  await act(async () =>
    root.render(
      <CallOutcome
        detail={lead([call()])}
        submitLabel="Save"
        attention
        wrapUp
        beforeSave={async () => lead([call()])}
        onSaved={onSaved}
        placed={CALL}
        onMistake={onMistake}
        onUndone={onUndone}
        {...props}
      />,
    ),
  );
  return { onSaved, onMistake, onUndone };
}

it("saves Called by mistake in one tap, beside Something else, with Undo", async () => {
  const marked = lead([call({ mistake: true })], 0);
  const fetchMock = vi.fn<typeof fetch>(async (url) =>
    Response.json(String(url).endsWith("/private") ? lead([call()]) : marked),
  );
  vi.stubGlobal("fetch", fetchMock);
  const { onSaved, onMistake, onUndone } = await show();
  const tap = button("Called by mistake")!;
  expect(tap.previousElementSibling?.textContent).toBe("Something else");
  // A call was placed: there is no "I didn't call".
  expect(button("I didn't call")).toBeUndefined();

  await act(async () => tap.click());
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0];
  expect(String(url)).toContain(`/leads/${LEAD}/calls/mistake`);
  expect(JSON.parse(String(init?.body))).toMatchObject({
    app_call_id: CALL.appCallId,
    started_at: new Date(CALL.startedMs).toISOString(),
  });
  expect(onMistake).toHaveBeenCalledWith(marked);
  expect(onSaved).not.toHaveBeenCalled();
  expect(notices.shown[0].title).toBe("Called by mistake");

  await act(async () => notices.shown[0].action!.run());
  const [undoUrl, undoInit] = fetchMock.mock.calls[1];
  expect(String(undoUrl)).toContain(`/calls/${EVENT}/private`);
  expect(JSON.parse(String(undoInit?.body))).toMatchObject({
    private: false,
    reason: "mistake",
  });
  expect(onUndone).toHaveBeenCalledTimes(1);
});

it("holds nobody offline: it waits on the phone and goes by itself", async () => {
  setWriteIdentity("tenant-1:person-1");
  let online = false;
  const fetchMock = vi.fn<typeof fetch>(async () => {
    if (!online) throw new TypeError("offline");
    return Response.json(lead([call({ mistake: true })], 0));
  });
  vi.stubGlobal("fetch", fetchMock);
  const { onMistake } = await show();
  await act(async () => button("Called by mistake")!.click());
  expect(onMistake).toHaveBeenCalledWith(null);
  expect(notices.shown[0].message).toContain("kept on this phone");
  online = true;
  await act(async () => replayWrites({ force: true } as never));
  expect(
    fetchMock.mock.calls.filter(([url]) =>
      String(url).endsWith("/calls/mistake"),
    ).length,
  ).toBeGreaterThan(1);
});

it("stays on the question, and says why, when the server refuses", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () =>
      Response.json({ detail: "Only your own call." }, { status: 409 }),
    ),
  );
  const { onMistake } = await show();
  await act(async () => button("Called by mistake")!.click());
  expect(onMistake).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Only your own call.");
});

it("is there when the phone says the call never connected", async () => {
  await show({
    heard: {
      leadId: LEAD,
      number: "+919876543210",
      startedMs: CALL.startedMs,
      endedMs: CALL.startedMs + 1000,
      durationSeconds: 0,
      connected: false,
      result: "no_answer",
      recording: null,
      final: true,
    },
  });
  // The question opens on "didn't get through", chosen by the phone.
  expect(button("Something else")).toBeUndefined();
  expect(button("Called by mistake")).toBeDefined();
});

it("keeps I didn't call when no call is known", async () => {
  await show({ placed: null, onSkip: () => undefined });
  expect(button("Called by mistake")).toBeUndefined();
  expect(button("I didn't call")).toBeDefined();
});

it("counts a mistake as no call anywhere on the lead", () => {
  const events = [call({ mistake: true, connected: null })];
  expect(eventText(events[0])).toEqual({
    title: "Called by mistake",
    detail: "Fictional Meera · Not counted",
  });
  expect(lastTalkOf(events)).toBeNull();
  expect(lastCallWords(lead(events, 0))).toBe("None logged yet");
  expect(unansweredCall(lead(events))).toBeNull();
  expect(unansweredCall(lead([call()]))).toEqual(CALL);
  expect(
    afterCall({
      leadId: LEAD,
      name: "Vishnu",
      phoneCall: null,
      back: false,
      events,
      now: CALL.startedMs + 5000,
    }),
  ).toEqual({ ask: false, heard: null, hint: null });
});

it("asks nothing more about a call whose tap waits for the internet", () => {
  const talked = call({ duration_seconds: 3, at: new Date().toISOString() });
  const ask = (events: LeadEvent[]) =>
    afterCall({
      leadId: LEAD,
      name: "Vishnu",
      phoneCall: null,
      back: false,
      events,
    }).ask;
  expect(ask([talked])).toBe(true);
  const marked = withMistake([talked], CALL);
  expect(ask(marked)).toBe(false);
  // Nothing on the server to undo yet.
  expect(marked[0]).toMatchObject({ mistake: true, can_hide: false });
  // Another call, or none named, marks nothing.
  expect(withMistake([talked], { startedMs: 5 })).toEqual([talked]);
  expect(withMistake([talked], null)).toEqual([talked]);
});

it("waits for a call with no phone id to be logged before it is marked", async () => {
  const sent: string[] = [];
  let land = () => {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL) => {
      sent.push(String(url).split("/calls/")[1]);
      if (sent.length === 1) await new Promise<void>((done) => (land = done));
      return Response.json(lead([call()]));
    }),
  );
  const log = logPhoneCall(LEAD, 2);
  const mark = markCallMistake(LEAD, { startedMs: CALL.startedMs });
  await new Promise((done) => setTimeout(done, 5));
  expect(sent).toEqual(["phone"]);
  land();
  await Promise.all([log, mark]);
  expect(sent).toEqual(["phone", "mistake"]);
});
